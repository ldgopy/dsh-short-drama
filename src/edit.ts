import { join } from "node:path";
import { scanSource } from "./inspect.ts";
import { draftEpisode } from "./draft.ts";
import { getJob } from "./jobs.ts";
import { extract, hash } from "./media.ts";
import type { Quality } from "./resources.ts";
import { captionPolicy, normalize, readReviews, type Report } from "./dialogue.ts";
import { episode, type Span } from "./spec.ts";
import type { Scene, Script, Story } from "./contract.ts";
import type { Library } from "./story.ts";

export type Take = {
  jobId: number;
  voiceChecks?: { speaker: string; at: number; score?: number; mismatch: boolean }[];
  cost: number;
  retake?: boolean;
  problems: string[];
  edits: string[];
  keep: Span[];
};

export function source(jobId: number) {
  const { tasks, dir } = getJob(jobId);
  const report = readReviews(dir)?.[0];
  if (!report || tasks.length !== 1) throw Error("缺少单镜质检结果 " + jobId);
  return { report, file: tasks[0].file };
}

function portraits(report: Report) {
  return report.frames.filter((f) => f.faceCount === 1 && !f.text.length)
    .sort((a, b) => Number(b.angle === "front") - Number(a.angle === "front") || Math.abs(a.at - report.frames.at(-1)!.at / 2) - Math.abs(b.at - report.frames.at(-1)!.at / 2));
}

function possibleMisread(s: Report["speech"][number]) {
  return s.caption && (s.dialogueScore < 0.93 || s.mismatchAt != null ||
    normalize(s.caption).replace(/[她它]/g, "他") !== normalize(s.text).replace(/[她它]/g, "他"));
}

// ACT: 拼音相同也可能声调有误。只豁免已对齐的单字疑点，保留成片复听标记。
async function needsSpeechRetake(lines: Report["speech"]) {
  if (!lines.length) return false;
  const { pinyin } = await import("pinyin-pro");
  const sound = (s: string) => pinyin(s, { toneType: "none" });
  return lines.some((line) => {
    const heard = normalize(line.text).replace(/〇/g, "零");
    const expected = normalize(line.caption!).replace(/〇/g, "零");
    if (heard === expected) return false;
    if (heard.length !== expected.length || heard.length < 4) return true;
    const differences = [...expected].flatMap((c, i) => c === heard[i] ? [] : [c + heard[i]]);
    if (differences.length !== 1 || !/^\p{Script=Han}{2}$/u.test(differences[0])) return true;
    if (/[零一二三四五六七八九十百千万亿两不没未别无莫非否勿]/.test(differences[0])) return true;
    return sound(heard) !== sound(expected);
  });
}

