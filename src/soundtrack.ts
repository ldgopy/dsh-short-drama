import { lstatSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Scene, Script, Story } from "./contract.ts";
import { validateAudio } from "./content.ts";
import { importAsset } from "./imports.ts";
import { asset, ffmpeg, register } from "./media.ts";
import { data } from "./storage.ts";
import { emotional, narrator, silentScene, type Library } from "./story.ts";
import { synthesize, type Utterance } from "./localSpeech.ts";

type Bed = { audio: string; volume: number };
export type Cue = { start: number; end: number; text: string; who: string };
export type Sound = {
  mode: "native" | "narration" | "drive" | "ambient" | "silent";
  speech?: string;
  cues?: Cue[];
  voices?: string[];
  note?: string;
  samples?: { who: string; audio: string }[];
  composition?: string;
  effects?: (Bed & { at: number })[];
};
export type Soundtrack = { shots: Sound[]; music?: Bed; ambience?: Bed };
export function soundLabel(s?: Sound) {
  if (!s) return "沿用原片声音策略";
  return [
    { native: "H3 原生音画", drive: "录音参考与同期表演", narration: "独立旁白", ambient: "现场环境", silent: "静音" }[
      s.mode
    ],
    s.voices?.join(" / "),
    s.note,
  ]
    .filter(Boolean)
    .join(" · ");
}

async function localAudio(path: string, max: number) {
  validateAudio(path);
  const f = lstatSync(path);
  if (!f.isFile() || !f.size || f.size > 256 * 1024 * 1024) throw Error("音频需为不超过 256 MiB 的本地普通文件");
  const audio = await register(undefined, path);
  if (audio.width || audio.duration > max + 0.03 || audio.duration < 0.1)
    throw Error("音频长度不符，最长 " + max + " 秒，请调整时长");
  return audio;
}

export async function pcm(file: string, rate: number) {
  const bytes = await ffmpeg([
    "-protocol_whitelist",
    "file,pipe",
    "-i",
    file,
    "-t",
    "16",
    "-vn",
    "-ar",
    String(rate),
    "-ac",
    "1",
    "-f",
    "s16le",
    "pipe:1",
  ]);
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
}
const rate = 24000;
function audible(x: Int16Array) {
  let a = 0,
    b = x.length;
  while (a < b && Math.abs(x[a]) < 100) a++;
  while (b > a && Math.abs(x[b - 1]) < 100) b--;
  let power = 0;
  for (let i = a; i < b; i++) power += x[i] * x[i];
  if (b - a < rate * 0.06 || power < (b - a) * 160 ** 2) throw Error("对白录音没有可用声音或响度过低");
  return [Math.max(0, a - 960), Math.min(x.length, b + 1440)];
}

// Match the level of synthesized lines before assembling them. Leave user recordings intact.
function levelLine(x: Int16Array) {
  let peak = 0,
    power = 0;
  for (const n of x) {
    peak = Math.max(peak, Math.abs(n));
    power += n * n;
  }
  const gain = Math.min(4, 28500 / peak, 3500 / Math.sqrt(power / x.length));
  for (let i = 0; i < x.length; i++) x[i] = Math.round(x[i] * gain);
  return x;
}

