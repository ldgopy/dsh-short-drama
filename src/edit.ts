import { join } from "node:path";
import { scanSource } from "./inspect.ts";
import { draftEpisode } from "./draft.ts";
import { getJob } from "./jobStore.ts";
import { hash } from "./content.ts";
import { asset, extract } from "./media.ts";
import type { Sound,Soundtrack } from "./soundtrack.ts";
import { emotionalReplay,inspectPerformance,type Performance } from "./performance.ts";
import { captionPolicy, closeReading, compare, normalize, readReviews, sameReading, type Report } from "./dialogue.ts";
import { sceneReplay, soundCheck } from "./quality.ts";
import { episode, type Span } from "./spec.ts";
import type { Scene, Script, Story } from "./contract.ts";
import { narrator, portraitScene, silentScene, wardrobe, type Library, type Reference } from "./story.ts";

export type Take = {
  qualitySeconds?:number;
  performance?:Performance;
  groupFrame?: string;
  jobId: number;
  voiceChecks?: { speaker: string; at: number; score?: number; mismatch: boolean }[];
  cost: number;
  retake?: boolean;
  problems: string[];
  edits: string[];
  keep: Span[];
  mute?: Span[];
  volume?: number;
  soundRisk?: number;
  attempts?: { jobId: number; problems: string[]; selected: boolean }[];
};

// 先选通过质检的候选。全部未通过时优先保住能听清的原声，不让多个重复画面告警压过整镜无声。
export function selectTake(attempts: Take[]) {
  const failed = (t: Take) => Number(t.retake ?? t.cost > 0);
  const best = [...attempts].sort((a, b) => failed(a) - failed(b) ||
    (a.soundRisk ?? 0) - (b.soundRisk ?? 0) || a.cost - b.cost)[0];
  if (attempts.length > 1) best.attempts = attempts.map((a) =>
    ({ jobId: a.jobId, problems: [...a.problems], selected: a === best }));
  return best;
}

export function source(jobId: number) {
  const { tasks, dir, plan } = getJob(jobId);
  const report = readReviews(dir)?.[0];
  if (!report || tasks.length !== 1) throw Error("缺少单镜质检结果 " + jobId);
  return { report, file: tasks[0].file, shot: plan.shots[0] };
}

function portraits(report: Pick<Report, "frames">) {
  return report.frames.filter((f) => f.faceCount === 1 && (!f.text.length || f.headCrop) && f.portraitScore !== 0)
    .sort((a, b) => (b.portraitScore ?? 0) - (a.portraitScore ?? 0) ||
      Number(b.angle === "front") - Number(a.angle === "front") ||
      Math.abs(a.at - report.frames.at(-1)!.at / 2) - Math.abs(b.at - report.frames.at(-1)!.at / 2));
}

function possibleMisread(s: Report["speech"][number]) {
  return s.caption && (s.dialogueScore < 0.93 || s.mismatchAt != null ||
    normalize(s.caption).replace(/[她它]/g, "他") !== normalize(s.text).replace(/[她它]/g, "他"));
}

export async function evaluate(jobId: number, scene: Scene, refs: Library, needsPortrait = true,
  quality: Script["quality"] = "light",track?:Sound): Promise<Take> {
  const started=Date.now();
  const { report, file, shot } = source(jobId);
  // 复用缓存原片时也用当前规则对齐，和粗剪采用相同的逐段判断。
  const dialogue = compare(shot, report.speech);
  const checked = { ...report,...dialogue,flags:report.flags };
  const [info,performance] = await Promise.all([scanSource(file),inspectPerformance(file,scene,checked,track)]);
  const take=assess(jobId,scene,refs,checked,info,needsPortrait,quality,track,performance);
  if (scene.people.length===2 && !track?.composition && !/换人|外观可能变化|角色相似度低/.test(take.problems.join(""))) {
    const frame=report.frames.findLast(f=>f.faceCount===2 && !f.text.length &&
      take.keep.some(([a,b])=>f.at>=a && f.at<b));
    if(frame) take.groupFrame=(await extract(file,"ref"+hash([file,frame.at]).slice(0,16)+"Group","image",frame.at)).name;
  }
  take.qualitySeconds=(Date.now()-started)/1000;
  return take;
}

