import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  pickChineseVoice,
  detectChineseVoiceGender,
  resolveGenderVoiceSettings,
  waitForVoices,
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

test("male and female dialogue voice selection picks Yunxi/Xiaoxiao voices (or pitch separation) and plays parsed 男/女 turns sequentially", async () => {
  const dualVoices = [
    { name: "Microsoft Xiaoxiao Online (Natural)", lang: "zh-CN", localService: false },
    { name: "Microsoft Yunxi Online (Natural)", lang: "zh-CN", localService: false },
  ];
  assert.equal(detectChineseVoiceGender(dualVoices[0]), "female");
  assert.equal(detectChineseVoiceGender(dualVoices[1]), "male");
  assert.equal(pickChineseVoice(dualVoices, { gender: "男" })?.name, "Microsoft Yunxi Online (Natural)");
  assert.equal(pickChineseVoice(dualVoices, { gender: "女" })?.name, "Microsoft Xiaoxiao Online (Natural)");

  // When OS exposes only 1 generic Chinese voice, pitch register distinguishes 男 vs 女
  const singleVoice = [{ name: "Google 普通话（中国大陆）", lang: "zh-CN" }];
  const maleRes = resolveGenderVoiceSettings(singleVoice, "male");
  const femaleRes = resolveGenderVoiceSettings(singleVoice, "female");
  assert.ok(maleRes.pitch < 1.0, "male single-voice fallback uses lower pitch");
  assert.ok(femaleRes.pitch > 1.0, "female single-voice fallback uses higher pitch");

  // playDialogue speaks each turn sequentially without reading '男：' / '女：' prefixes aloud
  const spokenUtterances = [];
  const turnEvents = [];
  class MockUtterance {
    constructor(text) {
      this.text = text;
    }
  }
  const mockSynth = {
    getVoices: () => dualVoices,
    cancel: () => {},
    speak: (u) => {
      spokenUtterances.push(u);
      u.onstart?.();
      queueMicrotask(() => u.onend?.());
    },
  };
  const player = createSpeechPlayer({
    speechSynthesisApi: mockSynth,
    UtteranceCtor: MockUtterance,
  });
  const status = { textContent: "" };
  const completed = await player.playDialogue(
    [
      { speaker: "女", gender: "female", text: "女：请先出示身份证。" },
      { speaker: "男", gender: "male", text: "男：好的，给您。" },
    ],
    status,
    {
      pauseMs: 0,
      onTurnStart: (idx, t) => turnEvents.push(`start:${idx}:${t.speaker}`),
      onTurnEnd: (idx, t) => turnEvents.push(`end:${idx}:${t.speaker}`),
    },
  );
  assert.equal(completed, true);
  assert.equal(spokenUtterances.length, 2);
  assert.equal(spokenUtterances[0].text, "请先出示身份证。");
  assert.equal(spokenUtterances[0].voice.name, "Microsoft Xiaoxiao Online (Natural)");
  assert.equal(spokenUtterances[1].text, "好的，给您。");
  assert.equal(spokenUtterances[1].voice.name, "Microsoft Yunxi Online (Natural)");
  assert.deepEqual(turnEvents, ["start:0:女", "end:0:女", "start:1:男", "end:1:男"]);

  // 10-second inter-question pause displays countdown and cancels immediately when stopSpeech() runs
  const startMs = Date.now();
  const delayedPromise = player.playDialogue(
    [
      { speaker: "问", text: "第一题：男的去哪儿？" },
      { speaker: "问", text: "第二题：几点出发？", pauseBeforeMs: 10000, pauseLabel: "Question 2" },
    ],
    status,
    { pauseMs: 0 },
  );
  await new Promise((r) => setTimeout(r, 15));
  assert.match(status.textContent, /Question 2 in \d+s…/);
  player.stopSpeech();
  const delayedDone = await delayedPromise;
  assert.equal(delayedDone, false);
  assert.ok(Date.now() - startMs < 2000, "stopSpeech cancels 10s inter-question delay immediately");
});

