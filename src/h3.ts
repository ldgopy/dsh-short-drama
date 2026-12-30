import { createWriteStream, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { pipeline } from "node:stream/promises";
import { asset, probe, rememberProbe } from "./media.ts";
import { remoteId, type Shot } from "./spec.ts";

export const host = process.env.DRAMA_VIDEO_URL;
const model = process.env.DRAMA_VIDEO_MODEL;
const token = process.env.DRAMA_VIDEO_TOKEN;
// 仅视频 worker 需要凭据，FFmpeg、质检等子进程不继承。
delete process.env.DRAMA_VIDEO_TOKEN;
export function workerEnvironment() {
  return { ...process.env, DRAMA_VIDEO_TOKEN: token };
}

async function request(path: string, payload?: unknown) {
  if (!host || !model) throw Error("请先配置视频服务地址和模型");
  const response = await fetch(host + "/v1/" + path, {
    redirect: "error",
    signal: AbortSignal.timeout(path.endsWith("/content") ? 240000 : 60000),
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(payload ? { "content-type": "application/json" } : {}),
    },
    ...(payload ? { method: "POST", body: JSON.stringify(payload) } : {}),
  });
  if (!response.ok) {
    const missing = !payload && !path.endsWith("/content") && response.status === 404;
    if (token || missing) await response.body?.cancel().catch(() => {});
    if (missing)
      throw Object.assign(Error("视频服务 HTTP 404，未找到远端任务"), { status: 404 });
    if (token) throw Error("视频服务 HTTP " + response.status);
    throw Error("H3 HTTP " + response.status + " " + (await response.text()).slice(0, 350));
  }
  return response;
}
function encodeReference(file: string) {
  const bytes = readFileSync(file);
  const checksum = /^media([a-f0-9]{64})\./.exec(basename(file))?.[1];
  if (checksum && createHash("sha256").update(bytes).digest("hex") !== checksum)
    throw Error("参考素材内容与已确认版本不符，已停止上传");
  return bytes.toString("base64");
}
export function parameters(shot: Shot, encode = false) {
  const g = shot.generate!;
  const audio = g.dialogueAudio ? [g.dialogueAudio] : g.voices;
  for (const [, kind, i] of shot.prompt.matchAll(/<(Picture|Audio) (\d+)>/g)) {
    if (+i < 1 || +i > (kind === "Picture" ? g.images : audio).length) throw Error(shot.id + " 引用了不存在的参考素材");
  }
  const conditions = [...g.images.map((id) => asset(id, "image")), ...audio.map((id) => asset(id, "audio"))].map(
    (item) => {
      if (g.dialogueAudio === item.name && (item.duration < 4 || item.duration > 15))
        throw Error("驱动对白需为 4 至 15 秒");
      if (statSync(item.file).size > 16 * 1024 * 1024) throw Error("单个参考素材超过 16 MiB");
      return {
        type: item.mime.split("/")[0],
        role: "reference",
        uri: encode ? "data:" + item.mime + ";base64," + encodeReference(item.file) : item.file,
      };
    },
  );
  return {
    model,
    task: conditions.length ? "ref2va" : "t2va",
    prompt: shot.prompt,
    conditions,
    target: { short_edge: 720, aspect_ratio: "9:16", duration_seconds: g.duration },
    num_inference_steps: g.steps,
    flow_shift: 12,
    audio_flow_shift: 3,
    seed: g.seed,
    n: 1,
  };
}
export async function submit(shot: Shot) {
  const response = await request("videos", parameters(shot, true));
  const body = (await response.json()) as { id: string };
  return remoteId.parse(body.id);
}
export async function poll(id: string) {
  const body = (await (await request("videos/" + remoteId.parse(id))).json()) as {
    id: string;
    status: string;
    progress?: number;
    error?: unknown;
  };
  if (body.id !== id) throw Error("H3 返回任务号不一致");
  return body;
}
export async function download(id: string, dest: string) {
  const response = await request("videos/" + remoteId.parse(id) + "/content");
  if (!response.body) throw Error("下载内容为空");
  const temp = dest + ".part";
  try {
    await pipeline(response.body, createWriteStream(temp));
    const info = await probe(temp);
    if (!info.width || !info.duration) throw Error("下载的文件不是有效视频");
    renameSync(temp, dest);
    rememberProbe(dest, info);
  } finally {
    rmSync(temp, { force: true });
  }
}