export async function evaluate(jobId: number, scene: Scene, refs: Library, needsPortrait = true): Promise<Take> {
  const { report, file } = source(jobId);
  const info = await scanSource(file);
  const { motion, duration, audio } = info;
  const problems: string[] = [], edits: string[] = [];
  let cost = 0;
  let retake = false;
  function issue(text: string, weight: number, required = weight > 0) {
    problems.push(text);
    cost += weight;
    retake ||= required;
  }
  if (!audio && scene.lines.length) issue("对白镜头无声", 150);
  if (report.unmatched.length) issue("未对齐台词 " + report.unmatched.join("、"), 40 + report.unmatched.join("").length);
  if (report.speech.some((s) => s.mixed)) issue("提示词可能混读", 42);
  const unclear = report.speech.filter((s) => !s.caption && !s.extra && !report.autoMute.some(([a]) => a === s.start));
  if (unclear.length) issue("有待听辨的语音", unclear.some((s) => normalize(s.text).length > 1) ? 18 : 0);
  const misread = report.speech.filter(possibleMisread);
  if (misread.length) issue("疑似错字或同音字", 12, await needsSpeechRetake(misread));
  if (scene.people.length === 1 && !refs.get(scene.people[0])?.picture && !portraits(report).length)
    issue("未提取到干净的单人正面参考", 15, needsPortrait || !report.frames.some((f) => f.faceCount === 1));
  for (const flag of report.flags) {
    if (/相似度低|外观可能变化|未检出人脸/.test(flag)) issue(flag, flag.includes("参考图未检出") ? 0 : 25);
  }
  const { embedded, crop, conflict } = captionPolicy(report.frames, report.speech, info);
  if (embedded.size) edits.push("保留匹配的原字幕，跳过重复压字");
  if (conflict && !crop) issue("疑似字幕冲突，保留构图待复核", 14);
  const drift = report.speech.filter((s) => s.voiceMismatch);
  for (const s of drift) {
    const reliable = s.end - s.start >= 1.6 || drift.filter((v) => v.speaker === s.speaker).length > 1;
    issue(s.speaker + " 疑似音色漂移 " + s.start + "秒，相似度 " + s.voiceScore, reliable ? 18 : 0);
  }
  if (motion.counts.gap) {
    edits.push("按24帧重整异常时间戳");
    if (motion.events.some((e) => e.kind === "gap" && (e.duration ?? 0) > 0.16)) issue("原片存在长时间丢帧", 25);
  }
  const clean = (a: number, b: number) => !report.speech.some((s) => s.end + 0.12 > a && s.start - 0.12 < b);
  let start = 0, end = duration;
  for (const e of motion.events) {
    if (e.kind !== "still" || !e.duration || e.duration < 0.8) continue;
    const last = e.at + e.duration;
    if (e.at < 0.15 && last < duration - 1 && clean(0, last)) {
      start = last - 0.16;
      edits.push("修剪片头冻结");
    } else if (duration - last < 0.15 && e.at > 1 && clean(e.at, duration)) {
      end = e.at + 0.16;
      edits.push("修剪片尾冻结");
    } else if (e.duration > 1.5) issue("持续静帧 " + e.at + "秒", 10);
  }
  const cuts = motion.events.filter((e) => e.kind === "cut");
  const keep: Span[] = [];
  // 只处理两个紧邻突变之间的无对白闪帧，正常转场和反打不删。
  for (let i = 1; i < cuts.length; i++) {
    const a = cuts[i - 1], b = cuts[i];
    if (b.frame - a.frame > 2 || a.at < start + 0.2 || b.at > end - 0.2) continue;
    if (!clean(a.at, b.at) || keep.length >= 2) {
      issue("疑似闪帧 " + a.at + "秒", 20);
      continue;
    }
    keep.push([start, a.at]);
    start = b.at;
    edits.push("剪除" + a.at + "秒处疑似闪帧");
    i++;
  }
  if (end <= start + 0.25) {
    keep.length = 0;
    start = 0;
    end = duration;
    issue("过长静帧", 15);
  }
  keep.push([start, end]);
  const voiceChecks = report.speech.flatMap((s) => s.speaker && refs.get(s.speaker)?.voice
    ? [{ speaker: s.speaker, at: s.start, score: s.voiceScore, mismatch: s.voiceMismatch }] : []);
  return { jobId, problems, edits, cost, keep, voiceChecks, retake };
}

type Segment = { shot: string; at: number; sourceFrame: number; frames: number };

export function speechNotes(takes: Take[], segments: Segment[]) {
  return takes.flatMap((take, i) => {
    if (!take.problems.some((p) => /听辨|混读|同音字|音色漂移/.test(p))) return [];
    const { report } = source(take.jobId);
    return report.speech.flatMap((s) => {
      if (s.extra || report.autoMute.some(([a]) => a === s.start)) return [];
      if (s.caption && !s.mixed && !s.voiceMismatch && !possibleMisread(s)) return [];
      const segment = segments.find((v) => v.shot === "shot" + (i + 1) &&
        s.end * 24 > v.sourceFrame && s.start * 24 < v.sourceFrame + v.frames);
      if (!segment) return [];
      const time = segment.at + Math.max(0, (s.mismatchAt ?? s.start) - segment.sourceFrame / 24);
      return [{ shot: i + 1, seconds: +time.toFixed(2), heard: s.text, caption: s.caption, speaker: s.speaker, voiceScore: s.voiceScore, voiceMismatch: s.voiceMismatch }];
    });
  });
}

export async function previousFrame(take: Take) {
  const { report, file } = source(take.jobId);
  const [start, end] = take.keep.at(-1)!;
  const frame = report.frames.findLast((f) => f.at >= start && f.at < end && !f.text.length);
  if (!frame || end - frame.at > 2.5) return;
  const image = await extract(file, "ref" + hash([file, frame.at]).slice(0, 16) + "End", "image", frame.at);
  return image.name;
}

