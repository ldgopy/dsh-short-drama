import { renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { corrupted, hash } from "./content.ts";
import { db } from "./storage.ts";
import { asset, ffmpeg, writeAtomic } from "./media.ts";
import type { Episode, Span } from "./spec.ts";
import { layout, metadata } from "./timeline.ts";
import { checkNarration, recheckSpeech, reviewCuts, reviewVisuals } from "./dialogue.ts";
import { measure, meterFilter, verify } from "./inspect.ts";

const dusk =
  "curves=master='0/0.015 0.27/0.24 0.52/0.43 0.76/0.55 1/0.64'," +
  "colorbalance=rs=-.02:bs=.032:rm=.01:bm=.021:rh=-.055:bh=.072,eq=saturation=0.83,vignette=PI/6";

const header = String.raw`[Script Info]
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
ScaledBorderAndShadow: yes
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: speech,Noto Sans CJK SC,48,&H00F4F7FB,&H00FFFFFF,&H30120F0C,&H9A0B0703,-1,0,0,0,100,100,1,0,1,2,2,2,26,26,237,1
Style: echo,Noto Sans CJK SC,49,&H00C8E4FB,&H00FFFFFF,&H28151413,&H950F0F0F,-1,0,0,0,100,100,1,0,1,2.5,2,2,26,26,237,1
Style: title,Noto Sans CJK SC,91,&H00D0E5F5,&H00FFFFFF,&H50110A05,&H70100C08,0,0,0,0,100,100,8,0,1,0.4,1,5,0,0,0,1
Style: chapter,Noto Sans CJK SC,36,&H00D8E7F1,&H00FFFFFF,&H50110A05,&H60100D0A,0,0,0,0,100,100,5,0,1,0,0,5,0,0,0,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

function time(t: number) {
  const value = Math.round(t * 100);
  const pad = (n: number) => String(Math.floor(n) % 60).padStart(2, "0");
  return (
    Math.floor(value / 360000) +
    ":" +
    pad(value / 6000) +
    ":" +
    pad(value / 100) +
    "." +
    String(value % 100).padStart(2, "0")
  );
}
// ASS 的定位文本不会自动收进安全区。先按标点分行，再按最长一行限制字号。
function titleLines(text: string, width: number, maxSize: number) {
  const chars = [...text.replace(/[{}\\\r\n]/g, "")];
  const lines: string[] = [];
  while (chars.length > width) {
    const count = Math.ceil(chars.length / width);
    const target = Math.ceil(chars.length / count);
    const min = Math.max(chars.length - (count - 1) * width, target - 3);
    let cut = target;
    for (let i = min; i <= Math.min(target + 3, width); i++) {
      if (/[，。？！：、·\s]/.test(chars[i - 1])) {
        cut = i;
        break;
      }
    }
    if (cut < width && /[，。？！：、）》」]/.test(chars[cut])) cut++;
    lines.push(chars.splice(0, cut).join("").trim());
  }
  lines.push(chars.join("").trim());
  const longest = Math.max(1, ...lines.map((line) => [...line].length));
  const size = Math.min(maxSize, Math.floor(630 / longest) - 3);
  return { text: lines.join("\n"), size, height: lines.length * size };
}
export function captions(plan: Episode, at = 0) {
  const lines = [header];
  function add(start: number, end: number, style: string, content: string, effect = "", layer = 1) {
    const safe = content.replace(/[{}\\]/g, "").replace(/\r?\n/g, "\\N");
    lines.push("Dialogue: " + layer + "," + time(start) + "," + time(end) + "," + style + ",,0,0,0,," + effect + safe);
  }
  const t = plan.title;
  if (t) {
    const main = t.text && titleLines(t.text, 14, 91);
    const chapter = t.chapter && titleLines(t.chapter, 20, 36);
    const top = 620 - Math.round(((main ? main.height : 0) + (chapter ? chapter.height : 0) + (main && chapter ? 40 : 0)) / 2);
    const place = (y: number, size: number) => "{\\an8\\pos(360," + y + ")\\q2\\fs" + size + "\\fsp2\\fad(220,200)}";
    if (main) add(at, at + t.duration, "title", main.text, place(top, main.size));
    if (chapter) add(at, at + t.duration, "chapter", chapter.text, place(top + (main ? main.height + 40 : 0), chapter.size));
  }
  if (t?.seal) {
    const end = at + t.duration;
    lines.push(
      "Dialogue: 1," +
        time(at) +
        "," +
        time(end) +
        ",chapter,,0,0,0,,{\\an7\\pos(555,523)\\p1\\1c&H2E38A2&\\fad(350,250)}m 0 0 l 44 0 44 60 0 60",
    );
    add(at, end, "chapter", t.seal, "{\\pos(577,552)\\fs" + (t.seal.length > 1 ? 20 : 32) + "\\fsp0\\fad(350,250)}", 2);
  }
  if (t?.credit)
    add(at, at + t.duration, "chapter", t.credit, "{\\pos(360,1160)\\fs20\\fsp0\\alpha&H55&\\fad(350,250)}");
  for (const s of plan.subtitles) {
    const position = s.centerY ? "{\\an5\\pos(360," + s.centerY + ")}" : "";
    add(s.start, s.end, s.style ?? "speech", s.text, position);
  }
  const result = lines.join("\n") + "\n";
  if (corrupted(result)) throw Error("字幕含疑似乱码，需核对 UTF-8 原文");
  return result;
}
export async function render(
  plan: Episode,
  files: Map<string, string>,
  dir: string,
  fixes: Map<string, Span[]>,
  progress: (detail: string) => void,
) {
  const started = Date.now();
  const meta = await metadata(plan, files);
  const timing = layout(plan, meta, fixes);
  const { timeline, titleFrames, titleAt, subtitles, effects, duration, segments } = timing;
  if (duration === null) throw Error("镜头未就绪，无法确定成片时长");
  const speechCheck = reviewCuts(plan, timing, files, meta);
  const visualCheck = reviewVisuals(plan, timing, files, meta);
  const ass = captions({ ...plan, subtitles }, titleAt);
  writeAtomic(join(dir, "captions.ass"), ass);
  // 只有素材、剪辑、片头和最终烧录字幕完全相同，才允许无损复用画面。
  const pictureKey = hash([
    "vertical24v2",
    titleAt,
    titleFrames,
    ass,
    timeline.map((c) => {
      const path = files.get(c.shot)!;
      const stat = statSync(path);
      return [path, stat.size, stat.mtimeMs, c.start, c.end, c.crop, c.flip, c.look, c.fadeOut];
    }),
  ]);
  const cached = db.prepare("select * from pictures where key=?").get(pictureKey);
  const prior = cached ? String(cached.file) : undefined;
  const stat = prior && statSync(prior, { throwIfNoEntry: false });
  const reused = !!(prior && stat && stat.size === cached?.size && stat.mtimeMs === cached.mtime);
  const dest = join(dir, "final.mp4");
  const inputs: string[] = [];
  const videoFilters: string[] = [];
  const audioFilters: string[] = [];
  const parts: string[] = [];
  let count = 0;

  function input(path: string) {
    inputs.push("-threads", "2", "-i", path);
    return count++;
  }
  const videoMap = reused ? input(prior!) + ":v:0" : "[video]";
  function append(video: string, audio: string, n: number) {
    const i = parts.length;
    const duration = n / 24;
    if (!reused)
      videoFilters.push(video + ",trim=end_frame=" + n + ",setpts=N/(24*TB),setsar=1,format=yuv420p[v" + i + "]");
    audioFilters.push(
      audio +
        ",aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=end_sample=" +
        n * 2000 +
        ",asetpts=N/SR/TB,afade=t=in:d=0.012,afade=t=out:st=" +
        Math.max(0, duration - 0.025) +
        ":d=0.025[a" +
        i +
        "]",
    );
    parts.push((reused ? "" : "[v" + i + "]") + "[a" + i + "]");
  }
  const silence = "anullsrc=r=48000:cl=stereo:d=0.1";
  for (let pos = 0; pos <= timeline.length; pos++) {
    if (plan.title?.after === pos) {
      append("color=c=0x141714:s=720x1280:r=24:d=" + plan.title.duration, silence, titleFrames);
    }
    if (pos === timeline.length) break;
    const c = timeline[pos];
    const { sourceFrame, frames } = segments[pos];
    const src = reused ? -1 : input(files.get(c.shot)!);
    let video =
      "[" +
      src +
      ":v]setpts=PTS-STARTPTS,fps=24,trim=start_frame=" +
      sourceFrame +
      ":end_frame=" +
      (sourceFrame + frames!) +
      ",setpts=PTS-STARTPTS";
    if (c.crop) {
      const [x, y, w, h] = c.crop;
      video += ",crop=" + [w, h, x, y].join(":");
    }
    if (c.flip) video += ",hflip";
    video += ",scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280";
    if (c.look === "dusk") video += "," + dusk + ",format=yuv420p";
    if (c.fadeOut) {
      const fadeFrames = Math.round(c.fadeOut * 24);
      video += ",fade=t=out:s=" + (frames! - fadeFrames - 1) + ":n=" + fadeFrames;
    }
    const id = c.audioShot ?? c.shot;
    const start = c.audioStart ?? c.start;
    let audio = silence;
    if (meta.get(id)!.audio && c.volume) {
      const track = !reused && id === c.shot ? src : input(files.get(id)!);
      audio = "[" + track + ":a]asetnsamples=n=480:p=0,volume=" + c.volume;
      for (const [a, b] of [...c.mute, ...(fixes.get(id) ?? [])])
        audio += ",volume=0:enable='between(t," + a + "," + b + ")'";
      audio += ",atrim=start=" + start;
      if (c.removeAudio) audio += ",aselect='not(between(t," + c.removeAudio.join(",") + "))'";
      audio += ",asetpts=N/SR/TB";
      if (c.delay) audio += ",adelay=" + Math.round(c.delay * 1000) + ":all=1";
    }
    append(video, audio, segments[pos].frames!);
  }
  const concat = parts.join("") + "concat=n=" + parts.length;
  const audioConcat = parts.map((_, i) => "[a" + i + "]").join("") + "concat=n=" + parts.length + ":v=0:a=1[sound]";
  const filters = [...videoFilters, ...audioFilters];
  if (reused) filters.push(audioConcat);
  else filters.push(concat + ":v=1:a=1[picture][sound]", "[picture]ass=captions.ass:fontsdir=../../../fonts[video]");
  const mixFilters: string[] = [];
  const tracks = ["[sound]"];
  const background:string[] = [];
  const samples = new Map<string, ReturnType<typeof asset>>();
  const groups = new Map<string, string[]>();
  for (const [i, e] of effects.entries()) {
    if (!e.audio) continue;
    const sample = samples.get(e.audio) ?? asset(e.audio, "audio");
    samples.set(e.audio, sample);
    const file = sample.file;
    if (!groups.has(file)) groups.set(file, []);
    groups.get(file)!.push("[fx" + i + "]");
  }
  for (const [file, labels] of groups)
    mixFilters.push("[" + input(file) + ":a]asplit=" + labels.length + labels.join(""));
  for (const [i, e] of effects.entries()) {
    const source = e.audio ? samples.get(e.audio) : undefined;
    const d = e.duration ?? source!.duration;
    const base = source ? "[fx" + i + "]atrim=start="+(e.sourceStart??0)+":duration=" + d+",asetpts=PTS-STARTPTS" : "sine=f=" + e.hz + ":d=" + d;
    const label = "[effect" + i + "]";
    mixFilters.push(
      base +
        ",aresample=48000,volume=" +
        e.volume +
        ",afade=t=in:d=0.01,afade=t=out:st=" +
        Math.max(0, d - 0.055) +
        ":d=0.055,adelay=" +
        Math.round(e.at * 1000) +
        ":all=1" +
        label,
    );
    if (e.kind==="foley") background.push(label);
    else tracks.push(label);
  }
  // Keep voice and foley separate. Both the meter and the final encoder use the same mix.
  let mix = tracks.join("") + "amix=inputs=" + tracks.length + ":normalize=0:duration=first";
  for (const [key,bed] of [["ambience",plan.ambience],["music",plan.music]] as const) {
    if (!bed?.volume) continue;
    const file=asset(bed.audio,"audio").file;
    inputs.push("-stream_loop","-1");
    const label="["+key+"]";
    mixFilters.push("["+input(file)+":a]aresample=48000,atrim=duration="+duration+
      ",asetpts=N/SR/TB,aformat=channel_layouts=stereo,volume="+bed.volume+
      ",afade=t=in:d=0.12,afade=t=out:st="+Math.max(0,duration-0.35)+":d=0.35"+label);
    if (key==="music") {
      mixFilters.push(mix+",asplit=2[main][key]",label+"[key]sidechaincompress=threshold=0.02:ratio=6:attack=18:release=350[ducked]");
      mix="[main]";
      background.push("[ducked]");
    } else background.push(label);
  }
  if (background.length) {
    if (mix!=="[main]") mixFilters.push(mix+"[main]");
    mix="[main]"+background.join("")+"amix=inputs="+(background.length+1)+":normalize=0:duration=first";
  }
  let level;
  if (plan.targetLufs !== undefined) {
    progress("测量混音响度");
    writeAtomic(
      join(dir, "meter.txt"),
      [...audioFilters, audioConcat, ...mixFilters, mix + "," + meterFilter + "[meter]"].join(";\n"),
    );
    const before = await measure(
      [...inputs, "-filter_complex_threads", "4", "-filter_complex_script", "meter.txt", "-map", "[meter]"],
      dir,
    );
    if (before.loudnessLufs === null) throw Error("无法测量整集响度");
    const wanted = plan.targetLufs - before.loudnessLufs;
    // 静音不放大。限制提升幅度和预计限峰量，避免为追求目标响度过度压缩动态。
    const silent = before.loudnessLufs <= -70 || before.truePeakDbfs === null;
    const gainDb = silent ? 0 : +Math.min(wanted, 9, 1 - before.truePeakDbfs!).toFixed(2);
    level = {
      targetLufs: plan.targetLufs,
      before,
      gainDb,
      limited: silent || gainDb < wanted - 0.01,
      peakControl: !silent && before.truePeakDbfs! + gainDb > -2,
    };
  }
  const gain = level?.gainDb ? ",volume=" + level.gainDb + "dB" : "";
  const ceiling = level ? 0.794328 : 0.94;
  filters.push(...mixFilters, mix + gain + ",alimiter=limit=" + ceiling + ":level=false:latency=true[audio]");
  writeAtomic(join(dir, "filters.txt"), filters.join(";\n"));
  const temp = join(dir, "encoding.mp4");
  let reported = -1;
  try {
    await ffmpeg(
      [
        ...inputs,
        "-filter_complex_threads",
        "4",
        "-filter_complex_script",
        "filters.txt",
        "-map",
        videoMap,
        "-map",
        "[audio]",
        ...(reused
          ? ["-c:v", "copy"]
          : [
              "-c:v",
              "libx264",
              "-threads",
              "6",
              "-preset",
              "veryfast",
              "-crf",
              "18",
              "-fps_mode:v",
              "passthrough",
              "-enc_time_base:v",
              "1:24",
            ]),
        "-progress",
        "pipe:1",
        "-nostats",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        temp,
      ],
      dir,
      3600000,
      (message) => {
        const us = message.match(/out_time_us=(\d+)/);
        if (!us) return;
        const pct = Math.min(99, Math.floor(Number(us[1]) / 10000 / duration));
        if (pct >= reported + 3) {
          reported = pct;
          progress((reused ? "复用画面，混音 " : "合成 MP4 ") + pct + "%");
        }
      },
    );
    progress("完整解码和响度检查");
    const report = await verify(temp, segments, duration);
    if (speechCheck.issues.length) progress("复核成片中的可疑语音");
    const checked = await recheckSpeech(temp, plan, speechCheck);
    await checkNarration(temp,timing,checked);
    // 以实际混音和入剪画面交集计时。片头的计划静音不属于任何镜头。
    for (const [i, s] of segments.entries()) {
      const windows=timeline[i].speechWindows;
      if (s.at == null || !s.frames || (!timeline[i].volume && !windows?.length)) continue;
      for (const [a, b] of report.silence) {
        const at = Math.max(a, s.at), until = Math.min(b, s.at + s.frames / 24);
        if (windows?.length ? !windows.some(w=>Math.min(until,s.at!+w.end)-Math.max(at,s.at!+w.start)>=.65) : until-at<1.5) continue;
        const from = s.sourceFrame / 24 + at - s.at;
        checked.issues.push({ index: i + 1, shot: s.shot, at: +at.toFixed(3), duration: until - at,
          sourceStart: from, sourceEnd: from + until - at, text: "", reason: "粗剪连续静音 " + (until - at).toFixed(2) + " 秒" });
      }
    }
    renameSync(temp, dest);
    const produced = statSync(dest);
    writeAtomic(
      join(dir, "export.json"),
      JSON.stringify(
        {
          ...report,
          level,
          speechCheck: checked,
          visualCheck,
          videoReused: reused,
          elapsedMs: Date.now() - started,
          inputs: count,
          segments,
        },
        null,
        2,
      ),
    );
    db.prepare("insert or replace into pictures values (?,?,?,?)").run(
      pictureKey,
      dest,
      produced.size,
      produced.mtimeMs,
    );
    return dest;
  } finally {
    rmSync(temp, { force: true });
  }
}
