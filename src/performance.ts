import { existsSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Scene } from "./contract.ts";
import { emotional, narrator } from "./story.ts";
import { lipPython, lipEntry, lipEnv } from "./resources.ts";
import { asset, modelWorker } from "./media.ts";
import { data } from "./storage.ts";
import { hash } from "./content.ts";
import { normalize, type Report } from "./dialogue.ts";
import { pcm, type Sound } from "./soundtrack.ts";

type Mark = { at: number; offset: number; correlation: number };
export type Timing = { windows: number; matches: Mark[]; coverage: number; drift: number; spread: number };
export type Lips = { fps: number; values: number[][]; brows?: number[][] };
type Check = { reason: string; weight: number; retry: boolean };
export type Performance = {
  timing?: Timing;
  method?: "landmarks" | "sampled";
  frames?: number;
  tracked?: number;
  expression?: { mouth: number; brow: number; dynamicsDb: number };
  turns: { who: string; start: number; end: number; motion: number[]; offset?: number }[];
  issues: Check[];
};
const round = (n: number) => +n.toFixed(3);

// Search for copies of short portions of the actual waveform. Ignore quiet
// windows and ambiguous peaks (e.g. repeated notes). Lack of matches is not a lag.
export function matchRecording(x: Int16Array, y: Int16Array, rate = 2000): Timing {
  const size = Math.round(0.3 * rate),
    step = Math.round(0.2 * rate);
  if (!Number.isSafeInteger(rate) || step < 1) throw Error("录音对齐采样率无效");
  const split = Math.ceil(size / 4);
  const minimum = 0.83, ambiguity = 0.025;
  const energy = new Float64Array(y.length + 1),
    sum = new Float64Array(y.length + 1);
  for (let j = 0; j < y.length; j++) {
    energy[j + 1] = energy[j] + y[j] * y[j];
    sum[j + 1] = sum[j] + y[j];
  }
  const matches: Mark[] = [];
  let windows = 0;
  for (let i = 0; i + size <= x.length; i += step) {
    const block = x.subarray(i, i + size);
    const avg = block.reduce((a, b) => a + b, 0) / size;
    const power = block.reduce((a, b) => a + (b - avg) ** 2, 0);
    if (power < size * 90 ** 2) continue;
    windows++;
    let best = 0,
      peak = 0;
    const peaks: { at: number; score: number }[] = [];
    const from = Math.max(0, i - rate * 3),
      to = Math.min(y.length - size, i + rate * 3);
    let prefixSum = 0, tailPower = 0;
    for (let k = 0; k < split; k++) prefixSum += block[k];
    for (let k = split; k < size; k++) tailPower += (block[k] - avg) ** 2;
    for (let j = from; j <= to; j++) {
      const total = sum[j + size] - sum[j];
      const p = energy[j + size] - energy[j] - (total * total) / size;
      if (p < size * 50 ** 2) continue;
      // Bound the remaining centered dot product by Cauchy-Schwarz. Even a
      // secondary peak can disqualify the best match, so keep the ambiguity margin.
      const mean = total / size;
      const head = sum[j + split] - sum[j];
      const remaining = energy[j + size] - energy[j + split] -
        2 * mean * (total - head) + (size - split) * mean * mean;
      let dot = 0;
      for (let k = 0; k < split; k++) dot += block[k] * y[j + k];
      const centered = dot - avg * head - mean * (prefixSum - split * avg);
      const bound = Math.abs(centered) + Math.sqrt(tailPower * Math.max(0, remaining));
      const norm = Math.sqrt(power * p);
      const threshold = Math.max(best, minimum) - ambiguity;
      if (bound < (threshold - 1e-8) * norm) continue;
      for (let k = split; k < size; k++) dot += block[k] * y[j + k];
      const v = Math.abs(dot - avg * total) / norm;
      if (v < threshold) continue;
      peaks.push({ at: j, score: v });
      if (v > best) {
        best = v;
        peak = j;
      }
    }
    if (best < minimum || peaks.some((s) => s.score >= best - ambiguity && Math.abs(s.at - peak) > 0.08 * rate)) continue;
    matches.push({ at: round((i + size / 2) / rate), offset: round((peak - i) / rate), correlation: round(best) });
  }
  const offsets = matches.map((m) => m.offset).sort((a, b) => a - b);
  const lo = offsets[Math.floor(offsets.length * 0.1)] ?? 0,
    hi = offsets[Math.floor(offsets.length * 0.9)] ?? 0;
  return {
    windows,
    matches,
    coverage: round(matches.length / Math.max(1, windows)),
    drift: Math.max(Math.abs(lo), Math.abs(hi)),
    spread: round(hi - lo),
  };
}