export async function capture(scene: Scene, take: Take, refs: Library, quality: Quality = "light") {
  const { report, file } = source(take.jobId);
  const id = (at: number, duration?: number) => "ref" + hash([file, at, duration]).slice(0, 16);
  const who = scene.people[0];
  if (scene.people.length === 1) {
    const { referenceFace } = await import("./vision.ts");
    const current = refs.get(who);
    if (!current?.picture || report.flags.includes(current.picture + " 参考图未检出人脸")) {
      const candidates = portraits(report);
      for (const frame of candidates.slice(0, 5)) {
        const image = await extract(file, id(frame.at) + "Portrait", "image", frame.at);
        const face = await referenceFace(image.name);
        if (!face) continue;
        const angles = quality === "high" ? { [face.angle]: image.name } : undefined;
        refs.set(who, { ...current, picture: image.name, angles });
        break;
      }
      if (candidates.length && refs.get(who)?.picture === current?.picture)
        take.problems.push(who + " 参考图人脸复检失败，后续继续提取");
    } else if (quality === "high" && !report.flags.some((s) => /角色相似度低|角色外观可能变化/.test(s))) {
      const key = current.picture;
      const angles = { ...current.angles };
      const candidates = report.frames.filter((f) => f.angle && !f.text.length && (f.characters[key] ?? 0) >= 0.38);
      candidates.sort((a, b) => b.characters[key]! - a.characters[key]!);
      for (const f of candidates) {
        if (!f.angle || angles[f.angle]) continue;
        const image = await extract(file, id(f.at) + "Angle" + f.angle, "image", f.at);
        const face = await referenceFace(image.name);
        if (face && face.angle === f.angle) angles[f.angle] = image.name;
      }
      refs.set(who, { ...current, angles });
    }
  }
  if (!scene.people.length && scene.objects.length === 1 && !refs.get(scene.objects[0])?.picture) {
    const frames = report.frames.filter((f) => !f.faceCount && !f.text.length);
    if (frames.length) {
      const at = frames[Math.floor(frames.length / 2)].at;
      const image = await extract(file, id(at) + "Object", "image", at);
      refs.set(scene.objects[0], { picture: image.name });
    }
  }
  const speakers = new Set(scene.lines.map((line) => line.who));
  for (const name of speakers) {
    const ref = refs.get(name);
    if (ref?.voice && (ref.samples?.length ?? 0) >= 2) continue;
    const best = report.speech.filter((s) => {
      if (!s.caption || s.mixed || s.suspected || s.dialogueScore < 0.9 || s.end - s.start < 1.2) return false;
      if (ref?.voice && (s.voiceMismatch || (s.voiceScore ?? 0) < 0.52)) return false;
      return s.speaker === name || (!s.speaker && speakers.size === 1);
    }).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
    if (!best) {
      if (!ref?.voice) take.problems.push(name + " 无可靠单人音色，后续继续提取");
      continue;
    }
    const prev = report.speech.filter((s) => s.end <= best.start).at(-1);
    const next = report.speech.find((s) => s.start >= best.end);
    const at = Math.max(prev?.end ?? 0, best.start - 0.16);
    const duration = Math.min(next?.start ?? Infinity, best.end + 0.18, at + 8) - at;
    const voice = await extract(file, id(at, duration) + "Voice", "audio", at, duration);
    refs.set(name, ref?.voice
      ? { ...ref, samples: [...ref.samples ?? [], voice.name] }
      : { ...ref, voice: voice.name });
  }
}

export async function assemble(name: string, script: Script, story: Story, takes: Take[]) {
  const input = await draftEpisode({
    name, sources: takes.map(({ jobId }) => ({ jobId })), skipExtras: "mute", cropText: true,
  });
  const timeline = input.submission.timeline.flatMap((clip, index) => {
    const take = takes[index];
    if (clip.crop) take.edits.push("裁掉原片内嵌文字");
    if (clip.mute?.length) take.edits.push("静音独立多读段 " + clip.mute.length + " 处");
    take.edits = [...new Set(take.edits)];
    return take.keep.map(([start, end]) => ({ ...clip, start, end, subtitleTime: "source" }));
  });
  const after = takes.length > 1 ? takes[0].keep.length : 0;
  const plan = episode.parse({
    name, shots: input.submission.shots, timeline, targetLufs: -16,
    title: { after, duration: 2, text: script.title, chapter: "第" + story.number + "集  " + story.title },
  });
  return plan;
}

export function outputPaths(dir: string) {
  return { subtitles: join(dir, "captions.ass"), report: join(dir, "export.json") };
}
