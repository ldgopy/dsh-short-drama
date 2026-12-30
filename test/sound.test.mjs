// Real FFmpeg integration, local temporary workspace and synthetic test signals only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after } from "node:test";
const home = mkdtempSync(join(tmpdir(), "drama-sound-"));
process.env.DRAMA_HOME = home;
process.env.DRAMA_INSTANCE = "drama0000000000000000";
process.env.DRAMA_VIDEO_URL = "http://127.0.0.1:16800/v1";
process.env.DRAMA_VIDEO_MODEL = "local";
delete process.env.DRAMA_VIDEO_TOKEN;
delete process.env.DRAMA_TTS;
const { ffmpeg, register, registerPcm, probe, cachedProbe } = await import("../lib/media.js");
const { db, output } = await import("../lib/storage.js");
const { render } = await import("../lib/render.js");
const { localMix } = await import("../lib/edit.js");
const { episode } = await import("../lib/spec.js");
const { plan } = await import("../lib/contract.js");
const { prepareSound, pcm } = await import("../lib/soundtrack.js");
const { makeShot, splitTurns, validate } = await import("../lib/story.js");
const { matchRecording, performance, emotionalReplay } = await import("../lib/performance.js");
const { save, readPlan } = await import("../lib/plans.js");
const { checklist } = await import("../lib/preflight.js");
after(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

async function tone(hz, d = 1) {
  const file = join(home, hz + "hz.wav");
  await ffmpeg(["-f", "lavfi", "-i", "sine=f=" + hz + ":d=" + d + ":r=24000", "-af", "volume=2", file]);
  return file;
}
function script(scene) {
  return plan.parse({
    title: "试拍",
    style: "写实",
    cast: ["甲", "乙", "丙"].map((name) => ({ name, look: "短发", voice: "男声" })),
    episodes: [
      {
        number: 1,
        title: "一",
        shots: [
          { seconds: 4, people: ["甲"], lines: [{ who: "甲", text: "好久不见。" }], visual: "正面近景", ...scene },
        ],
      },
    ],
  });
}
test("generated WAVs keep content IDs and real FFprobe durations, including sliced sample buffers", async () => {
  const x = Int16Array.from({ length: 32010 }, (_, i) => (i * 1151) % 20000 - 10000).subarray(9);
  const wave = registerPcm(x, 24000);
  const info = await probe(wave.file);
  assert.equal(info.duration, wave.duration);
  assert.equal(info.audioDuration, wave.audioDuration);
  assert.deepEqual(await pcm(wave.file, 24000), x);
  assert.equal((await register(undefined, wave.file)).name, wave.name);
  assert.throws(() => registerPcm(new Int16Array(), 24000), /PCM/);
});

test("concurrent probes share work, invalidate after replacement and recover from failed probes", async () => {
  const path = await tone(333, 1);
  const [a, b] = await Promise.all([cachedProbe(path), cachedProbe(path)]);
  assert.equal(a, b);
  assert.equal(a.duration, 1);
  await tone(333, 2);
  assert.equal((await cachedProbe(path)).duration, 2);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(path, "bad");
  await assert.rejects(cachedProbe(path));
  await tone(333, 3);
  assert.equal((await cachedProbe(path)).duration, 3);
});

test("voice fallback is reported independently of portrait scheduling", async (t) => {
  process.env.DRAMA_TTS = "invalid-relative-adapter";
  t.after(() => { delete process.env.DRAMA_TTS; });
  const saved = await save(script({ portrait: true }));
  assert.equal(readPlan(saved.planId).sound[1].shots[0].mode, "native");
  assert(saved.notes.some((n) => n.includes("改用原生音画")));
  await assert.rejects(save(script({ strictTiming: true })), /本地未找到匹配音色/);
});

test("recording is frozen, padded, previewed and covered by preflight without sending a second voice", async () => {
  const file = await tone(450, 1.6);
  const s = script({ dialogueAudio: file });
  const { planId } = await save(s);
  rmSync(file);
  const series = readPlan(planId);
  const sound = series.sound[1].shots[0];
  assert.equal(sound.mode, "drive");
  const { report, prepare } = await checklist(series, { planId });
  assert(report);
  const { shot } = prepare(1, 0, 0, new Map());
  assert.equal(shot.generate.dialogueAudio, sound.speech);
  assert.equal(shot.generate.duration, undefined);
  assert.deepEqual(shot.generate.voices, []);
  assert.equal(shot.prompt.match(/好久不见/g).length, 1);
  assert.match(shot.prompt, /<d>\[Chinese\]/);
  assert.match(shot.prompt, /fully_copy/);
  const { asset } = await import("../lib/media.js");
  assert.equal(asset(sound.speech, "audio").duration, 4);
});
test("narration stays local, foley follows trim, long recording is rejected", async () => {
  const path = await tone(480, 2);
  const s = script({ people: [], dialogueAudio: path, effects: [{ file: path, at: 0.2 }] });
  const story = s.episodes[0];
  const [track] = (await prepareSound(s, story, new Map())).shots;
  assert.equal(track.mode, "narration");
  const { request } = makeShot(s, story, 0, 0, new Map(), undefined, track);
  assert.deepEqual(request.dialogue, []);
  assert.equal(request.generate.dialogueAudio, undefined);
  assert(!request.prompt.includes("好久不见"));
  const mixed = localMix(track, 0.5, 2.5);
  assert.equal(mixed.effects[0].sourceStart, 0.3);
  assert.equal(mixed.effects[1].sourceStart, 0.5);
  assert.equal(mixed.subtitles[0].start, 0);
  story.shots[0].dialogueAudio = await tone(560, 4.5);
  story.music = { file: story.shots[0].dialogueAudio }; // Same import, stricter duration limit for dialogue.
  await assert.rejects(prepareSound(s, story, new Map()), /音频长度/);
});
test(
  "fixed system voices are distinct and timed per turn when available",
  { skip: process.platform !== "win32" },
  async (t) => {
    const s = script({
      seconds: 7,
      people: ["甲", "乙"],
      lines: [
        { who: "甲", text: "请你坐下。", pause: 0.45 },
        { who: "乙", text: "谢谢你。" },
      ],
    });
    s.cast[1].voice = "女声";
    const story = s.episodes[0];
    story.shots.push({ ...story.shots[0], people: ["甲"], lines: [story.shots[0].lines[0]] });
    const { shots } = await prepareSound(s, story, new Map());
    if (shots[0].mode !== "drive" && /本地未找到匹配音色/.test(shots[0].note)) return t.skip("No Chinese speech pack");
    assert.equal(shots[0].mode, "drive", shots[0].note);
    assert.equal(shots[1].voices[0], shots[0].voices[0]);
    assert.notEqual(shots[0].voices[0], shots[0].voices[1]);
    assert(Math.abs(shots[0].cues[1].start - shots[0].cues[0].end - 0.45) < 0.001);
    const prior = structuredClone(shots);
    story.shots[1].lines = [{ who: "甲", text: "再见。" }];
    const pack = await prepareSound(s, story, new Map([["甲", { voice: "nativeSample" }]]), { shots }, [
      { shot: 2, lines: story.shots[1].lines },
    ]);
    assert.equal(pack.shots[1].voices[0], prior[1].voices[0]);
    assert.deepEqual(shots, prior);
    assert.deepEqual(pack.shots[0], prior[0]);
  },
);
test("strong emotion uses native delivery, turns split unless deliberately blocked", async () => {
  const s = script({ visual: "近景哭泣，忍不住怒吼" });
  const story = s.episodes[0];
  assert.equal((await prepareSound(s, story, new Map())).shots[0].mode, "native");
  const people = ["甲", "乙", "丙"];
  const d = script({ people, lines: people.map((who) => ({ who, text: "你在哪？" })) });
  const strict = structuredClone(d);
  strict.episodes[0].shots[0].strictTiming = true;
  assert.equal(splitTurns(strict).length, 0);
  assert.equal(splitTurns(d).length, 1);
  assert.deepEqual(
    d.episodes[0].shots.map((s) => s.people),
    people.map((p) => [p]),
  );
  validate(d);
  const pair = script({
    people: people.slice(0, 2),
    lines: [
      { who: "乙", text: "等我！" },
      { who: "甲", text: "好。" },
    ],
  });
  const { request } = makeShot(pair, pair.episodes[0], 0, 0, new Map(), undefined, {
    mode: "drive",
    speech: "spoken",
    composition: "group",
  });
  assert.match(request.prompt, /Picture 1> fixes/);
  assert.match(request.prompt, /Subject 2> speaks .*等我/);
  assert.match(request.prompt, /Subject 1> listens silently/);
});
test("distinguish timing drift from a failed match, speaker swap, closed mouth and ASR uncertainty", () => {
  const x = Int16Array.from({ length: 2800 }, (_, i) => Math.sin(i * i * 0.128) * 12000);
  const y = new Int16Array(4000);
  y.set(x, 800);
  const timing = matchRecording(x, y);
  assert.equal(timing.drift, 0.4);
  assert.equal(timing.coverage, 1);
  assert.equal(matchRecording(x, new Int16Array(4000)).matches.length, 0);
  const scene = script({
    people: ["甲", "乙"],
    lines: [
      { who: "甲", text: "小陈你干得不错" },
      { who: "乙", text: "哎谢谢您" },
    ],
  }).episodes[0].shots[0];
  const report = {
    frames: [],
    unmatched: ["哎"],
    speech: [
      { start: 0, end: 1, speaker: "甲", caption: "小陈你干得不错", text: "小陈你干得不错" },
      { start: 1, end: 2, speaker: "乙", caption: "谢谢您", text: "谢谢您" },
    ],
  };
  const mesh = { fps: 24, values: Array.from({ length: 48 }, (_, i) => [0, (i % 2) * 0.2]) };
  const result = performance(scene, report, timing, mesh);
  assert(result.issues.some((i) => i.retry && /错位/.test(i.reason)));
  assert(result.issues.some((i) => !i.retry && /偏移/.test(i.reason)));
  assert(
    performance({ ...scene, strictTiming: true }, report, timing, mesh).issues.some(
      (i) => i.retry && /偏移/.test(i.reason),
    ),
  );
  assert(
    performance(scene, report, timing, { ...mesh, values: mesh.values.map(() => [0, 0]) }).issues.some(
      (i) => i.retry && /闭口/.test(i.reason),
    ),
  );
  assert(emotionalReplay(scene, report, timing));
  assert(!emotionalReplay(scene, { ...report, unmatched: ["不"] }, timing));
  assert(
    !emotionalReplay(scene, { ...report, speech: [{ ...report.speech[0], mixed: true }, report.speech[1]] }, timing),
  );
});
function amplitude(x, f, t) {
  let a = 0,
    b = 0;
  for (let i = t * 8000; i < t * 8000 + 1600; i++) {
    a += x[i] * Math.cos((i * f * Math.PI) / 4000);
    b += x[i] * Math.sin((i * f * Math.PI) / 4000);
  }
  return Math.hypot(a, b) / 800;
}
test("render drops the original voice and ducks only the score, preserves ambience and reuses picture", async () => {
  const original = join(home, "test.mp4");
  await ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=180x320:d=4:r=24",
    "-f",
    "lavfi",
    "-i",
    "sine=f=330:d=4",
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    original,
  ]);
  const reg = async (file) => (await register(undefined, file)).name;
  const id = await reg(original),
    voice = await reg(await tone(770)),
    fx = await reg(await tone(880, 0.3)),
    music = await reg(await tone(220, 0.6)),
    ambient = await reg(await tone(660, 0.6));
  const data = {
    name: "mixTest",
    shots: [{ id: "sample", asset: id }],
    timeline: [
      {
        shot: "sample",
        volume: 0,
        effects: [
          { kind: "narration", audio: voice, at: 1, volume: 1 },
          { kind: "foley", audio: fx, at: 3, volume: 0.25 },
        ],
      },
    ],
    music: { audio: music, volume: 0.24 },
    ambience: { audio: ambient, volume: 0.12 },
    targetLufs: -16,
  };
  for (const i of [0, 1]) {
    const dir = join(output, "mix" + i);
    mkdirSync(dir, { recursive: true });
    const file = await render(episode.parse(data), new Map([["sample", original]]), dir, new Map(), () => {});
    const info = await probe(file);
    assert(info.audio && Math.abs(info.duration - 4) < 0.06);
    const report = JSON.parse(readFileSync(join(dir, "export.json"), "utf8"));
    assert.equal(report.videoReused, !!i);
    const x = await pcm(file, 8000);
    assert(amplitude(x, 770, 1.4) > 500);
    assert(amplitude(x, 330, 1.4) < 100);
    assert(amplitude(x, 880, 3.05) > 100);
    assert(amplitude(x, 220, 1.4) < 0.85 * amplitude(x, 220, 0.5));
    assert(amplitude(x, 660, 1.4) > 0.85 * amplitude(x, 660, 0.5));
    data.music.volume = 0.17;
  }
});