export async function waveform(file: string, input: string, decoded = pcm(file, 2000)) {
  const [src, dst] = await Promise.all([pcm(input, 2000), decoded]);
  return matchRecording(src, dst);
}

let detector: ReturnType<typeof modelWorker> | undefined;
let idle: NodeJS.Timeout | undefined;
let queue = Promise.resolve();
export function closeLips() {
  clearTimeout(idle);
  detector?.close();
  detector = undefined;
}
export async function landmarks(file: string, count: number): Promise<Lips | undefined> {
  if (!existsSync(lipPython) || !existsSync(join(lipEnv, "ready"))) return;
  const stat = statSync(file);
  const cache = join(data, "lips-" + hash([2, file, stat.size, stat.mtimeMs, count]) + ".json");
  const task = queue.then(async () => {
    if (existsSync(cache)) {
      try {
        const saved = JSON.parse(readFileSync(cache, "utf8"));
        if (saved?.fps > 0 && saved.values?.length) return saved as Lips;
      } catch {
        /* Recompute an incomplete cache. */
      }
    }
    clearTimeout(idle);
    detector ??= modelWorker(lipPython, ["-I", "-u", lipEntry, "--server"], 120000);
    try {
      const result = await detector.request<Lips | null>({ file, count });
      if (result && result.fps > 0 && result.values?.length) {
        try {
          writeFileSync(cache, JSON.stringify(result));
        } catch {
          /* optional cache */
        }
        return result;
      }
    } catch (e) {
      closeLips();
      throw e;
    } finally {
      idle = setTimeout(closeLips, 45000);
      idle.unref();
    }
  });
  queue = task.then(
    () => {},
    () => {},
  );
  return task;
}

function range(list: number[]) {
  const values = list.sort((a, b) => a - b);
  return round(values[Math.floor(values.length * 0.9)] - values[Math.floor(values.length * 0.1)]);
}

export function performance(
  scene: Scene,
  report: Report,
  timing?: Timing,
  mesh?: Lips,
  samples?: Int16Array,
): Performance {
  const result: Performance = { timing, turns: [], issues: [] };
  function issue(reason: string, weight = 0, retry = weight > 0) {
    result.issues.push({ reason, weight, retry });
  }
  if (timing) {
    if (timing.matches.length < 2 || timing.coverage < 0.35) {
      issue("未能可靠匹配输入录音，按实际同期声复核", scene.strictTiming ? 35 : 0);
    } else if (timing.drift > 0.18) {
      issue(
        "对白相对录音偏移约 " + timing.drift + " 秒" + (timing.spread > 0.12 ? "，分段偏移不同" : "") + "，保留同期声",
        scene.strictTiming ? 40 : 4,
        !!scene.strictTiming,
      );
    }
  }
  if (narrator(scene) || !scene.lines.length || !scene.people.length) return result;
  const count = scene.people.length;
  const together = count === 2 && scene.people.every((p) => scene.lines.some((l) => l.who === p));
  const obscured = /背影|背对|剪影|遮脸|远景|画外|背面|蒙面|不露脸/.test(scene.visual);
  if (
    !obscured &&
    together &&
    report.frames.length >= 4 &&
    report.frames.filter((f) => f.faceCount >= 2).length < report.frames.length * 0.48 &&
    (!mesh || mesh.values.filter((row) => row.length === 2).length < mesh.values.length * 0.48)
  )
    issue("双人同框不足，无法看到听者反应", 32);
  if (obscured || count > 2) return result;
  const rows = mesh
    ? mesh.values.map((v, i) => ({ at: i / mesh.fps, v }))
    : report.frames.map((f) => ({ at: f.at, v: f.mouths ?? [] }));
  result.frames = rows.length;
  result.method = mesh ? "landmarks" : "sampled";
  result.tracked = rows.filter((f) => f.v.length === count).length;
  if (emotional(scene) && mesh?.brows && count === 1 && result.tracked >= rows.length * 0.7 && samples) {
    const power: number[] = [];
    for (let i = 0; i + 80 <= samples.length; i += 80) {
      const db = 10 * Math.log10(samples.subarray(i, i + 80).reduce((s, x) => s + x * x, 0) / 80 + 1);
      if (db > 44) power.push(db);
    }
    const brow = mesh.brows.flat();
    if (brow.length > 12 && power.length > 15) {
      const stats = (result.expression = {
        mouth: range(mesh.values.flat()),
        brow: range(brow),
        dynamicsDb: range(power),
      });
      if (stats.brow < 0.014 && stats.mouth < 0.06 && stats.dynamicsDb < 8)
        issue("强情绪段眉眼、口部与声音起伏均小，复核表演力度");
    }
  }
  for (const s of report.speech) {
    if (!s.speaker || !s.caption || s.end - s.start < 0.44) continue;
    const index = scene.people.indexOf(s.speaker);
    if (index < 0) continue;
    const frames = rows.filter((f) => f.at >= s.start - 0.04 && f.at < s.end + 0.04 && f.v.length === count);
    if (frames.length < (mesh ? Math.max(8, (s.end - s.start) * mesh.fps * 0.65) : 3)) continue;
    const motion = scene.people.map((_, i) => range(frames.map((f) => f.v[i])));
    const offsets = timing?.matches
      .filter((m) => m.at + m.offset >= s.start && m.at + m.offset <= s.end)
      .map((m) => m.offset)
      .sort((a, b) => a - b);
    const offset = offsets && offsets.length >= 2 ? offsets[Math.floor(offsets.length / 2)] : undefined;
    result.turns.push({ who: s.speaker, start: s.start, end: s.end, motion, offset });
    const active = motion[index],
      other = motion[1 - index] ?? 0;
    if (mesh) {
      const closed = frames.filter((f) => f.v[index] < 0.034).length > frames.length * 0.86;
      if (active < 0.035 && other > 0.095 && together)
        issue(s.start + " 秒疑似发言归属错位，" + s.speaker + "口型弱而听者在动", 42);
      else if (closed && active < 0.026 && s.end - s.start > 0.64)
        issue(s.start + " 秒有对白但" + s.speaker + "持续闭口", 40);
      else if (together && active > 0.13 && other > 0.13) issue(s.start + " 秒两人口部同时活动，复核是否抢话");
    } else if (active < 0.012 && (other > 0.12 || frames.length >= 4))
      issue(s.start + " 秒抽帧中说话人口部变化较小，请复核口型");
  }
  if (mesh && !result.turns.length && report.speech.some((s) => s.caption))
    issue("嘴部跟踪或发言对齐不足，无法确认口型");
  if (
    !mesh &&
    together &&
    result.turns.filter((t) => {
      const active = scene.people.indexOf(t.who);
      return t.motion[active] < 0.012 && t.motion[1 - active] > 0.12;
    }).length >= 2
  )
    issue("多个发言段里听者口部活动明显，疑似发言归属错位", 35);
  return result;
}

