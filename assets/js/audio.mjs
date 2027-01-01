// Speech playback using the browser Web Speech API directly,
// falling back to https://tts.ai/text-to-speech/?model=piper (OGG) if it fails.

export const TTS_AI_PIPER_ENDPOINT = "https://tts.ai/text-to-speech/?model=piper";
export const TTS_AI_PIPER_VOICE = "zh_CN-huayan-medium";

const FEMALE_VOICE_RE =
  /\bfemale\b|woman|girl|女|xiaoxiao|xiaoyi|xiaohan|xiaomo|xiaoxuan|xiaorui|xiaoshuang|xiaochen|xiaomeng|xiaozhen|huihui|yaoyao|hanhan|ting-?ting|yu-?shu|sin-?ji|meijia|lili|cmn-cn-x-ccc|cmn-cn-x-ssa/i;
const MALE_VOICE_NAME_RE =
  /\bmale\b|man|boy|男|yunxi|yunjian|yunyang|yunze|yunfeng|yunhao|yunxia|yundeng|kangkang|zhiwei|danny|li-?mu|eddy|reed|rocko|grandpa|cmn-cn-x-ccd|cmn-cn-x-cce/i;

export function normalizeVoiceGender(gender) {
  if (!gender) return null;
  const g = String(gender).trim().toLowerCase();
  if (g === "male" || g === "m" || g === "男") return "male";
  if (g === "female" || g === "f" || g === "女") return "female";
  return null;
}

export function detectChineseVoiceGender(voice) {
  const label = `${voice?.name || ""} ${voice?.voiceURI || ""}`;
  if (FEMALE_VOICE_RE.test(label)) return "female";
  if (!/female|woman|girl/i.test(label) && MALE_VOICE_NAME_RE.test(label)) {
    return "male";
  }
  return null;
}

/**
 * Selects the best available Mandarin Chinese voice from a speechSynthesis voice list.
 * When `options.gender` (`"male"` / `"男"` or `"female"` / `"女"`) is specified,
 * prefers a matching male or female Mandarin voice.
 */
export function pickChineseVoice(voices = [], options = {}) {
  if (!Array.isArray(voices) || !voices.length) return null;
  const targetGender = normalizeVoiceGender(options?.gender);
  const norm = (lang) => String(lang || "").toLowerCase().replace(/_/g, "-");
  const isMainland = (v) => {
    const l = norm(v?.lang);
    return l === "zh-cn" || l === "cmn-cn" || l === "cmn-hans-cn" || l.startsWith("zh-hans");
  };
  const isChinese = (v) => {
    const l = norm(v?.lang);
    return l.startsWith("zh") || l.startsWith("cmn");
  };
  const isHighQuality = (v) =>
    /natural|neural|google|xiaoxiao|xiaoyi|yunxi|yunjian|yunyang/i.test(v?.name || "");

  const pickBestFromPool = (pool) => {
    if (!pool.length) return null;
    if (targetGender) {
      const exactGender = pool.filter((v) => detectChineseVoiceGender(v) === targetGender);
      if (exactGender.length) {
        return (
          exactGender.find(isHighQuality) ||
          exactGender.find((v) => v.localService) ||
          exactGender[0]
        );
      }
      const opposite = targetGender === "male" ? "female" : "male";
      const nonOpposite = pool.filter((v) => detectChineseVoiceGender(v) !== opposite);
      if (nonOpposite.length) {
        return (
          nonOpposite.find(isHighQuality) ||
          nonOpposite.find((v) => v.localService) ||
          nonOpposite[0]
        );
      }
    }
    return (
      pool.find((v) => /natural|neural|google|xiaoxiao|yunxi/i.test(v.name || "")) ||
      pool.find((v) => v.localService) ||
      pool[0]
    );
  };

  const mainland = voices.filter(isMainland);
  const anyZh = voices.filter(isChinese);

  // If a specific gender was requested and Mainland lacks an explicit match while another Chinese locale has one, check Mainland explicit match first
  if (targetGender && mainland.length) {
    const mainlandExact = mainland.filter(
      (v) => detectChineseVoiceGender(v) === targetGender,
    );
    if (mainlandExact.length) return pickBestFromPool(mainlandExact);
    const anyZhExact = anyZh.filter(
      (v) => detectChineseVoiceGender(v) === targetGender,
    );
    if (anyZhExact.length) return pickBestFromPool(anyZhExact);
  }

  if (mainland.length) return pickBestFromPool(mainland);
  return pickBestFromPool(anyZh);
}

