import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, extname } from "node:path";
import { home } from "./resources.ts";
import { ffmpegPath, ffprobePath } from "./runtime.ts";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

export const root = home;
const instance = process.env.DRAMA_INSTANCE ?? "";
if (instance && !/^drama[a-f0-9]{16}$/.test(instance)) throw Error("制作实例标识无效");
export const data = join(root, "data", instance);
export const output = join(root, "output", instance);
for (const dir of [data, output, join(data, "assets"), join(data, "shots"), join(data, "reviews")])
  mkdirSync(dir, { recursive: true });
export const db = new DatabaseSync(join(data, "jobs.sqlite"));
db.exec("pragma busy_timeout=10000; pragma journal_mode=WAL; pragma synchronous=FULL;");
db.exec("create table if not exists assets (name text primary key, info text not null)");

export function hash(input: unknown) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}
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
  onLog?: (tail: string) => void,
) {
  return new Promise<Buffer>((done, fail) => {
    const proc = spawn(command, args, { cwd, timeout, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let error = "";
    proc.stdout.on("data", (chunk: Buffer) => {
      if (onOutput) onOutput(chunk.toString());
      else chunks.push(chunk);
    });
    proc.stderr.on("data", (chunk) => {
      error = (error + chunk).slice(-3000);
    });
    proc.on("error", fail);
    proc.on("close", (code, signal) => {
      if (code !== 0) return fail(Error(command + " 执行失败 " + (signal ?? code) + " " + error));
      onLog?.(error);
      done(Buffer.concat(chunks));
    });
  });
}
export function ffmpeg(
  args: string[],
  cwd = data,
  timeout?: number,
  onOutput?: (line: string) => void,
  onLog?: (tail: string) => void,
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
// 仅供已落盘的镜头和预览使用。下载验收与成片校验始终直接调用 probe。
db.exec("create table if not exists mediaInfo(file text primary key, size integer, mtime real, info text)");
export async function cachedProbe(file: string): Promise<Media> {
  const { size, mtimeMs } = statSync(file);
  const row = db.prepare("select info from mediaInfo where file=? and size=? and mtime=?").get(file, size, mtimeMs);
  if (row) return JSON.parse(String(row.info));
  const info = await probe(file);
  db.prepare("insert or replace into mediaInfo(file,size,mtime,info) values (?,?,?,?)").run(
    file,
    size,
    mtimeMs,
    JSON.stringify(info),
  );
  return info;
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
export type Asset = Media & { name: string; file: string; mime: string };
export function asset(name: string, type: string): Asset {
  const row = db.prepare("select info from assets where name=?").get(name);
  if (!row) throw Error("找不到素材 " + name);
  const value: Asset = JSON.parse(String(row.info));
  if (!value.mime.startsWith(type + "/") || !existsSync(value.file)) throw Error("素材缺失或类型不符 " + name);
  return value;
}
export async function register(name: string, source: string): Promise<Asset> {
  const ext = extname(source).toLowerCase();
  const mime = types[ext];
  if (!mime) throw Error("仅支持 MP4、JPG、PNG、WebP、WAV、MP3、ASS");
  const digest = createHash("sha256");
  const temp = join(data, "assets", "tmp" + randomUUID() + ext);
  try {
    const stream = createReadStream(source);
    stream.on("data", (chunk) => digest.update(chunk));
    await pipeline(stream, createWriteStream(temp, { flags: "wx" }));
    const file = join(data, "assets", "media" + digest.digest("hex") + ext);
    const info = ext === ".ass" ? { width: 0, height: 0, duration: 0, audio: false } : await probe(temp);
    if (
      (mime.startsWith("audio") && (!info.audio || !info.duration)) ||
      (mime.startsWith("video") && (!info.width || !info.duration)) ||
      (mime.startsWith("image") && (!info.width || info.duration))
    )
      throw Error("媒体内容与扩展名不符 " + name);
    if (!existsSync(file)) renameSync(temp, file);
    db.prepare("insert or ignore into assets values (?,?)").run(name, JSON.stringify({ name, file, mime, ...info }));
    const current = asset(name, mime.split("/")[0]);
    if (current.file !== file) throw Error("素材名被占用，请换名 " + name);
    return current;
  } finally {
    rmSync(temp, { force: true });
  }
}
export async function extract(source: string, name: string, kind: "image" | "audio", at: number, duration?: number) {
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
        ? ["-frames:v", "1", "-q:v", "2"]
        : ["-t", String(duration ?? info.duration), "-vn", "-ar", "32000", "-ac", "1", "-c:a", "pcm_s16le"];
    await ffmpeg(["-ss", String(at), "-i", source, ...args, temp]);
    return await register(name, temp);
  } finally {
    rmSync(temp, { force: true });
  }
}