export async function inspectPerformance(file: string, scene: Scene, report: Report, track?: Sound) {
  const visible = scene.lines.length && scene.people.length > 0 && scene.people.length <= 2 && !narrator(scene);
  const input = track?.mode === "drive" && track.speech ? asset(track.speech, "audio").file : undefined;
  const expression = visible && emotional(scene);
  const decoded = input || expression ? pcm(file, 2000) : undefined;
  const [timing, lips, samples] = await Promise.all([
    input ? waveform(file, input, decoded).catch(() => undefined) : undefined,
    visible ? landmarks(file, scene.people.length).catch(() => undefined) : undefined,
    expression ? decoded?.catch(() => undefined) : undefined,
  ]);
  const result = performance(scene, report, timing, lips, samples);
  if (!timing && track?.mode === "drive")
    result.issues.push({
      reason: "录音对齐不可用，请核对时间",
      weight: scene.strictTiming ? 35 : 0,
      retry: !!scene.strictTiming,
    });
  return result;
}

// A transcription may omit the first words of a sob. Require actual matching
// audio throughout the take and no conflicting speech before downgrading to review.
export function emotionalReplay(scene: Scene, r: Report, t?: Timing) {
  if (
    !t ||
    t.coverage < 0.8 ||
    t.matches.length < 5 ||
    r.speech.some((s) => s.suspected || s.mixed || s.extra || s.voiceMismatch)
  )
    return false;
  const expected = normalize(scene.lines.map((l) => l.text).join(""));
  const heard = normalize(r.speech.map((s) => s.text).join(""));
  const interjection = /[哎唉欸诶嗯啊哦呀]/gu;
  if (
    r.unmatched.length === 1 &&
    /^[哎唉欸诶嗯啊哦呀]$/.test(r.unmatched[0]) &&
    heard.length >= 6 &&
    expected.replace(interjection, "") === heard.replace(interjection, "") &&
    scene.lines.every((l) => r.speech.some((s) => s.caption && s.speaker === l.who)) &&
    r.speech
      .filter((s) => !s.caption)
      .every(
        (s) => s.end - s.start < 0.55 && t.matches.some((m) => m.at + m.offset >= s.start && m.at + m.offset <= s.end),
      )
  )
    return true;
  if (t.drift > 0.06 || !emotional(scene)) return false;
  return (
    heard.length >= 6 &&
    expected.endsWith(heard) &&
    expected.length - heard.length <= 3 &&
    !/[不没无未零一二三四五六七八九十0-9]/.test(expected.slice(0, expected.length - heard.length))
  );
}
