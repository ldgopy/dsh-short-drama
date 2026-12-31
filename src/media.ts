import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, extname } from "node:path";
import { data, db, root } from "./storage.ts";
import { ffmpegPath, ffprobePath } from "./runtime.ts";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export function writeAtomic(path: string, content: string | Buffer) {
  const temp = path + ".tmp" + randomUUID();
  try {
    writeFileSync(temp, content, { flag: "wx", flush: true });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
export function run(
  command: string,
  args: string[],
  cwd = data,
  timeout = 120000,
  onOutput?: (line: string) => void,
  onLog?: (chunk: string) => void,
) {
  return new Promise<Buffer>((done, fail) => {
    const proc = spawn(command, args, { cwd, timeout, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let error = "";
    proc.stdout.on("data", (chunk: Buffer) => {
      if (onOutput) onOutput(chunk.toString());
      else chunks.push(chunk);
    });
    proc.stderr.setEncoding("utf8").on("data", (chunk) => {
      onLog?.(chunk);
      error = (error + chunk).slice(-3000);
    });
    proc.on("error", fail);
    proc.on("close", (code, signal) => {
      if (code !== 0) return fail(Error(command + " 执行失败 " + (signal ?? code) + " " + error));
      done(Buffer.concat(chunks));
    });
  });
}
export function ffmpeg(
  args: string[],
  cwd = data,
  timeout?: number,
  onOutput?: (line: string) => void,
  onLog?: (chunk: string) => void,
) {
  return run(
    ffmpegPath,
    ["-hide_banner", "-nostdin", "-loglevel", "error", "-xerror", "-y", ...args],
    cwd,
    timeout,
    onOutput,
    onLog,
  );
}

// 质检队列串行，每次传一行 JSON 和可选的原始 PCM，子进程复用已加载的模型。
export function modelWorker(command: string, args: string[], timeout: number) {
  const child = spawn(command, args, {
    cwd: root, windowsHide: true, stdio: "pipe",
    env: { ...process.env, DRAMA_VIDEO_TOKEN: "", HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1" },
  });
  let log = "";
  const lines = createInterface({ input: child.stdout });
  let pending: ((error?: Error, line?: string) => void) | undefined;
  child.stderr.setEncoding("utf8").on("data", (s) => { log = (log + s).slice(-2500); });
  child.on("error", (err) => pending?.(err));
  child.stdin.on("error", (err) => pending?.(err));
  child.on("close", (code) => pending?.(Error("质检进程退出 " + code + " " + log)));
  lines.on("line", (line) => pending?.(undefined, line));
  return {
    close() { child.stdin.end(); },
    async request<T>(input: unknown, pcm?: Buffer): Promise<T> {
      if (pending) throw Error("上次质检仍在运行");
      if (!child.stdin.writable) throw Error("质检进程已关闭 " + log);
      const line = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill();
          pending?.(Error("质检超时 " + log));
        }, timeout);
        pending = (error, result) => {
          clearTimeout(timer);
          pending = undefined;
          if (error) reject(error);
          else resolve(result!);
        };
        child.stdin.write(JSON.stringify(input) + "\n");
        if (pcm) child.stdin.write(pcm);
      });
      return JSON.parse(line);
    },
  };
}
export type Media = {
  width: number;
  height: number;
  duration: number;
  audio: boolean;
  audioDuration?: number;
  frameCount?: number;
};
export async function probe(path: string): Promise<Media> {
  const result = await run(ffprobePath, [
    "-v",
    "error",
    "-protocol_whitelist",
    "file,pipe",
    "-show_entries",
    "stream=codec_type,width,height,duration,nb_frames:format=duration,format_name",
    "-of",
    "json",
    path,
  ]);
  const info = JSON.parse(result.toString());
  const video = info.streams.find((s: { codec_type: string }) => s.codec_type === "video");
  const audio = info.streams.find((s: { codec_type: string }) => s.codec_type === "audio");
  if (!/^(mov,|wav$|mp3$|png_pipe$|jpeg_pipe$|image2$|webp_pipe$)/.test(info.format.format_name))
    throw Error("不支持的媒体容器");
  return {
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    duration: /^(image2|.*_pipe)$/.test(info.format.format_name)
      ? 0
      : Number(video?.duration ?? info.format.duration) || 0,
    audio: !!audio,
    audioDuration: Number(audio?.duration) || undefined,
    frameCount: Number(video?.nb_frames) || undefined,
  };
}
const readProbe = db.prepare("select info from mediaInfo where file=? and size=? and mtime=?");
const saveProbe = db.prepare("insert or replace into mediaInfo(file,size,mtime,info) values (?,?,?,?)");
const probing = new Map<string, Promise<Media>>();

export function rememberProbe(file: string, info: Media) {
  const { size, mtimeMs } = statSync(file);
  saveProbe.run(file, size, mtimeMs, JSON.stringify(info));
}

// Only share probes for the same file version. Download and final validation
// still probe the actual temp file, regardless of any cached metadata.
export async function cachedProbe(file: string): Promise<Media> {
  const { size, mtimeMs } = statSync(file);
  const row = readProbe.get(file, size, mtimeMs);
  if (row) return JSON.parse(String(row.info));
  const key = JSON.stringify([file, size, mtimeMs]);
  const pending = probing.get(key);
  if (pending) return pending;
  const task = probe(file).then((info) => {
    saveProbe.run(file, size, mtimeMs, JSON.stringify(info));
    return info;
  });
  probing.set(key, task);
  try {
    return await task;
  } finally {
    probing.delete(key);
  }
}
const types: Record<string, string> = {
  ".mp4": "video/mp4",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ass": "text/ass",
};
export function mediaType(file: string) {
  return types[extname(file).toLowerCase()];
}
export type Asset = Media & { name: string; file: string; mime: string };
// 素材查询在渲染和预览的热路径上反复调用。语句只编译一次，缺失文件仍每次核实。
const readAsset = db.prepare("select info from assets where name=?");
export function asset(name: string, type: string): Asset {
  const row = readAsset.get(name);
  if (!row) throw Error("找不到素材 " + name);
  const value: Asset = JSON.parse(String(row.info));
  if (!value.mime.startsWith(type + "/") || !existsSync(value.file)) throw Error("素材缺失或类型不符 " + name);
  return value;
}
// Only for mono PCM generated here. External files always go through register
// and FFprobe. Preserve the exact WAV bytes and content IDs used by older plans.
export function registerPcm(x: Int16Array, rate: number) {
  if (!x.length || !Number.isSafeInteger(rate) || rate <= 0) throw Error("无效的 PCM 音频");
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
  const bytes = Buffer.concat([buf, Buffer.from(x.buffer, x.byteOffset, x.byteLength)]);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const file = join(data, "assets", "media" + checksum + ".wav");
  const name = "import" + checksum.slice(0, 48);
  if (!existsSync(file)) writeAtomic(file, bytes);
  const duration = +(x.length / rate).toFixed(6);
  return saveAsset({ name, file, mime: "audio/wav", width: 0, height: 0, audio: true, duration, audioDuration: duration });
}

function saveAsset(value: Asset) {
  db.prepare("insert or ignore into assets values (?,?)").run(value.name, JSON.stringify(value));
  const current = asset(value.name, value.mime.split("/")[0]);
  if (current.file !== value.file) throw Error("素材名被占用，请换名 " + value.name);
  return current;
}

export async function register(name: string | undefined, source: string): Promise<Asset> {
  const ext = extname(source).toLowerCase();
  const mime = mediaType(source);
  if (!mime) throw Error("仅支持 MP4、JPG、PNG、WebP、WAV、MP3、ASS");
  const digest = createHash("sha256");
  const temp = join(data, "assets", "tmp" + randomUUID() + ext);
  try {
    const stream = createReadStream(source);
    stream.on("data", (chunk) => digest.update(chunk));
    await pipeline(stream, createWriteStream(temp, { flags: "wx" }));
    const checksum = digest.digest("hex");
    name ??= "import" + checksum.slice(0, 48);
    const file = join(data, "assets", "media" + checksum + ext);
    const info = ext === ".ass" ? { width: 0, height: 0, duration: 0, audio: false } : await probe(temp);
    if (
      (mime.startsWith("audio") && (!info.audio || !info.duration)) ||
      (mime.startsWith("video") && (!info.width || !info.duration)) ||
      (mime.startsWith("image") && (!info.width || info.duration))
    )
      throw Error("媒体内容与扩展名不符 " + name);
    if (!existsSync(file)) renameSync(temp, file);
    return saveAsset({ name, file, mime, ...info });
  } finally {
    rmSync(temp, { force: true });
  }
}
export async function extract(source: string, name: string, kind: "image" | "audio", at: number, duration?: number,
  crop?: readonly [number, number, number, number]) {
  const info = await cachedProbe(source);
  if (at >= info.duration || (kind === "audio" && !info.audio)) throw Error("提取时间越界或没有音轨");
  // 引用名由原片路径、时间和用途生成。原片重新落盘后仍走原有的提取和冲突校验。
  const row = db.prepare("select info from assets where name=?").get(name);
  if (row) {
    const saved: Asset = JSON.parse(String(row.info));
    const stat = statSync(saved.file, { throwIfNoEntry: false });
    if (saved.mime.startsWith(kind + "/") && stat?.size && stat.mtimeMs >= statSync(source).mtimeMs) return saved;
  }
  const temp = join(data, "tmp" + randomUUID() + (kind === "image" ? ".jpg" : ".wav"));
  try {
    const args =
      kind === "image"
        ? [...(crop ? ["-vf", "crop=iw*" + crop[2] + ":ih*" + crop[3] + ":iw*" + crop[0] + ":ih*" + crop[1]] : []),
          "-frames:v", "1", "-q:v", "2"]
        : ["-t", String(duration ?? info.duration), "-vn", "-ar", "32000", "-ac", "1", "-c:a", "pcm_s16le"];
    await ffmpeg(["-ss", String(at), "-i", source, ...args, temp]);
    return await register(name, temp);
  } finally {
    rmSync(temp, { force: true });
  }
}
