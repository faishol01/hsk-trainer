import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  pickChineseVoice,
  speakWithWebSpeech,
  fetchPiperOgg,
  createSpeechPlayer,
  TTS_AI_PIPER_ENDPOINT,
} from "../assets/js/audio.mjs";

test("audio.mjs no longer references the broken translate.google.com/translate_tts endpoint", () => {
  const source = readFileSync(new URL("../assets/js/audio.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /translate\.google\.com\/translate_tts/i);
});

test("pickChineseVoice prioritizes zh-CN / cmn-CN voices over other Chinese locales", () => {
  const voices = [
    { name: "English US", lang: "en-US", localService: true },
    { name: "Taiwan Mandarin", lang: "zh-TW", localService: true },
    { name: "Generic CN", lang: "zh-CN", localService: false },
    { name: "Microsoft Xiaoxiao Online (Natural)", lang: "zh-CN", localService: false },
  ];
  assert.equal(pickChineseVoice(voices)?.name, "Microsoft Xiaoxiao Online (Natural)");
  assert.equal(pickChineseVoice([voices[0], voices[1]])?.lang, "zh-TW");
  assert.equal(pickChineseVoice([voices[0]]), null);
});

test("createSpeechPlayer uses Web Speech API directly as primary with playbackRate support", async () => {
  const spoken = [];
  let cancelled = 0;
  let fallbackCalled = 0;

  class MockUtterance {
    constructor(text) {
      this.text = text;
    }
  }
  const mockSynth = {
    getVoices: () => [{ name: "Google 普通话（中国大陆）", lang: "zh-CN" }],
    cancel: () => { cancelled++; },
    speak: (u) => {
      spoken.push(u);
      u.onstart?.();
    },
  };

  const player = createSpeechPlayer({
    fallbackTTS: async () => {
      fallbackCalled++;
      return { bytes: new Uint8Array([1]), mimeType: "audio/ogg" };
    },
    speechSynthesisApi: mockSynth,
    UtteranceCtor: MockUtterance,
  });

  const status = { textContent: "" };
  await player.playSpeech("我爱学习中文。", status, { playbackRate: 0.5 });
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].text, "我爱学习中文。");
  assert.equal(spoken[0].lang, "zh-CN");
  assert.equal(spoken[0].rate, 0.5);
  assert.equal(spoken[0].voice.name, "Google 普通话（中国大陆）");
  assert.equal(fallbackCalled, 0);
  assert.ok(cancelled >= 1);

  assert.equal(
    speakWithWebSpeech("你好", { speechSynthesisApi: null, UtteranceCtor: null }),
    false,
  );
});

test("createSpeechPlayer falls back to tts.ai Piper OGG and caches Blob URLs when Web Speech is unavailable or errors", async () => {
  let fallbackCalls = 0;
  const playedUrls = [];
  const revoked = [];
  let urlCounter = 0;

  class MockAudio {
    constructor(url) {
      this.src = url;
    }
    async play() {
      playedUrls.push(this.src);
      this.onplaying?.();
    }
    pause() {}
    removeAttribute() {}
    load() {}
  }

  const player = createSpeechPlayer({
    fallbackTTS: async ({ text }) => {
      fallbackCalls++;
      return { bytes: new Uint8Array([79, 103, 103, 83]), mimeType: "audio/ogg", text };
    },
    speechSynthesisApi: null,
    UtteranceCtor: null,
    AudioCtor: MockAudio,
    urlApi: {
      createObjectURL: () => `blob:ogg-${++urlCounter}`,
      revokeObjectURL: (u) => revoked.push(u),
    },
    maxCache: 2,
  });

  const status = { textContent: "" };
  await player.playSpeech("你好", status);
  assert.equal(fallbackCalls, 1);
  assert.equal(playedUrls[0], "blob:ogg-1");
  assert.equal(status.textContent, "");

  // Replay uses cached Blob URL
  await player.playSpeech("你好", status);
  assert.equal(fallbackCalls, 1);
  assert.equal(playedUrls[1], "blob:ogg-1");

  // Cache eviction
  await player.playSpeech("谢谢", status);
  await player.playSpeech("再见", status);
  assert.deepEqual(revoked, ["blob:ogg-1"]);
});

test("fetchPiperOgg posts to https://tts.ai/text-to-speech/?model=piper and returns OGG bytes", async () => {
  assert.equal(TTS_AI_PIPER_ENDPOINT, "https://tts.ai/text-to-speech/?model=piper");

  let capturedUrl = "";
  let capturedBody = null;
  const oggHeader = new Uint8Array([0x4f, 0x67, 0x67, 0x53]); // "OggS"

  const result = await fetchPiperOgg({
    text: "你好。",
    speed: 0.75,
    fetcher: async (url, opts) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(opts.body);
      return new Response(oggHeader, {
        status: 200,
        headers: { "content-type": "audio/ogg" },
      });
    },
  });

  assert.equal(capturedUrl, "https://tts.ai/text-to-speech/?model=piper");
  assert.equal(capturedBody.model, "piper");
  assert.equal(capturedBody.input, "你好。");
  assert.equal(capturedBody.format, "ogg");
  assert.equal(capturedBody.speed, 0.75);
  assert.equal(result.mimeType, "audio/ogg");
  assert.deepEqual(result.bytes, oggHeader);
});