export function assess(jobId: number, scene: Scene, refs: Library, report: Report,
  info: Awaited<ReturnType<typeof scanSource>>, needsPortrait = true, quality: Script["quality"] = "light",
  track?:Sound,performance?:Performance): Take {
  const { motion, duration, audio } = info;
  const problems: string[] = [], edits: string[] = [];
  let cost = 0;
  let retake = false;
  function issue(text: string, weight: number, required = weight > 0) {
    problems.push(text);
    cost += weight;
    retake ||= required;
  }
  const separate=track?.mode==="narration" && !!track.speech;
  const sound = separate ? {issues:[] as string[],level:0,mute:[] as Span[],start:0,end:duration} :
    soundCheck(scene, report, info,track?.mode==="drive");
  for (const problem of sound.issues) issue(problem, 75);
  if (sound.start > 0) edits.push("剪去开头多读和对应画面 " + sound.start.toFixed(2) + " 秒");
  if (sound.end < duration) edits.push("剪去结尾多读和对应画面 " + (duration - sound.end).toFixed(2) + " 秒");
  let soundRisk = sound.level;
  const preserved=emotionalReplay(scene,report,performance?.timing);
  const listenOnly = preserved || quality === "light" && audio && report.unmatched.length > 0 &&
    !report.speech.some((s) => s.mixed || s.suspected) &&
    closeReading(scene.lines.map((l) => l.text).join(""), report.speech.map((s) => s.text).join(""));
  if (report.unmatched.length) issue("未对齐台词 " + report.unmatched.join("、"), 40 + report.unmatched.join("").length, !listenOnly);
  if (report.unmatched.length && !listenOnly) soundRisk = Math.max(soundRisk, 1);
  const unclear = report.speech.filter((s) => !separate && !silentScene(scene) && !s.caption && !s.extra && !report.autoMute.some(([a]) => a === s.start));
  if (preserved && report.unmatched.length) issue("录音与原声大部分吻合，疑似识别偏差，待复听",0);
  for(const entry of performance?.issues??[]) issue(entry.reason,entry.weight,entry.retry);
  if (unclear.length) issue("有待听辨的语音", unclear.some((s) => normalize(s.text).length > 1) && !listenOnly ? 18 : 0);
  const misread = report.speech.filter(possibleMisread);
  if (misread.length) {
    const spoken = (s: string) => normalize(s).replace(/〇/g, "零").replace(/[她它]/g, "他");
    const risky = misread.filter((s) => !sameReading(spoken(s.text), spoken(s.caption!)));
    if (risky.length) {
      issue("疑似错读 " + risky.map((s) => s.caption).join("、"), 12 * risky.length, !listenOnly);
      if (!listenOnly) soundRisk = Math.max(soundRisk, 1);
    }
    else issue("同音字待复听", 2, false);
  }
  if (portraitScene(scene) && !refs.get(scene.people[0])?.picture && !portraits(report).length)
    issue("未提取到干净的单人正面参考", 15, needsPortrait || !report.frames.some((f) => f.faceCount === 1));
  const visible = report.frames.filter((f) => f.at >= sound.start && f.at < sound.end);
  if (scene.portrait && visible.length >= 4 && visible.filter((f) => f.faceCount === 1).length < visible.length / 2)
    issue("单人正面镜头多数抽帧未见清晰单人脸", 30);
  for (const flag of report.flags) {
    if (/相似度低|外观可能变化|未检出人脸/.test(flag)) {
      const obscured = /背影|背对|剪影|不露脸|遮脸/.test(scene.visual) && /人脸|角色/.test(flag);
      const closeup = /近景|特写/.test(scene.visual) && scene.people.length && flag.includes("Object 道具或场景");
      issue(flag, flag.includes("参考图未检出") || obscured || closeup ? 0 : 25);
    }
  }
  const replay = sceneReplay(scene, report, info, sound.start, sound.end);
  if (replay != null) issue("人物镜头疑似突切到场景参考图 " + replay + "秒", 45);
  const { embedded, crop, conflict, conflictFrames } = captionPolicy(report.frames, report.speech, info);
  if (embedded.size) edits.push("保留匹配的原字幕，跳过重复压字");
  if (!crop && report.frames.filter(f=>f.text.some(t=>/乱码|外文/.test(t.reason)&&t.confidence>=.65)).length>=2)
    issue("画面持续出现疑似乱码字幕",36);
  else if (conflict && !crop)
    issue("疑似字幕冲突，保留构图待复核", 14 + Math.round(6 * conflictFrames / report.frames.length));
  const drift = report.speech.filter((s) => s.voiceMismatch);
  for (const s of drift) {
    const reliable = s.end - s.start >= 1.6 || drift.filter((v) => v.speaker === s.speaker).length > 1;
    issue(s.speaker + " 疑似音色漂移 " + s.start + "秒，相似度 " + s.voiceScore, reliable ? 18 : 0);
  }
  if (motion.counts.gap) {
    edits.push("按24帧重整异常时间戳");
    if (motion.events.some((e) => e.kind === "gap" && (e.duration ?? 0) > 0.16)) issue("原片存在长时间丢帧", 25);
  }
  const clean = (a: number, b: number) => !report.speech.some((s) => s.end + 0.12 > a && s.start - 0.12 < b) &&
    !(separate && track?.cues?.some(s=>s.end+0.12>a && s.start-0.12<b));
  let start = sound.start, end = sound.end;
  for (const e of motion.events) {
    if (e.kind !== "still" || !e.duration || e.duration < 0.8) continue;
    const last = e.at + e.duration;
    if (last <= start || e.at >= end) continue;
    if (e.at < start + 0.15 && last < end - 1 && last > start + 0.16 && clean(start, last)) {
      start = last - 0.16;
      edits.push("修剪片头冻结");
    } else if (end - last < 0.15 && e.at > start + 1 && e.at < end - 0.16 && clean(e.at, end)) {
      end = e.at + 0.16;
      edits.push("修剪片尾冻结");
    } else if (e.duration > 1.5) issue("持续静帧 " + e.at + "秒", 10);
  }
  const cuts = motion.events.filter((e) => e.kind === "cut" && e.at > start && e.at < end);
  const burst = cuts.find((e, i) => i >= 3 && e.at - cuts[i - 3].at <= 0.5);
  if (burst) issue("画面连续突变 " + burst.at + "秒，无法按单个闪帧修复", 55);
  const keep: Span[] = [];
  // 只处理两个紧邻突变之间的无对白闪帧，正常转场和反打不删。
  for (let i = 1; !burst && i < cuts.length; i++) {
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
  const voiceChecks = report.speech.flatMap((s) => s.speaker && (refs.get(s.speaker)?.voice || track?.samples?.some(v=>v.who===s.speaker))
    ? [{ speaker: s.speaker, at: s.start, score: s.voiceScore, mismatch: s.voiceMismatch }] : []);
  let volume = 1;
  if(separate) {
    volume=audio && !report.speech.length ? .15 : 0;
    edits.push(volume?"独立旁白，降低现场声":"独立旁白，移除原片声音防止混读");
    if(track?.cues?.some(c=>c.end>end+.04 || c.start<keep[0][0]-.04))issue("画面长度不足，旁白可能被截断",60);
  } else if (silentScene(scene)) {
    volume = 0;
    edits.push("按分镜要求保留无声画面");
  } else if (narrator(scene) && sound.level < 3 && info.loudnessLufs != null && info.truePeakDbfs != null) {
    // 单人旁白先逐镜拉齐，再做整集响度校准。提升受原始真峰值和最大增益约束。
    const gain = Math.max(-9, Math.min(-16 - info.loudnessLufs, soundRisk ? 0 : 12, Math.max(0, -1 - info.truePeakDbfs)));
    if (Math.abs(gain) >= 1) {
      volume = +(10 ** (gain / 20)).toFixed(4);
      edits.push("统一旁白响度 " + gain.toFixed(1) + " dB");
    }
  }
  return { jobId, problems, edits, cost, keep, voiceChecks, retake, mute: sound.mute, soundRisk, volume, performance };
}

type Segment = { shot: string; at: number; sourceFrame: number; frames: number };

export function speechNotes(takes: Take[], segments: Segment[]) {
  return takes.flatMap((take, i) => {
    if (!take.problems.some((p) => /听辨|混读|同音字|错读|音色漂移|剧本外人声/.test(p))) return [];
    let report: Report;
    try { report = source(take.jobId).report; }
    catch { return []; } // 旧质检文件缺失时，保留其余镜头的复听索引。
    return report.speech.flatMap((s) => {
      if (take.mute ? take.mute.some(([a]) => a === s.start) :
          s.extra || report.autoMute.some(([a]) => a === s.start)) return [];
      if (s.caption && !s.mixed && !s.voiceMismatch && !possibleMisread(s)) return [];
      const segment = segments.find((v) => v.shot === "shot" + (i + 1) &&
        s.end * 24 > v.sourceFrame && s.start * 24 < v.sourceFrame + v.frames);
      if (!segment) return [];
      const time = segment.at + Math.max(0, (s.mismatchAt ?? s.start) - segment.sourceFrame / 24);
      return [{ shot: i + 1, seconds: +time.toFixed(2), heard: s.text, caption: s.caption, speaker: s.speaker, voiceScore: s.voiceScore, voiceMismatch: s.voiceMismatch }];
    });
  });
}

export async function previousFrame(take: Take,previous?:Scene,current?:Scene) {
  if(take.groupFrame && current?.people.length===2 && !current.composition &&
    current.people.every((name,i)=>name===previous?.people[i]))return take.groupFrame;
  const { report, file } = source(take.jobId);
  const [start, end] = take.keep.at(-1)!;
  const frame = report.frames.findLast((f) => f.at >= start && f.at < end && !f.text.length);
  if (!frame || end - frame.at > 2.5) return;
  const image = await extract(file, "ref" + hash([file, frame.at]).slice(0, 16) + "End", "image", frame.at);
  return image.name;
}

export async function selectPortraits(file: string, report: Pick<Report, "frames">, current: Reference = {},
  outfit?: { name: string; look: string }) {
  const { referenceFace, cosine } = await import("./vision.ts");
  const angles = { ...current.angles };
  const outfits = [...current.outfits ?? []];
  let picture = current.picture;
  let primary = picture && await referenceFace(picture);
  // 主图一旦锁定即不可由后续镜头覆盖，所有角度均与原始主图比对。
  if (picture && !primary) return current;
  let needClothes = outfit && !outfits.some((o) => o.name === outfit.name && o.look === outfit.look);
  let checked = 0;
  for (const frame of portraits(report)) {
    if (picture && (!needClothes || frame.text.length) && frame.angle && angles[frame.angle]) continue;
    if (current.picture && (frame.characters[current.picture] ?? 0) < 0.38) continue;
    if (++checked > 8) break;
    const crop = frame.text.length || outfit ? frame.headCrop : undefined;
    const image = await extract(file, "ref" + hash([file, frame.at, crop]).slice(0, 16) + "Portrait", "image", frame.at, undefined, crop);
    const face = await referenceFace(image.name);
    if (!face || (primary && cosine(primary.vector, face.vector) < 0.38)) continue;
    if (!picture) {
      picture = image.name;
      primary = face;
    }
    angles[face.angle] ??= image.name;
    if (outfit && needClothes && !frame.text.length) {
      const full = crop ? await extract(file, "ref" + hash([file, frame.at]).slice(0, 16) + "Outfit", "image", frame.at) : image;
      outfits.push({ name: outfit.name, look: outfit.look, image: full.name });
      needClothes = false;
    }
    if (angles.left && angles.right && angles.front && !needClothes) break;
  }
  return picture ? { ...current, picture, locked: true, angles, outfits: outfits.length ? outfits : undefined } : current;
}

export async function capture(scene: Scene, take: Take, refs: Library, script: Script) {
  const { report, file, shot } = source(take.jobId);
  const id = (at: number, duration?: number) => "ref" + hash([file, at, duration]).slice(0, 16);
  const who = scene.people[0];
  if (portraitScene(scene)) {
    const current = refs.get(who);
    if (!current?.picture || !report.flags.some((s) => /角色相似度低|角色外观可能变化|服装区域相似度低/.test(s))) {
      const frames = report.frames.filter((f) => take.keep.some(([a, b]) => f.at >= a && f.at < b));
      const result = await selectPortraits(file, { frames }, current, wardrobe(script, scene, who));
      if (result.picture) refs.set(who, result);
      else if (portraits(report).length) take.problems.push(who + " 参考图复检失败，后续继续提取");
    }
  }
  if (!scene.people.length && scene.objects.length === 1 && !refs.get(scene.objects[0])?.picture) {
    const frames = report.frames.filter((f) => !f.faceCount && !f.text.length &&
      take.keep.some(([a, b]) => f.at >= a && f.at < b));
    if (frames.length) {
      const at = frames[Math.floor(frames.length / 2)].at;
      const image = await extract(file, id(at) + "Object", "image", at);
      refs.set(scene.objects[0], { picture: image.name });
    }
  }
  if (take.soundRisk || !shot.dialogue?.length) return;
  const speakers = new Set(scene.lines.map((line) => line.who));
  for (const name of speakers) {
    const ref = refs.get(name);
    if (ref?.voice && (ref.samples?.length ?? 0) >= 2) continue;
    const best = report.speech.filter((s) => {
      if (!s.caption || s.mixed || s.suspected || s.dialogueScore < 0.9 || s.end - s.start < 1.2 ||
          !take.keep.some(([a, b]) => s.start >= a && s.end <= b + 0.04)) return false;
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

export function localMix(track:Sound|undefined,start:number,end:number) {
  const effects = (track?.effects??[]).flatMap(e=>{
    const a=Math.max(start,e.at), b=Math.min(end,e.at+asset(e.audio,"audio").duration);
    return b-a>=1/24 ? [{kind:"foley" as const, audio:e.audio, volume:e.volume, at:a-start, duration:b-a, sourceStart:a-e.at}] : [];
  });
  if (!track?.speech || track.mode!=="narration") return {effects};
  const speechWindows=(track.cues??[]).flatMap(c=>{
    const a=Math.max(start,c.start), b=Math.min(end,c.end);
    if(b<=a)return [];
    return [{start:a-start,end:b-start,text:a===c.start && b===c.end && c.text.length<=500?c.text:undefined}];
  });
  const subtitles=(track.cues??[]).flatMap(c=>{
    const text=c.text.match(/.{1,14}/gu)??[];
    return text.flatMap((t,i)=>{
      const step=(c.end-c.start)/text.length;
      const a=Math.max(start,c.start+i*step), b=Math.min(end,c.start+(i+1)*step);
      return b-a>=0.04 ? [{text:t,start:a-start,end:b-start}] : [];
    });
  });
  return { effects:[...effects,{kind:"narration" as const,audio:track.speech,sourceStart:start,at:0,duration:end-start,volume:1}],
    subtitleTime:"clip" as const,subtitles,mute:[],speechWindows };
}

export async function assemble(name: string, script: Script, story: Story, takes: Take[], mix?:Soundtrack) {
  const approvedMute = new Map<number, Span[]>();
  for (const take of takes) if (take.mute) approvedMute.set(take.jobId, take.mute);
  const input = await draftEpisode({
    name, sources: takes.map(({ jobId }) => ({ jobId })), skipExtras: "mute", cropText: true,
  }, approvedMute);
  const timeline = input.submission.timeline.flatMap((clip, index) => {
    const take = takes[index];
    const restored = input.notes.find((n) => n.id === clip.shot)?.restored;
    if (restored) take.edits.push("按剧本补齐同音字幕 " + restored + " 处");
    if (clip.crop) take.edits.push("裁掉原片内嵌文字");
    if (clip.subtitles.some((s) => "centerY" in s && s.centerY)) take.edits.push("移动字幕避开原片文字");
    const muted = clip.mute?.filter(([x, y]) => take.keep.some(([a, b]) => a < y && b > x));
    if (muted?.length) take.edits.push("静音独立多读段 " + muted.length + " 处");
    take.edits = [...new Set(take.edits)];
    const actual=mix?.shots[index]?.mode==="drive"?source(take.jobId).report.speech:undefined;
    return take.keep.map(([start, end]) => ({ ...clip, start, end, volume: take.volume, subtitleTime: "source",
      speechWindows:actual?.filter(s=>s.caption && s.start<end && s.end>start).map(s=>({start:Math.max(0,s.start-start),end:Math.min(s.end,end)-start})),
      ...localMix(mix?.shots[index],Math.round(start*24)/24,Math.round(end*24)/24) }));
  });
  const after = takes.length > 1 && !mix?.shots.some(s=>s?.mode==="narration") && !story.shots[1]?.followPrevious ? takes[0].keep.length : 0;
  const plan = episode.parse({
    name, shots: input.submission.shots, timeline, targetLufs: -16, music:mix?.music, ambience:mix?.ambience,
    title: { after, duration: 2, text: script.title, chapter: "第" + story.number + "集  " + story.title },
  });
  return plan;
}

export function outputPaths(dir: string) {
  return { subtitles: join(dir, "captions.ass"), report: join(dir, "export.json") };
}