function uniqueChineseVoicePool(voices = []) {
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
  const base = mainland.length ? mainland : voices.filter(isChinese);
  const seen = new Set();
  const unique = [];
  for (const v of base) {
    const key = `${v?.voiceURI || ""}::${v?.name || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(v);
  }
  return unique;
}

/**
 * Resolves `{ voice, pitch, gender, hasDistinctVoice }` for a speaker gender.
 * Handles Android Google TTS (`cmn-cn-x-ccc/ssa/ccd/cce`), pairs distinct unnamed
 * Mandarin voices when available, and falls back to wider pitch separation when
 * only a single shared Chinese voice is exposed.
 */
export function resolveGenderVoiceSettings(voices = [], gender = null) {
  const normGender = normalizeVoiceGender(gender);
  let voice = pickChineseVoice(voices, { gender: normGender });
  if (!normGender) {
    return { voice, pitch: null, gender: null, hasDistinctVoice: false };
  }
  const detected = voice ? detectChineseVoiceGender(voice) : null;
  const maleVoice = pickChineseVoice(voices, { gender: "male" });
  const femaleVoice = pickChineseVoice(voices, { gender: "female" });

  // Exact named gender match (including Android Google TTS voice IDs)
  if (detected === normGender) {
    return { voice, pitch: 1.0, gender: normGender, hasDistinctVoice: true };
  }
  if (maleVoice && femaleVoice && maleVoice !== femaleVoice) {
    return { voice, pitch: 1.0, gender: normGender, hasDistinctVoice: true };
  }

  // Fallback: deterministically assign two distinct unnamed Chinese voices
  // (common on Samsung/MIUI Android TTS) plus gentle pitch separation.
  const uniquePool = uniqueChineseVoicePool(voices);
  if (uniquePool.length >= 2) {
    const assigned = normGender === "female" ? uniquePool[0] : uniquePool[1];
    const gentlePitch = normGender === "male" ? 0.9 : 1.08;
    return {
      voice: assigned,
      pitch: gentlePitch,
      gender: normGender,
      hasDistinctVoice: true,
    };
  }

  // Single shared Chinese voice: use wider pitch separation so Android TTS
  // pitch compression still leaves male and female turns clearly distinct.
  const singlePitch = normGender === "male" ? 0.68 : 1.28;
  return { voice, pitch: singlePitch, gender: normGender, hasDistinctVoice: false };
}

/**
 * Waits briefly for `speechSynthesis.getVoices()` to populate asynchronously
 * (common on Android Chrome before the first `voiceschanged` event fires).
 */
export function waitForVoices(speechSynthesisApi, timeoutMs = 400) {
  if (!speechSynthesisApi || typeof speechSynthesisApi.getVoices !== "function") {
    return Promise.resolve([]);
  }
  const initial = speechSynthesisApi.getVoices() || [];
  if (initial.length > 0 || typeof speechSynthesisApi.addEventListener !== "function") {
    return Promise.resolve(initial);
  }
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      speechSynthesisApi.removeEventListener?.("voiceschanged", finish);
      resolve(speechSynthesisApi.getVoices?.() || []);
    };
    speechSynthesisApi.addEventListener("voiceschanged", finish);
    timer = setTimeout(finish, timeoutMs);
  });
}

/** Speaks Chinese text using the browser Web Speech API (`window.speechSynthesis`). */
export function speakWithWebSpeech(
  text,
  {
    playbackRate = 1,
    gender = null,
    pitch = null,
    cancelPrevious = true,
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
    if (cancelPrevious) speechSynthesisApi.cancel?.();
    const utterance = new UtteranceCtor(String(text || "").trim());
    utterance.rate = playbackRate;
    const voices = speechSynthesisApi.getVoices?.() || [];
    const resolved = resolveGenderVoiceSettings(voices, gender);
    if (resolved.voice) {
      utterance.voice = resolved.voice;
      // Match utterance.lang to the chosen voice (e.g. "cmn-CN" on Android Google TTS)
      // so Android Chrome does not discard utterance.voice and revert to default.
      utterance.lang = resolved.voice.lang || "zh-CN";
    } else {
      utterance.lang = "zh-CN";
    }
    const effectivePitch =
      typeof pitch === "number" ? pitch : resolved.pitch;
    if (typeof effectivePitch === "number") {
      utterance.pitch = effectivePitch;
    }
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
    speechRequest = 0,
    cancelActiveWait = null;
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
    if (cancelActiveWait) {
      const fn = cancelActiveWait;
      cancelActiveWait = null;
      fn();
    }
    if (speechAudio) {
      speechAudio.pause?.();
      speechAudio.removeAttribute?.("src");
      speechAudio.load?.();
      speechAudio = null;
    }
    speechSynthesisApi?.cancel?.();
  }

  async function playFallbackOgg(
    text,
    status,
    request,
    playbackRate = 1,
    { gender = null, onDone = null } = {},
  ) {
    if (request !== speechRequest) {
      onDone?.(false);
      return;
    }
    try {
      if (!AudioCtor || !urlApi?.createObjectURL) {
        throw new Error("Audio playback unavailable");
      }
      let objectUrl = cache.get(text);
      if (!objectUrl) {
        setStatus(status, "Loading fallback audio…");
        const { bytes, mimeType } = await fallbackTTS({ text, speed: playbackRate });
        if (request !== speechRequest) {
          onDone?.(false);
          return;
        }
        objectUrl = urlApi.createObjectURL(new Blob([bytes], { type: mimeType || "audio/ogg" }));
        cacheSet(text, objectUrl);
      }

      const audio = new AudioCtor(objectUrl);
      const normGender = normalizeVoiceGender(gender);
      if (normGender === "male") {
        // Piper's default zh_CN-huayan-medium voice is female; shifting pitch register
        // when pitch-preservation can be disabled gives an audibly deeper male voice.
        if ("preservesPitch" in audio) audio.preservesPitch = false;
        else if ("webkitPreservesPitch" in audio) audio.webkitPreservesPitch = false;
        else if ("mozPreservesPitch" in audio) audio.mozPreservesPitch = false;
        audio.playbackRate = Number((playbackRate * 0.88).toFixed(3));
      } else {
        audio.playbackRate = playbackRate;
      }
      speechAudio = audio;
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        onDone?.(ok);
      };
      audio.onplaying = () => {
        if (request === speechRequest) setStatus(status, "");
      };
      audio.onended = () => {
        if (request === speechRequest) setStatus(status, "");
        finish(true);
      };
      audio.onerror = () => {
        if (request === speechRequest) setStatus(status, "Speech unavailable");
        finish(false);
      };
      await audio.play();
      // Support synchronous mock Audio classes in unit tests that do not fire onended automatically
      if (!settled && audio.ended) finish(true);
    } catch (err) {
      console.warn("Piper OGG fallback TTS failed:", err);
      if (request === speechRequest) setStatus(status, "Speech unavailable");
      onDone?.(false);
    }
  }

  function stripSpeakerPrefix(text) {
    return String(text || "")
      .replace(/^\s*(?:男|女)\s*[：:]\s*/, "")
      .trim();
  }

  async function playSpeech(
    text,
    status,
    { playbackRate = 1, gender = null } = {},
  ) {
    const clean = gender ? stripSpeakerPrefix(text) : String(text || "").trim();
    if (!clean) return;
    stopSpeech();
    const request = speechRequest;
    await waitForVoices(speechSynthesisApi);
    if (request !== speechRequest) return;

    const started = speakWithWebSpeech(clean, {
      playbackRate,
      gender,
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
          playFallbackOgg(clean, status, request, playbackRate, { gender });
        }
      },
    });

    if (!started) {
      await playFallbackOgg(clean, status, request, playbackRate, { gender });
    }
  }

  function speakSingleTurn(turn, status, request, playbackRate) {
    return new Promise((resolve) => {
      if (request !== speechRequest) {
        resolve(false);
        return;
      }
      const speakerGender =
        normalizeVoiceGender(turn?.gender) ||
        normalizeVoiceGender(turn?.speaker);
      const clean = stripSpeakerPrefix(turn?.text);
      if (!clean) {
        resolve(true);
        return;
      }
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      const started = speakWithWebSpeech(clean, {
        playbackRate,
        gender: speakerGender,
        cancelPrevious: false,
        speechSynthesisApi,
        UtteranceCtor,
        onStart: () => {
          if (request === speechRequest) {
            const badge =
              turn?.statusLabel ||
              (speakerGender === "male"
                ? "男 speaking…"
                : speakerGender === "female"
                  ? "女 speaking…"
                  : "Playing…");
            setStatus(status, badge);
          }
        },
        onEnd: () => {
          done(true);
        },
        onError: () => {
          if (request !== speechRequest) {
            done(false);
            return;
          }
          playFallbackOgg(clean, status, request, playbackRate, {
            gender: speakerGender,
            onDone: done,
          });
        },
      });

      if (!started) {
        playFallbackOgg(clean, status, request, playbackRate, {
          gender: speakerGender,
          onDone: done,
        });
      }
    });
  }

  function waitCancellablePause(durationMs, status, request, nextTurn) {
    return new Promise((resolve) => {
      if (durationMs <= 0 || request !== speechRequest) {
        resolve(request === speechRequest);
        return;
      }
      const endAt = Date.now() + durationMs;
      let timer = null;
      let tickInterval = null;
      const label = nextTurn?.pauseLabel || "Next question";

      const updateCountdown = () => {
        if (request !== speechRequest) return;
        const secsLeft = Math.max(1, Math.ceil((endAt - Date.now()) / 1000));
        setStatus(status, `${label} in ${secsLeft}s…`);
      };

      const cleanup = (ok) => {
        if (timer) clearTimeout(timer);
        if (tickInterval) clearInterval(tickInterval);
        timer = null;
        tickInterval = null;
        if (cancelActiveWait === onCancel) cancelActiveWait = null;
        resolve(ok);
      };

      const onCancel = () => cleanup(false);
      cancelActiveWait = onCancel;

      if (durationMs >= 2000) {
        updateCountdown();
        tickInterval = setInterval(updateCountdown, 1000);
      }
      timer = setTimeout(() => cleanup(request === speechRequest), durationMs);
    });
  }

  /**
   * Plays a parsed `男` / `女` dialogue turn-by-turn using the matching male or
   * female Mandarin voice for each line and pausing briefly between speakers.
   */
  async function playDialogue(
    turns = [],
    status = null,
    {
      playbackRate = 1,
      pauseMs = 240,
      onTurnStart = null,
      onTurnEnd = null,
      onFinish = null,
    } = {},
  ) {
    if (!Array.isArray(turns) || !turns.length) return false;
    stopSpeech();
    const request = speechRequest;
    await waitForVoices(speechSynthesisApi);
    if (request !== speechRequest) {
      onFinish?.({ completed: false, cancelled: true });
      return false;
    }

    for (let i = 0; i < turns.length; i++) {
      if (request !== speechRequest) {
        onFinish?.({ completed: false, cancelled: true });
        return false;
      }
      const turn = turns[i];
      onTurnStart?.(i, turn);
      const ok = await speakSingleTurn(turn, status, request, playbackRate);
      onTurnEnd?.(i, turn);
      if (request !== speechRequest) {
        onFinish?.({ completed: false, cancelled: true });
        return false;
      }
      if (!ok) {
        onFinish?.({ completed: false, cancelled: false, errorTurn: i });
        return false;
      }
      if (i < turns.length - 1) {
        const nextTurn = turns[i + 1];
        const nextPause =
          typeof nextTurn?.pauseBeforeMs === "number"
            ? nextTurn.pauseBeforeMs
            : pauseMs;
        if (nextPause > 0) {
          const waited = await waitCancellablePause(
            nextPause,
            status,
            request,
            nextTurn,
          );
          if (!waited || request !== speechRequest) {
            onFinish?.({ completed: false, cancelled: true });
            return false;
          }
        }
      }
    }

    if (request === speechRequest) {
      setStatus(status, "");
      onFinish?.({ completed: true, cancelled: false });
      return true;
    }
    onFinish?.({ completed: false, cancelled: true });
    return false;
  }

  return { stopSpeech, playSpeech, playDialogue };
}