test("Android Google TTS voice IDs, unnamed multi-voice pairing, cmn-CN lang matching, and async voiceschanged work correctly", async () => {
  const androidGoogleVoices = [
    { name: "cmn-cn-x-ccc-local", voiceURI: "cmn-cn-x-ccc-local", lang: "cmn-CN", localService: true },
    { name: "cmn-cn-x-ccd-local", voiceURI: "cmn-cn-x-ccd-local", lang: "cmn-CN", localService: true },
    { name: "cmn-cn-x-cce-network", voiceURI: "cmn-cn-x-cce-network", lang: "cmn-CN", localService: false },
    { name: "cmn-cn-x-ssa-local", voiceURI: "cmn-cn-x-ssa-local", lang: "cmn-CN", localService: true },
  ];
  assert.equal(detectChineseVoiceGender(androidGoogleVoices[0]), "female");
  assert.equal(detectChineseVoiceGender(androidGoogleVoices[1]), "male");
  assert.equal(detectChineseVoiceGender(androidGoogleVoices[2]), "male");
  assert.equal(detectChineseVoiceGender(androidGoogleVoices[3]), "female");

  const femaleResolved = resolveGenderVoiceSettings(androidGoogleVoices, "女");
  const maleResolved = resolveGenderVoiceSettings(androidGoogleVoices, "男");
  assert.equal(femaleResolved.hasDistinctVoice, true);
  assert.equal(maleResolved.hasDistinctVoice, true);
  assert.notEqual(femaleResolved.voice.voiceURI, maleResolved.voice.voiceURI);
  assert.equal(femaleResolved.pitch, 1.0);
  assert.equal(maleResolved.pitch, 1.0);

  // Unnamed multi-voice fallback assigns distinct voices + gentle pitch separation
  const unnamedVoices = [
    { name: "Chinese (China) 1", voiceURI: "zh-1", lang: "zh-CN", localService: true },
    { name: "Chinese (China) 2", voiceURI: "zh-2", lang: "zh-CN", localService: true },
  ];
  const uf = resolveGenderVoiceSettings(unnamedVoices, "female");
  const um = resolveGenderVoiceSettings(unnamedVoices, "male");
  assert.equal(uf.voice.voiceURI, "zh-1");
  assert.equal(um.voice.voiceURI, "zh-2");
  assert.ok(um.pitch < 1.0 && uf.pitch > 1.0);

  // Single-voice fallback uses wider pitch separation (0.68 vs 1.28)
  const single = [{ name: "Chinese (China)", lang: "zh-CN", localService: true }];
  assert.equal(resolveGenderVoiceSettings(single, "male").pitch, 0.68);
  assert.equal(resolveGenderVoiceSettings(single, "female").pitch, 1.28);

  // speakWithWebSpeech matches utterance.lang to selected cmn-CN voice
  const spoken = [];
  class MockUtterance {
    constructor(text) {
      this.text = text;
    }
  }
  const mockSynth = {
    getVoices: () => androidGoogleVoices,
    cancel: () => {},
    speak: (u) => {
      spoken.push(u);
      u.onstart?.();
    },
  };
  speakWithWebSpeech("你好", {
    gender: "male",
    speechSynthesisApi: mockSynth,
    UtteranceCtor: MockUtterance,
  });
  assert.equal(spoken[0].lang, "cmn-CN");
  assert.equal(detectChineseVoiceGender(spoken[0].voice), "male");

  // waitForVoices waits for async voiceschanged event
  let loaded = false;
  const listeners = new Set();
  const asyncSynth = {
    getVoices: () => (loaded ? androidGoogleVoices : []),
    addEventListener: (ev, fn) => { if (ev === "voiceschanged") listeners.add(fn); },
    removeEventListener: (ev, fn) => { if (ev === "voiceschanged") listeners.delete(fn); },
  };
  const promise = waitForVoices(asyncSynth, 500);
  setTimeout(() => {
    loaded = true;
    for (const fn of listeners) fn();
  }, 10);
  const resVoices = await promise;
  assert.equal(resVoices.length, 4);
});