async function storeWave(file: string, x: Int16Array) {
  const buf = Buffer.alloc(44);
  buf.write("RIFF");
  buf.writeUInt32LE(x.byteLength + 36, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(x.byteLength, 40);
  writeFileSync(file, Buffer.concat([buf, Buffer.from(x.buffer, x.byteOffset, x.byteLength)]));
  return (await register(undefined, file)).name;
}

function delivery(script: Script, scene: Scene, refs: Library) {
  if (!scene.lines.length) return silentScene(scene) ? "silent" : "ambient";
  if (scene.audioMode === "native") return "native";
  const mode = narrator(scene) && scene.audioMode !== "drive" ? "narration" : "drive";
  if (
    scene.dialogueAudio ||
    scene.strictTiming ||
    scene.audioMode === "drive" ||
    scene.audioMode === "narration" ||
    scene.lines.some((l) => script.cast.find((c) => c.name === l.who)?.speechVoice)
  )
    return mode;
  if (scene.lines.some((l) => refs.get(l.who)?.voice || script.cast.find((c) => c.name === l.who)?.actorId))
    return "native";
  if (mode === "drive" && !process.env.DRAMA_TTS && (emotional(scene) || /爆炸|追逐|打斗|搏斗|厮杀/.test(scene.visual)))
    return "native";
  return mode;
}

function gender(actor: Script["cast"][number]) {
  const female = /女|姑娘|少女|母亲|婆婆|姐姐|妹妹|女孩|\bfemale\b/i;
  if (female.test(actor.voice)) return "Female";
  if (/男|\bmale\b/i.test(actor.voice)) return "Male";
  return female.test(actor.look) ? "Female" : "Male";
}

async function recording(s: Sound, scene: Scene, dir: string, index: number, lines: Utterance[], names: string[]) {
  const dst = new Int16Array(scene.seconds * rate);
  const file = join(dir, "mix" + index + ".wav");
  const cues: Cue[] = [];
  const samples = new Map<string, Int16Array>();
  if (scene.dialogueAudio) {
    const ref = await localAudio(scene.dialogueAudio, scene.seconds);
    const x = await pcm(ref.file, rate);
    const [a, b] = audible(x);
    if (b > dst.length + 1) throw Error("对白音频超出镜头，请延长镜头，不能裁掉尾音");
    dst.set(x.subarray(0, dst.length));
    if (scene.lines.every((l) => l.who === scene.lines[0].who)) samples.set(scene.lines[0].who, x.subarray(a, b));
    // Until the recording has been transcribed, avoid inventing word-level timings.
    cues.push({
      who: scene.lines[0].who,
      text: scene.lines.map((l) => l.text).join(" "),
      start: a / rate,
      end: b / rate,
    });
    s.voices = ["本机录音"];
  } else {
    const people = new Map<string, string>();
    for (const [j, l] of lines.entries()) {
      if (!names[j] || names[j] === "-") throw Error("本地未找到匹配音色");
      if (people.has(l.role) && people.get(l.role) !== names[j]) throw Error("配音引擎未保持同一角色音色");
      people.set(l.role, names[j]);
    }
    if (new Set(people.values()).size < people.size) throw Error("本机缺少可区分的多人音色");
    s.voices = [...people.values()];
    const parts = [];
    for (const [i, l] of lines.entries()) {
      const x = await pcm(l.output, rate);
      const [a, b] = audible(x);
      const gap = scene.lines[i].pause ?? (i === lines.length - 1 ? 0 : lines[i + 1].role === l.role ? 0.2 : 0.36);
      parts.push({ l, voice: x.subarray(a, b), gap: Math.round(rate * gap), a, b });
    }
    let pos = Math.round(rate * 0.28);
    const room = dst.length - pos - rate * 0.1 - parts.reduce((n, p) => n + p.gap, 0);
    const duration = parts.reduce((n, p) => n + p.voice.length, 0);
    const speed = duration / room;
    const overrun = "预配音超时，请延长或拆分此镜";
    if (room <= 0 || speed > 1.15 || (scene.strictTiming && speed > 1)) throw Error(overrun);
    if (speed > 1) s.note = "预配音保留音高，语速调整至 " + Math.min(1.15, speed + 0.015).toFixed(2) + " 倍";
    for (const part of parts) {
      const { l, a, b, gap } = part;
      let voice = part.voice;
      if (speed > 1) {
        const bytes = await ffmpeg([
          "-protocol_whitelist",
          "file,pipe",
          "-i",
          l.output,
          "-vn",
          "-af",
          "aresample=24000,atrim=start_sample=" + a + ":end_sample=" + b + ",atempo=" + Math.min(1.15, speed + 0.015),
          "-ac",
          "1",
          "-f",
          "s16le",
          "pipe:1",
        ]);
        voice = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
        audible(voice);
      }
      if (pos + voice.length + gap > dst.length - 0.06 * rate) throw Error(overrun);
      dst.set(levelLine(voice), pos);
      if (voice.length > (samples.get(l.role)?.length ?? 0)) samples.set(l.role, voice);
      cues.push({ start: pos / rate, end: (pos + voice.length) / rate, text: l.text, who: l.role });
      pos += voice.length + gap;
    }
  }
  s.speech = await storeWave(file, dst);
  s.cues = cues;
  if (s.mode === "drive") {
    s.samples = [];
    for (const [who, voice] of samples)
      if (voice.length >= 1.2 * rate)
        s.samples.push({
          who,
          audio: await storeWave(
            join(dir, "sample" + index + "-" + s.samples.length + ".wav"),
            voice.subarray(0, 8 * rate),
          ),
        });
  }
}

// Freeze every import before preflight. A child plan must never silently re-read a parent's paths.
export async function prepareSound(
  script: Script,
  story: Story,
  refs: Library,
  parent?: Soundtrack,
  changes?: {
    shot: number;
    composition?: string;
    dialogueAudio?: string;
    effects?: Scene["effects"];
    lines?: Scene["lines"];
    seconds?: number;
    audioMode?: Scene["audioMode"];
    people?: string[];
  }[],
) {
  const dir = mkdtempSync(join(data, "sound-"));
  const pack: Soundtrack = parent ? structuredClone(parent) : { shots: [] };
  const work: { scene: Scene; s: Sound; i: number; start: number; lines: Utterance[] }[] = [];
  const requests: Utterance[] = [];
  // Reserve system voices only for speaking roles. Never cycle back to the same
  // voice when two characters have separate close-ups in the same conversation.
  const spoken = new Set(
    script.episodes.flatMap((e) =>
      e.shots.flatMap((s) => (s.dialogueAudio || s.audioMode === "native" ? [] : s.lines.map((l) => l.who))),
    ),
  );
  const actors = script.cast.filter((c) => spoken.has(c.name) && !c.speechVoice);
  const pinned = new Map<string, string>();
  for (const item of parent?.shots ?? []) {
    if (!item?.voices || item.voices[0] === "本机录音") continue;
    const roles = [...new Set(item.cues?.map((c) => c.who))];
    roles.forEach((who, i) => pinned.set(who, item.voices![i]));
  }
  try {
    if (!changes)
      for (const k of ["music", "ambience"] as const) {
        const bed = story[k];
        if (bed)
          pack[k] = {
            audio: (await localAudio(bed.file, 21600)).name,
            volume: bed.volume ?? (k === "music" ? 0.22 : 0.12),
          };
      }
    for (const [i, scene] of story.shots.entries()) {
      const change = changes?.find((c) => c.shot === i + 1);
      const prior = pack.shots[i];
      if (changes && !change) continue;
      const s: Sound = (pack.shots[i] = prior ?? { mode: delivery(script, scene, refs) });
      if (scene.composition && (!changes || change?.composition))
        s.composition = (await importAsset(scene.composition, true)).id;
      if (change?.people && !change.composition) delete s.composition;
      if (scene.effects && (!changes || change?.effects)) {
        s.effects = [];
        for (const e of scene.effects)
          s.effects.push({ audio: (await localAudio(e.file, 60)).name, at: e.at, volume: e.volume ?? 0.5 });
      }
      if (change && !change.lines && !change.seconds && !change.people && !change.dialogueAudio && !change.audioMode) {
        if (!prior && scene.lines.length) s.mode = "native";
        continue;
      }
      if (change && !change.dialogueAudio && scene.dialogueAudio && prior?.speech && !change.lines) {
        if (change.seconds && change.seconds !== asset(prior.speech, "audio").duration)
          throw Error("改变录音时长时请重新提供匹配的录音");
        s.mode = delivery(script, scene, refs);
        continue;
      }
      const reuse =
        !!prior?.speech &&
        !scene.dialogueAudio &&
        !change?.audioMode &&
        !change?.people &&
        prior.voices?.[0] !== "本机录音" &&
        (prior.mode === "narration") === !!narrator(scene);
      delete s.speech;
      delete s.cues;
      delete s.voices;
      delete s.note;
      delete s.samples;
      if (!reuse || !scene.lines.length) s.mode = delivery(script, scene, refs);
      if (s.mode !== "narration" && s.mode !== "drive") continue;
      const lines = scene.dialogueAudio
        ? []
        : scene.lines.map((l, j) => {
            const actor = script.cast.find((c) => c.name === l.who)!;
            return {
              role: l.who,
              gender: gender(actor),
              direction: actor.voice,
              voice: actor.speechVoice ?? pinned.get(l.who),
              index: Math.max(0, actors.filter((c) => gender(c) === gender(actor)).indexOf(actor)),
              text: l.text,
              emotion: l.emotion,
              output: join(dir, i + "-" + j + ".wav"),
            };
          });
      work.push({ scene, s, i, lines, start: requests.length });
      requests.push(...lines);
    }
    let names: string[] = [];
    if (requests.length && (process.platform === "win32" || process.env.DRAMA_TTS)) {
      try {
        names = await synthesize(requests);
      } catch (e) {
        console.error("预配音不可用", String(e).slice(0, 240));
      }
    }
    let next = 0;
    async function prepare() {
      while (next < work.length) {
        const { scene, s, i, start, lines } = work[next++];
        try {
          await recording(s, scene, dir, i, lines, names.slice(start, start + lines.length));
        } catch (e) {
          if (
            scene.dialogueAudio ||
            scene.strictTiming ||
            (scene.audioMode && scene.audioMode !== "auto") ||
            scene.lines.some((l) => script.cast.find((c) => c.name === l.who)?.speechVoice) ||
            parent?.shots[i]?.speech
          )
            throw Error("第" + story.number + "集第" + (i + 1) + "镜 " + String(e));
          s.mode = "native";
          delete s.voices;
          delete s.samples;
          delete s.speech;
          delete s.cues;
          s.note =
            String(e)
              .replace(/^Error: /, "")
              .slice(0, 100) + "，改用原生音画";
        }
      }
    }
    await Promise.all(
      [prepare(), prepare()].map((p) =>
        p.catch((e) => {
          next = work.length;
          return e;
        }),
      ),
    ).then((results) => {
      const err = results.find(Boolean);
      if (err) throw err;
    });
    const chosen = new Map<string, string>();
    const unavailable = new Set<string>();
    for (const [i, s] of pack.shots.entries()) {
      if (!s || story.shots[i].dialogueAudio) continue;
      const roles = [...new Set(story.shots[i].lines.map((l) => l.who))];
      if (s.note && s.mode === "native" && narrator(story.shots[i])) unavailable.add(roles[0]);
      s.voices?.forEach((name, j) => {
        const role = roles[j];
        if (chosen.has(role) && chosen.get(role) !== name)
          throw Error(role + " 的配音引擎返回了不同音色，请固定 speechVoice");
        chosen.set(role, name);
      });
    }
    // A failed line must not switch the narrator to another voice halfway through an episode.
    if (!changes)
      for (const [i, scene] of story.shots.entries()) {
        const role = narrator(scene);
        if (!role || !unavailable.has(role) || pack.shots[i].mode !== "narration" || scene.dialogueAudio) continue;
        if (scene.audioMode === "narration" || scene.strictTiming)
          throw Error(role + " 的部分旁白无法预配，请检查镜头时长");
        pack.shots[i] = {
          mode: "native",
          composition: pack.shots[i].composition,
          effects: pack.shots[i].effects,
          note: "同一讲述者有片段无法预配，本集统一使用原生音画和音色参考",
        };
      }
    return pack;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
