import { join } from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { pinyin } from "pinyin-pro";
import { hash } from "./content.ts";
import { data } from "./storage.ts";
import { modelWorker, type Media } from "./media.ts";
import type { analyzeFrames } from "./vision.ts";
import { audioWindows, type layout } from "./timeline.ts";
import type { Episode, Shot, Span } from "./spec.ts";

// 整镜识别和成片复听共用一个常驻进程，复用已加载的 SenseVoice。每次 spawn 都要重读 237 MB 模型。
// 语音与画面仍在不同进程，避免 Windows 混用两套 ONNX DLL。
let speech: ReturnType<typeof modelWorker> | undefined;
export function closeSpeech() {
  speech?.close();
  speech = undefined;
}
export async function speechRequest<T>(input: unknown) {
  speech ??= modelWorker(process.execPath, [join(import.meta.dirname, "speech.js")], 1800000);
  try {
    return await speech.request<T>(input);
  } catch (error) {
    closeSpeech();
    throw error;
  }
}
async function hear(file: string, ranges: number[][]) {
  return speechRequest<string[]>({ cuts: { file, ranges } });
}

export type WordTime = { text: string; start: number; end?: number };
export type Segment = {
  start: number;
  end: number;
  text: string;
  words?: WordTime[];
  similarities?: Record<string, number>;
};
export type Vision = Awaited<ReturnType<typeof analyzeFrames>>;
export function framePath(file: string, shot: Shot, version = 5) {
  return join(
    data,
    "reviews",
    "frames" + hash([file, shot.people, shot.props, shot.dialogue, shot.prompt, shot.quality, shot.faceRefs, shot.anchor,
      ...(shot.portrait || shot.costumes ? [shot.portrait, shot.costumes] : []), version]) + ".json",
  );
}
function cached<T>(path: string, file: string): T | undefined {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat && stat.mtimeMs >= statSync(file).mtimeMs) return JSON.parse(readFileSync(path, "utf8"));
}
export function cachedVision(file: string, shot: Shot, reviewing = false) {
  return cached<Vision>(framePath(file, shot), file) ?? (reviewing ? undefined :
    cached<Vision>(framePath(file,shot,4),file) ?? cached<Vision>(framePath(file, shot, 3), file));
}
export function transcriptPath(file: string, shot: Shot) {
  return join(data, "reviews", "asr" + hash([file, shot.quality, shot.speakers, shot.dialogue, "wordsCampPlus2"]) + ".json");
}
export function cachedSpeech(file: string, shot: Shot, reviewing = false): Segment[] | undefined {
  const result = cached<Segment[]>(transcriptPath(file, shot), file);
  if (result) return result;
  const prior = join(data, "reviews", "asr" + hash([file, shot.quality, shot.speakers, "wordsCampPlus1"]) + ".json");
  const saved = cached<Segment[]>(prior, file);
  if (reviewing && saved?.[0]?.words && leadIn(shot, saved[0].words)) return;
  return saved;
}

