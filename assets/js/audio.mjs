// Speech playback using the browser Web Speech API directly,
// falling back to https://tts.ai/text-to-speech/?model=piper (OGG) if it fails.

export const TTS_AI_PIPER_ENDPOINT = "https://tts.ai/text-to-speech/?model=piper";
export const TTS_AI_PIPER_VOICE = "zh_CN-huayan-medium";

/** Selects the best available Mandarin Chinese voice from a speechSynthesis voice list. */
export function pickChineseVoice(voices = []) {
  if (!Array.isArray(voices) || !voices.length) return null;
  const norm = (lang) => String(lang || "").toLowerCase().replace(/_/g, "-");
  const isMainland = (v) => {
    const l = norm(v?.lang);
    return l === "zh-cn" || l === "cmn-cn" || l === "cmn-hans-cn" || l.startsWith("zh-hans");
  };
  const isChinese = (v) => {
    const l = norm(v?.lang);
    return l.startsWith("zh") || l.startsWith("cmn");
  };
  const mainland = voices.filter(isMainland);
  if (mainland.length) {
    return (
      mainland.find((v) => /natural|neural|google|xiaoxiao|yunxi/i.test(v.name || "")) ||
      mainland.find((v) => v.localService) ||
      mainland[0]
    );
  }
  const anyZh = voices.filter(isChinese);
  return anyZh[0] || null;
}

/** Speaks Chinese text using the browser Web Speech API (`window.speechSynthesis`). */
export function speakWithWebSpeech(
  text,
  {
    playbackRate = 1,
    speechSynthesisApi = typeof window !== "undefined" ? window.speechSynthesis : null,
    UtteranceCtor = typeof SpeechSynthesisUtterance !== "undefined"
      ? SpeechSynthesisUtterance
      : null,
    onStart,
    onEnd,
    onError,
  } = {},
) {
  if (!speechSynthesisApi || typeof speechSynthesisApi.speak !== "function" || !UtteranceCtor) {
    return false;
  }
  try {
    speechSynthesisApi.cancel?.();
    const utterance = new UtteranceCtor(String(text || "").trim());
    utterance.lang = "zh-CN";
    utterance.rate = playbackRate;
    const voices = speechSynthesisApi.getVoices?.() || [];
    const voice = pickChineseVoice(voices);
    if (voice) utterance.voice = voice;
    if (onStart) utterance.onstart = onStart;
    if (onEnd) utterance.onend = onEnd;
    if (onError) utterance.onerror = onError;
    speechSynthesisApi.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

/**
 * Fallback TTS: generates an OGG audio clip via https://tts.ai/text-to-speech/?model=piper.
 */
export async function fetchPiperOgg({
  text,
  voice = TTS_AI_PIPER_VOICE,
  speed = 1,
  endpoint = TTS_AI_PIPER_ENDPOINT,
  fetcher = fetch,
} = {}) {
  const clean = String(text || "").trim();
  if (!clean) throw new Error("TTS text must not be empty");

  const res = await fetcher(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "audio/ogg, audio/*, application/json",
    },
    body: JSON.stringify({
      model: "piper",
      input: clean,
      text: clean,
      voice,
      format: "ogg",
      speed,
    }),
  });
  if (!res.ok) {
    throw new Error(`Piper TTS request failed (HTTP ${res.status})`);
  }

  const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
  if (contentType.includes("application/json")) {
    const json = await res.json();
    const audioUrl = json?.url || json?.audio_url || json?.audioUrl;
    if (audioUrl) {
      const audioRes = await fetcher(audioUrl);
      if (!audioRes.ok) throw new Error(`Failed to fetch generated OGG (HTTP ${audioRes.status})`);
      return {
        bytes: new Uint8Array(await audioRes.arrayBuffer()),
        mimeType: audioRes.headers?.get?.("content-type") || "audio/ogg",
      };
    }
    const b64 = json?.audio || json?.data;
    if (typeof b64 === "string" && b64.length) {
      const raw = b64.replace(/^data:[^;]+;base64,/, "");
      const bytes =
        typeof atob === "function"
          ? Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))
          : new Uint8Array(Buffer.from(raw, "base64"));
      return { bytes, mimeType: "audio/ogg" };
    }
    throw new Error("Piper TTS response did not contain audio data");
  }

  return {
    bytes: new Uint8Array(await res.arrayBuffer()),
    mimeType: contentType || "audio/ogg",
  };
}

export function createSpeechPlayer({
  fallbackTTS = fetchPiperOgg,
  speechSynthesisApi = typeof window !== "undefined" ? window.speechSynthesis : null,
  UtteranceCtor = typeof SpeechSynthesisUtterance !== "undefined"
    ? SpeechSynthesisUtterance
    : null,
  AudioCtor = typeof Audio !== "undefined" ? Audio : null,
  urlApi = typeof URL !== "undefined" ? URL : null,
  maxCache = 50,
} = {}) {
  let speechAudio = null,
    speechRequest = 0;
  const cache = new Map();

  function setStatus(status, message) {
    if (status) status.textContent = message;
  }

  function cacheSet(key, url) {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, url);
    if (cache.size > maxCache) {
      const oldestKey = cache.keys().next().value;
      const oldestUrl = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldestUrl) urlApi?.revokeObjectURL?.(oldestUrl);
    }
  }

  function stopSpeech() {
    speechRequest++;
    if (speechAudio) {
      speechAudio.pause?.();
      speechAudio.removeAttribute?.("src");
      speechAudio.load?.();
      speechAudio = null;
    }
    speechSynthesisApi?.cancel?.();
  }

  async function playFallbackOgg(text, status, request, playbackRate = 1) {
    if (request !== speechRequest) return;
    try {
      if (!AudioCtor || !urlApi?.createObjectURL) {
        throw new Error("Audio playback unavailable");
      }
      let objectUrl = cache.get(text);
      if (!objectUrl) {
        setStatus(status, "Loading fallback audio…");
        const { bytes, mimeType } = await fallbackTTS({ text, speed: playbackRate });
        if (request !== speechRequest) return;
        objectUrl = urlApi.createObjectURL(new Blob([bytes], { type: mimeType || "audio/ogg" }));
        cacheSet(text, objectUrl);
      }

      const audio = new AudioCtor(objectUrl);
      audio.playbackRate = playbackRate;
      speechAudio = audio;
      audio.onplaying = () => {
        if (request === speechRequest) setStatus(status, "");
      };
      audio.onended = () => {
        if (request === speechRequest) setStatus(status, "");
      };
      audio.onerror = () => {
        if (request === speechRequest) setStatus(status, "Speech unavailable");
      };
      await audio.play();
    } catch (err) {
      console.warn("Piper OGG fallback TTS failed:", err);
      if (request === speechRequest) setStatus(status, "Speech unavailable");
    }
  }

  async function playSpeech(text, status, { playbackRate = 1 } = {}) {
    const clean = String(text || "").trim();
    if (!clean) return;
    stopSpeech();
    const request = speechRequest;

    const started = speakWithWebSpeech(clean, {
      playbackRate,
      speechSynthesisApi,
      UtteranceCtor,
      onStart: () => {
        if (request === speechRequest) setStatus(status, "");
      },
      onEnd: () => {
        if (request === speechRequest) setStatus(status, "");
      },
      onError: () => {
        if (request === speechRequest) {
          playFallbackOgg(clean, status, request, playbackRate);
        }
      },
    });

    if (!started) {
      await playFallbackOgg(clean, status, request, playbackRate);
    }
  }

  return { stopSpeech, playSpeech };
}
