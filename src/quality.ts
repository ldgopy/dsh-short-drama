import type { Scene } from "./contract.ts";
import { normalize, type DialogueReport, type Report } from "./dialogue.ts";
import type { verify } from "./inspect.ts";
import type { Span } from "./spec.ts";
import { silentScene } from "./story.ts";

type Scan = Awaited<ReturnType<typeof verify>>;

// 首尾多读优先连同画面一起剪。静音只用于很短、与所有待保留原声分离的片段。
// 模糊段、重叠段、长时间挖空的音轨必须交给选片处理。
export function speechEdits(report: DialogueReport, duration: number, follow = false) {
  const { speech } = report;
  const extra = speech.filter((s) => !s.caption && !s.mixed &&
    ((s.extra && !report.unmatched.length) || report.autoMute.some(([a, b]) => a === s.start && b === s.end)));
  const protectedSpeech = speech.filter((s) => !extra.includes(s));
  const anchored = protectedSpeech.some((s) => s.caption);
  let start = 0, end = duration;
  const mute: Span[] = [];
  const unsafe: number[] = [];
  const first = protectedSpeech[0]?.start ?? 0;
  const last = protectedSpeech.at(-1)?.end ?? duration;
  const minLength = Math.max(1, duration * 0.6);
  const head = extra.filter((s) => s.end + 0.22 <= first);
  const tail = extra.filter((s) => s.start - 0.22 >= last);
  if (anchored && !follow && head.length && head[0].start <= 0.65) {
    const cut = Math.ceil((head.at(-1)!.end + 0.08) * 24) / 24;
    if (end - cut >= minLength) start = cut;
  }
  if (anchored && tail.length && tail.at(-1)!.end >= duration - 0.65) {
    const cut = Math.floor((tail[0].start - 0.08) * 24) / 24;
    if (cut - start >= minLength) end = cut;
  }
  let muted = 0;
  for (const s of extra) {
    const a = Math.max(start, s.start), b = Math.min(end, s.end);
    if (a >= b) continue;
    if (protectedSpeech.some((p) => p.start < b + 0.12 && p.end > a - 0.12) ||
        muted + b - a > Math.min(0.65, (end - start) * 0.1)) {
      unsafe.push(a);
      continue;
    }
    muted += b - a;
    mute.push([a, b]);
  }
  return { start, end, mute, unsafe };
}

export function soundCheck(scene: Scene, report: DialogueReport, info: Scan, recorded=false) {
  if (silentScene(scene)) return { start: 0, end: info.duration, mute: [] as Span[], issues: [] as string[], level: 0 };
  const { speech } = report;
  const fix = speechEdits(report, info.duration, scene.followPrevious);
  if (fix.end < info.duration) {
    const edge = info.motion.events.find((e) => e.kind === "cut" && e.at <= fix.end && e.at >= fix.end - 0.25 &&
      !speech.some((s) => s.start < fix.end && s.end > e.at - 0.12));
    if (edge) fix.end = edge.at;
  }
  const issues: string[] = [];
  const hasLines = scene.lines.length > 0;
  const audibleEnd = Math.min(fix.end, info.audioDuration ?? info.duration);
  let level = 0;
  function issue(problem: string, severity = 2) {
    issues.push(problem);
    level = Math.max(level, severity);
  }
  if (!info.audio || info.truePeakDbfs === null || (info.loudnessLufs ?? -70) < (hasLines ? -43 : -56))
    issue(hasLines ? "台词镜头无声或音量过低" : "缺少可听环境声", 3);
  else if (fix.end - audibleEnd > 0.65) issue("音轨提前结束，尾段缺声");
  for (const [a, b] of info.silence) {
    const from = Math.max(a, fix.start), until = Math.min(b, fix.end);
    const covered = speech.some((s) => s.caption && Math.min(until, s.end) - Math.max(from, s.start) >= 0.65);
    if ((!recorded && until - from >= 1.5) || covered) issue("原声连续静音 " + from.toFixed(2) + "–" + until.toFixed(2) + " 秒");
  }
  if (hasLines && !speech.some((s) => !s.extra && normalize(s.text)))
    issue("未识别到应有台词", 3);
  if (speech.some((s, i) => s.mixed || (i > 0 && speech[i - 1].end > s.start + 0.1)))
    issue("疑似人声重叠或台词与其他内容混读");
  if (fix.unsafe.length)
    issue("剧本外人声无法安全剪除，整段静音会破坏原声（" + fix.unsafe[0].toFixed(2) + " 秒）");
  return { ...fix, issues, level };
}

// 多帧高度接近同一张无人场景参考，又在人物镜头头尾发生突切，可能是参考图被复现。
// 单凭一次相似度高无法区分正常接戏和复现。
export function sceneReplay(scene: Scene, report: Report, info: Scan, start: number, end: number) {
  if (!scene.people.length || !scene.objects.length) return;
  const frames = report.frames.filter((f) => f.at >= start && f.at < end);
  for (const id of Object.keys(frames[0]?.objects ?? {})) {
    if (!id.endsWith("Object")) continue;
    const repeated = frames.filter((f) => !f.faceCount && f.objects[id] >= 0.93);
    if (repeated.length < 2) continue;
    const opening = repeated[0] === frames[0] && repeated[1] === frames[1] && !scene.followPrevious;
    const closing = repeated.at(-1) === frames.at(-1) && repeated.at(-2) === frames.at(-2);
    const cut = info.motion.events.find((e) => e.kind === "cut" && e.at > start && e.at < end &&
      ((opening && Math.abs(e.at - repeated[1].at) < 0.8) || (closing && Math.abs(e.at - repeated[0].at) < 0.8)));
    if (cut) return cut.at;
  }
}