export function normalize(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

// 只考虑首段内接回剧本开头的长句。重读、短对白及与剧本共享词组的前缀交给人工复听。
export function leadIn(shot: Shot, words: WordTime[]) {
  const expected = normalize(shot.dialogue?.[0] ?? "");
  if (expected.length < 6 || !shot.speakers.length) return;
  const text = words.map((w) => w.text).join("");
  const at = text.indexOf(expected.slice(0, 6));
  if (at < 4 || words.length !== text.length || words[at].start - words[at - 1].start < 0.38 ||
      !expected.startsWith(text.slice(at))) return;
  const script = normalize(shot.dialogue!.join(""));
  for (let i = 0; i <= at - 3; i++) if (script.includes(text.slice(i, i + 3))) return;
  return at;
}

// 只放行少量同音替字，数词、否定词和读音不同的专名仍应复核或补拍。
export function sameReading(heard: string, expected: string) {
  if (heard === expected) return true;
  if (heard.length < 4 || heard.length !== expected.length) return false;
  let changes = 0;
  for (let i = 0; i < heard.length; i++) {
    if (heard[i] === expected[i]) continue;
    const pair = heard[i] + expected[i];
    if (++changes > 2 || changes * 4 > heard.length || !/^\p{Script=Han}{2}$/u.test(pair) ||
        /[零〇一二三四五六七八九十百千万亿两不没未别无莫非否勿]/.test(pair)) return false;
  }
  const a = pinyin(heard, { type: "array" });
  const b = pinyin(expected, { type: "array" });
  return a.length === heard.length && b.length === a.length && a.every((v, i) =>
    v === b[i] || (/^[的得地]{2}$/.test(heard[i] + expected[i]) && /^d[eé]$/.test(v) && /^d[eé]$/.test(b[i])));
}

// 逐字编辑距离。片段匹配保留原文起止位置，重复台词只向后查找。
function align<T extends string | string[]>(words: T, source: T, partial = true) {
  const n = words.length,
    m = source.length;
  if (!n || !m) return { score: !partial && !n && !m ? 1 : 0, start: 0, end: 0 };
  const index = typeof source === "string" && typeof words === "string" ? source.indexOf(words) : -1;
  if (partial && index !== -1) return { score: 1, start: index, end: index + n };
  const row = new Int32Array(m + 1);
  const from = new Int32Array(m + 1);
  for (let j = 0; j <= m; j++)
    if (partial) from[j] = j;
    else row[j] = j;
  for (let i = 0; i < n; i++) {
    let diagonal = row[0],
      origin = from[0];
    row[0] = i + 1;
    for (let j = 1; j <= m; j++) {
      const replace = diagonal + Number(words[i] !== source[j - 1]);
      diagonal = row[j];
      const previous = from[j];
      const cost = Math.min(replace, diagonal + 1, row[j - 1] + 1);
      from[j] = cost === replace ? origin : cost === diagonal + 1 ? previous : from[j - 1];
      row[j] = cost;
      origin = previous;
    }
  }
  let end = m;
  if (partial) {
    end = 0;
    for (let j = 1; j <= m; j++) {
      if (row[j] < row[end] || (row[j] === row[end] && Math.abs(j - from[j] - n) < Math.abs(end - from[end] - n)))
        end = j;
    }
  }
  return { score: +(1 - row[end] / (partial ? n : Math.max(n, m))).toFixed(3), start: from[end], end };
}

const phones = (s: string) => pinyin(s, { type: "array", toneType: "none" });

// 轻量识别常把古文拆成多段、写成同音字。整句近音只用于决定是否补拍，不提升声纹可信度。
export function closeReading(expected: string, heard: string) {
  const text = normalize(expected), transcript = normalize(heard);
  if (text.length < 8 || !/^[\u3400-\u9fff]+$/u.test(text + transcript)) return false;
  const protectedWords = /[零〇一二三四五六七八九十百千万亿两不没未别无莫非否勿]/g;
  if (text.match(protectedWords)?.join("") !== transcript.match(protectedWords)?.join("")) return false;
  if (text.length !== transcript.length) return false;
  // 不能用匹配到的子串掩盖开头或结尾混进的字，也不放过中间漏字。
  const a = phones(text), b = phones(transcript);
  const tolerance = Math.min(2, Math.floor(text.length / 14));
  return a.length === b.length && a.filter((v, i) => v !== b[i]).length <= tolerance;
}

export function compare(shot: Shot, segments: Segment[]) {
  const expected = shot.dialogue ?? [...shot.prompt.matchAll(/[“"]([^”"]+)[”"]/g)].map((m) => m[1]);
  const provided = !!shot.dialogue || expected.length > 0;
  const clauses = expected.join("，").normalize("NFKC").split(/[^\p{L}\p{N}]+/gu).filter(Boolean);
  const raw = clauses.join("");
  let length = 0;
  const stops = clauses.map((clause) => length += clause.length);
  const script = raw.toLowerCase();
  // 普通话第三人称代词同音。仅对齐时合并，字幕取剧本原字，质检分数保留逐字差异。
  const spoken = script.replace(/[她它]/g, "他");
  const short = expected.map(normalize).filter((line) => line.length && line.length <= 2);
  const unmatched: string[] = [];
  const directions = normalize(shot.prompt.replace(/<d>[\s\S]*?<\/d>|[“"][^”"]+[”"]/g, ""));
  const transcript = normalize(segments.map((s) => s.text).join(""));
  const autoMute: Span[] = [];
  let cursor = 0,
    covered = 0;
  const matches = segments.map(({ start, end, text, words: times, similarities }) => {
    const words = normalize(text);
    const sound = words.replace(/[她它]/g, "他");
    const remaining = spoken.slice(cursor);
    const hit = align(sound, remaining);
    const homophone = hit.score < 0.8 && sameReading(sound, remaining.slice(0, sound.length));
    if (homophone) {
      hit.start = 0;
      hit.end = sound.length;
    }
    const dialogueScore = cursor && hit.score < 1 ? Math.max(hit.score, align(sound, spoken).score) : hit.score;
    const promptScore = align(words, directions).score;
    const matched = homophone || (hit.score >= 0.8 && (words.length > 2 || (hit.score === 1 && hit.start === 0)));
    const caption = matched ? raw.slice(cursor + hit.start, cursor + hit.end) : undefined;
    const position = cursor + hit.start;
    const breaks = caption ? stops.filter((p) => p > position && p < position + caption.length)
      .map((p) => p - position) : [];
    if (matched) {
      if (hit.start) unmatched.push(raw.slice(cursor, cursor + hit.start));
      cursor += hit.end;
      covered += hit.end - hit.start;
    }
    const containsDirection = Array.from(words).some(
      (_, i) => i >= 4 && directions.includes(words.slice(i - 4, i + 1)),
    );
    const suspected = words.length >= 3 && (promptScore >= 0.72 || containsDirection) && dialogueScore < 0.6;
    const shared =
      Array.from(sound).some((_, i) => i >= 2 && spoken.includes(sound.slice(i - 2, i + 1))) ||
      short.some((line) => words.startsWith(line) || words.endsWith(line));
    // 仅自动静音整段高度命中舞台指示的语句。含混的错读只标记。
    if (provided && suspected && words.length >= 4 && promptScore >= 0.87 && dialogueScore <= 0.32 && !shared)
      autoMute.push([start, end]);
    // 用剧本中的位置判断说话人。跨角色的连读不能当作任一人的声纹。
    let offset = 0;
    const names = new Set<string>();
    for (const [i, line] of expected.entries()) {
      const finish = offset + normalize(line).length;
      if (caption && shot.speakers[i] && position < finish && position + caption.length > offset)
        names.add(shot.speakers[i].who);
      offset = finish;
    }
    const speaker = names.size === 1 ? [...names][0] : undefined;
    const reference = shot.speakers.find((entry) => entry.who === speaker);
    const scores = reference?.voices.map((id) => similarities?.[id]).filter((s) => s != null) ?? [];
    const voiceScore = scores.length ? Math.max(...scores) : undefined;
    const other = shot.speakers.filter((s) => s.who !== speaker).flatMap((s) => s.voices.map((id) => similarities?.[id] ?? -1));
    const otherScore = Math.max(-1, ...other);
    const voiceMismatch = voiceScore != null && (voiceScore < 0.28 || (otherScore > 0.5 && otherScore - voiceScore > 0.15));
    const intended = caption && normalize(caption).replace(/[她它]/g, "他");
    const mismatchAt = intended && intended !== sound
      ? (times?.find((_, i) => sound[i] !== intended[i]) ?? times?.at(-1))?.start : undefined;
    return { start, end, text, words: times, similarities, speaker, voiceScore, voiceMismatch, mismatchAt,
      dialogueScore, promptScore, suspected, caption, breaks, shared };
  });
  if (cursor < raw.length) unmatched.push(raw.slice(cursor));
  const coverage = script.length ? covered / script.length : 0;
  const speech = matches.map(({ shared, ...m }) => {
    const extra =
      provided &&
      !m.caption &&
      m.dialogueScore <= 0.32 &&
      (coverage >= 0.8 || !script) &&
      normalize(m.text).length >= 3;
    // VAD 可能把提示词和正式台词分在同一段，不能整段剪掉。
    // 两路语音在单声道转写中可能被连成一段，夹入大量无关文字仍会命中部分原稿。
    const overflow = script.length > 0 && normalize(m.text).length >= script.length + 3;
    const mixed = shared && (extra || m.suspected || overflow);
    return { ...m, extra: extra && !mixed, mixed };
  });
  const lines = expected.map((line) => ({ line, score: align(normalize(line), transcript).score }));
  const score = provided ? align(script, transcript, false).score : null;
  return {
    speech,
    lines,
    unmatched,
    score,
    autoMute,
    flags: [
      ...(!provided ? ["未提供预期台词"] : []),
      ...(score != null && (score < 0.87 || lines.some((l) => l.score < 0.8)) ? ["台词有差异"] : []),
      ...(script && !speech.length ? ["未识别到预期台词，请试听"] : []),
      ...(speech.some((s) => s.suspected) ? ["疑似读出提示词"] : []),
      ...(speech.some((s) => s.mixed) ? ["提示词或杂音与台词可能混读"] : []),
      ...(speech.some((s) => s.voiceMismatch) ? ["疑似音色漂移"] : []),
      ...(speech.some((s) => s.extra) ? ["存在剧本外语音"] : []),
    ],
  };
}
export type DialogueReport = ReturnType<typeof compare>;

// 剪辑时仅为逐音节完全对应的缺字区段恢复原稿。保留原始识别、质检和复听记录。
export function restoreCaptions(shot: Shot, speech: DialogueReport["speech"]) {
  if (shot.quality !== "light" || !shot.dialogue || !speech.some((s) => !s.caption) ||
      speech.some((s) => s.mixed || s.suspected)) return;
  const text = normalize(shot.dialogue.join(""));
  if (!closeReading(text, speech.map((s) => s.text).join(""))) return;
  const expected = phones(text);
  let cursor = 0;
  for (const part of speech) {
    const words = normalize(part.text);
    const hit = align(phones(words), expected.slice(cursor));
    if (hit.score < 0.8) continue;
    if (!part.caption && !part.extra && words.length >= 3 && hit.score === 1 && hit.start === 0)
      part.caption = text.slice(cursor, cursor + hit.end);
    cursor += hit.end;
  }
}

export type Report = DialogueReport & {
  id: string;
  frames: Vision["frames"];
};

type TextLine = Vision["frames"][number]["text"][number];

export function captionPolicy(frames: Vision["frames"], speech: DialogueReport["speech"], info: Media) {
  const embedded = new Set<DialogueReport["speech"][number]>();
  const matched = new Set<TextLine>();
  const visible = frames.flatMap(({ at, text }) => text
    .filter((line) => line.confidence >= 0.75 && Math.abs(line.center - 0.5) <= 0.2)
    .map((line) => ({ at, line, words: normalize(line.text) })));
  for (const [i, s] of speech.entries()) {
    if (!s.caption) continue;
    const expected = normalize(s.caption);
    const near = visible.filter(({ at }) => at >= s.start - 0.35 && at <= s.end + 0.35);
    for (const { words, line } of near) {
      if (words !== expected) continue;
      embedded.add(s);
      matched.add(line);
    }
    // 同一句可能分屏显示。只接受按时间拼回完整原文的片段。
    const parts = near.filter(({ at, words }) => at >= s.start && at <= s.end && words && expected.includes(words));
    const distinct = parts.filter(({ words }, j) => words !== parts[j - 1]?.words);
    if (distinct.length > 1 && distinct.map((p) => p.words).join("") === expected) {
      embedded.add(s);
      for (const part of parts) matched.add(part.line);
    }
    // 同一条字幕跨两个语音段时，两段都要有抽帧佐证。
    const next = speech[i + 1];
    if (!next?.caption || next.start - s.end > 0.5 || s.speaker !== next.speaker) continue;
    const combined = expected + normalize(next.caption);
    const shared = visible.filter(({ at, words }) => words === combined && at >= s.start - 0.35 && at <= next.end + 0.35);
    if (shared.some(({ at }) => at >= s.start && at <= s.end) &&
        shared.some(({ at }) => at >= next.start && at <= next.end)) {
      embedded.add(s);
      embedded.add(next);
      for (const item of shared) matched.add(item.line);
    }
  }
  const candidates = new Set<number>();
  let top = 1;
  for (const frame of frames) {
    for (const line of frame.text) {
      if (matched.has(line)) continue;
      if (!(line.topRatio >= 0.62 && Math.abs(line.center - 0.5) <= 0.17)) continue;
      if (!speech.some((s) => frame.at >= s.start - 0.35 && frame.at <= s.end + 0.35)) continue;
      candidates.add(frame.at);
      top = Math.min(top, line.topRatio);
    }
  }
  // ACT: 至少两帧提示字幕冲突才考虑裁切。按实际面积设限，避免等比缩放吞掉两侧构图。
  const conflict = candidates.size >= 2;
  const h = Math.floor((top - 0.015) * info.height / 2) * 2;
  const w = Math.floor(h * info.width / info.height / 2) * 2;
  const crop = conflict && !embedded.size && w * h >= info.width * info.height * 0.85
    ? [Math.floor((info.width - w) / 4) * 2, 0, w, h] : undefined;
  return { embedded, matched, conflict, crop, conflictFrames: candidates.size };
}

export function readReviews(dir: string): Report[] | undefined {
  const path = join(dir, "review.json");
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
}

// 原片 OCR 不能直接当成成片问题。仅核对入剪的抽帧，明确在裁切框下方的文字不再报警。
export function reviewVisuals(
  plan: Episode,
  timing: ReturnType<typeof layout>,
  files: Map<string, string>,
  media: Map<string, Media>,
) {
  const shots = new Map(plan.shots.map((s) => [s.id, s]));
  const saved = new Map<string, Vision | undefined>();
  const matched = new Map<string, Set<TextLine>>();
  const issues = [];
  const unchecked = [];
  let cropped = 0, preserved = 0;
  for (const [i, c] of timing.timeline.entries()) {
    const file = files.get(c.shot);
    const shot = shots.get(c.shot)!;
    if (!saved.has(c.shot)) saved.set(c.shot, file ? cachedVision(file, shot) : undefined);
    const all = saved.get(c.shot)?.frames;
    if (file && all && !matched.has(c.shot)) {
      const { speech } = compare(shot, cachedSpeech(file, shot) ?? []);
      matched.set(c.shot, captionPolicy(all, speech, media.get(c.shot)!).matched);
    }
    const frames = all?.filter((f) => f.at >= c.start && f.at < c.end!);
    if (!frames?.length) {
      unchecked.push(i + 1);
      continue;
    }
    const bottom = c.crop ? (c.crop[1] + c.crop[3]) / media.get(c.shot)!.height : 1;
    const { at } = timing.segments[i];
    const position = (sourceAt: number) => ({
      index: i + 1,
      shot: c.shot,
      sourceAt,
      at: at === null ? null : +(at + sourceAt - c.start).toFixed(3),
    });
    for (const frame of frames) {
      for (const line of frame.text) {
        if (line.topRatio !== undefined && line.topRatio >= bottom) cropped++;
        else if (!c.audioShot && matched.get(c.shot)?.has(line)) preserved++;
        else issues.push({ ...position(frame.at), reason: line.reason, text: line.text });
      }
    }
    if (shot.people.length !== 1) continue;
    const person = shot.people[0];
    const weak = frames.filter((f) => (f.characters?.[person] ?? 1) < 0.22);
    if (weak.length >= 3 && weak.length > frames.length / 2)
      issues.push({ ...position(weak[0].at), person, reason: "入剪区间的原片抽帧角色相似度低" });
  }
  // 先合并同一段连续的 OCR 告警，再限制报告长度，避免前几个镜头耗尽后面镜头的名额。
  const groups: (typeof issues[number] & { until?: number; count: number })[] = [];
  const last = new Map<string, typeof groups[number]>();
  for (const issue of issues) {
    const key = issue.index + "/" + issue.reason;
    const prior = last.get(key);
    if (prior && prior.at != null && issue.at != null && issue.at - (prior.until ?? prior.at) <= 1.1) {
      prior.until = issue.at;
      prior.count++;
    } else {
      const group = { ...issue, count: 1 };
      groups.push(group);
      last.set(key, group);
    }
  }
  return { issues: groups.slice(0, 40), truncated: groups.length > 40, cropped, preserved, unchecked };
}

// 按真实音源计算风险。removeAudio 会挪动后半段，mute 则保留时间。
export function reviewCuts(
  plan: Episode,
  timing: ReturnType<typeof layout>,
  files: Map<string, string>,
  media: Map<string, Media>,
) {
  const issues = [];
  const unchecked = new Set<string>();
  const reports = new Map<string, DialogueReport | undefined>();
  for (const [i, c] of timing.timeline.entries()) {
    const id = c.audioShot ?? c.shot;
    const { frames, at } = timing.segments[i];
    if (!c.volume || media.get(id)?.audio === false || c.effects?.some(e=>e.kind==="narration")) continue;
    if (!reports.has(id)) {
      const file = files.get(id);
      const shot = plan.shots.find((s) => s.id === id)!;
      const speech = file ? cachedSpeech(file, shot) : undefined;
      reports.set(id, speech ? compare(shot, speech) : undefined);
    }
    const report = reports.get(id);
    if (!report || report.score == null || frames === null) {
      unchecked.add(id);
      continue;
    }
    const windows = audioWindows(c, frames, media.get(id), plan.mode === "repair" ? report.autoMute : []);
    for (const s of report.speech) {
      if (!s.extra && !s.suspected && !s.mixed) continue;
      for (const { from, to, offset } of windows) {
        const x = Math.max(from, s.start);
        const y = Math.min(to, s.end);
        if (y - x < 0.01) continue;
        issues.push({
          index: i + 1,
          shot: id,
          sourceStart: +x.toFixed(3),
          sourceEnd: +y.toFixed(3),
          at: at === null ? null : +(at + offset + x).toFixed(3),
          duration: +(y - x).toFixed(3),
          text: s.text,
          reason: s.mixed ? "疑似混读，需核对保留部分" : s.suspected ? "疑似读出提示词" : "剧本外语音",
        });
      }
    }
  }
  return { issues, unchecked: [...unchecked] };
}

// Check the spoken lines in the final mix, including score and room sound.
// A dubbing problem calls for a local audio edit, not a new picture.
export async function checkNarration(file:string,timing:ReturnType<typeof layout>,check:ReturnType<typeof reviewCuts>){
  const lines=timing.timeline.flatMap((c,i)=>{
    const {at,sourceFrame}=timing.segments[i];
    if(at==null)return [];
    return (c.speechWindows??[]).flatMap(w=>w.text && w.end-w.start>=.35 && /[\u3400-\u9fff]/.test(w.text)?
      [{index:i+1,shot:c.shot,sourceStart:sourceFrame/24+w.start,sourceEnd:sourceFrame/24+w.end,
        at:+(at+w.start).toFixed(3),duration:+(w.end-w.start).toFixed(3),text:w.text}]:[]);
  });
  for(let pos=0;pos<lines.length;pos+=50){
    const group=lines.slice(pos,pos+50);
    const ranges=group.map(l=>[l.at,l.duration]);
    const heard=await hear(file,ranges);
    for(const [i,line] of group.entries()){
      const a=normalize(line.text),b=normalize(heard[i]??"");
      if(a && (!b || (!sameReading(a,b) && !closeReading(a,b))))
        check.issues.push({...line,reason:b?"旁白与原文未对齐，复听混音，识别为「"+heard[i].slice(0,100)+"」":"旁白未识别到人声，请复听混音"});
    }
  }
}

// 只对可疑时间段复听实际混音。保留原始判断，识别为空、短词或近似匹配都不能消除提示。
export async function recheckSpeech(file: string, plan: Episode, check: ReturnType<typeof reviewCuts>) {
  const selected = check.issues.filter((s) => s.at !== null && s.duration >= 0.15 && s.duration <= 15).slice(0, 12);
  if (!selected.length) return check;
  const lines = await hear(file, selected.map((s) => [s.at!, s.duration]));
  const rechecked = selected.map((s, i) => {
    const shot = plan.shots.find((v) => v.id === s.shot)!;
    const words = normalize(lines[i]);
    const confirmed = words.length >= 3 && !!shot.dialogue?.some((line) => normalize(line) === words);
    return { ...s, heard: lines[i], confirmed };
  });
  return {
    ...check,
    issues: check.issues.filter((s) => !rechecked[selected.indexOf(s)]?.confirmed),
    rechecked,
  };
}
