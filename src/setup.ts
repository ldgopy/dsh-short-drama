import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync, type ExecFileSyncOptions } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  home, modelDir, fontDir, lipEnv, lipPython, lipEntry, qwenEnv, qwenPython, qwenEntry, resourcePath, selectedResources, verified, type Resource, type Quality,
} from "./resources.ts";

async function download(urls: string[], start: number, end: number, size: number) {
  for (let attempt = 0; ; attempt++) {
    try {
      const partial = start > 0 || end < size;
      const response = await fetch(urls[attempt % urls.length], {
        headers: partial ? { Range: "bytes=" + start + "-" + (end - 1) } : {},
        signal: AbortSignal.timeout(240000),
      });
      if (!response.ok || !response.body || !response.url.startsWith("https://")) throw Error("下载失败 HTTP " + response.status);
      if (partial && response.headers.get("content-range") !== "bytes " + start + "-" + (end - 1) + "/" + size) {
        await response.body.cancel();
        throw Error("服务不支持分段下载或文件大小变更");
      }
      const data = Buffer.allocUnsafe(end - start);
      let offset = 0;
      for await (const chunk of response.body) {
        if (offset + chunk.length > data.length) throw Error("文件超过预期大小");
        data.set(chunk, offset);
        offset += chunk.length;
      }
      if (offset !== data.length) throw Error("下载不完整");
      return data;
    } catch (error) {
      if (attempt >= 4) throw error;
      await sleep(1000 * (attempt + 1));
    }
  }
}

async function install(item: Resource) {
  const target = resourcePath(item.name);
  mkdirSync(dirname(target), { recursive: true });
  if (await verified(target, item)) return;
  const base = process.env.DRAMA_MODEL_BASE?.replace(/\/+$/, "");
  const urls = base ? [base + "/" + item.name] : item.urls;
  if (urls.some((url) => !url.startsWith("https://"))) throw Error("模型资源地址必须使用 HTTPS");
  const part = target + ".part";
  let offset = statSync(part, { throwIfNoEntry: false })?.size ?? 0;
  const step = item.size > 20 * 1024 ** 2 ? 4 * 1024 ** 2 : item.size;
  console.error("下载", item.name, Math.ceil(item.size / 1048576) + " MiB");
  while (offset < item.size) {
    const ranges: Promise<Buffer>[] = [];
    for (let from = offset; from < item.size && ranges.length < 6; from += step) {
      ranges.push(download(urls, from, Math.min(item.size, from + step), item.size));
    }
    const parts = await Promise.allSettled(ranges);
    for (const result of parts) {
      if (result.status === "rejected") throw Error(item.name + " 下载中断，请重试原任务或调用 dramaSetup 续传。" + result.reason);
      appendFileSync(part, result.value);
      offset += result.value.length;
    }
    console.error(item.name, Math.round(offset / item.size * 100) + "%");
  }
  if (!await verified(part, item)) {
    rmSync(part, { force: true });
    throw Error(item.name + " 校验未通过，请重试原任务或调用 dramaSetup");
  }
  renameSync(part, target);
}

// Only an explicit dramaSetup request may provision a Python environment. A production
// job can download verified resources but must never run pip with video credentials.
function checkPython(install: boolean) {
  const marker = join(qwenEnv, "ready");
  const python = process.env.DRAMA_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const options: ExecFileSyncOptions = { windowsHide: true, stdio: ["ignore", "ignore", "inherit"] };
  if (!existsSync(qwenPython) || !existsSync(marker)) {
    if (!install) throw Error('请先调用 dramaSetup({"quality":"high"}) 安装高质量模式');
    if (!existsSync(qwenPython)) execFileSync(python, ["-m", "venv", qwenEnv], options);
    console.error("正在安装高质量语音环境");
    execFileSync(qwenPython, ["-m", "pip", "install", "--disable-pip-version-check", "--timeout", "120",
      "qwen-asr==0.0.6", "torch==2.11.0"], options);
  }
  execFileSync(qwenPython, ["-I", qwenEntry, "--version"], options);
  if (install) writeFileSync(marker, "0.0.6\n");
}

// Hold the same SQLite lock for background preparation and the first render. Model
// files are shared across plans, providers and plugin upgrades outside node_modules.
export async function prepareResources(quality: Quality = "light", { installPython = false, lips=false } = {}) {
  mkdirSync(modelDir, { recursive: true });
  mkdirSync(fontDir, { recursive: true });
  const lock = new DatabaseSync(join(home, "setup.sqlite"));
  try {
    try {
      lock.exec("begin immediate");
    } catch (error) {
      if (String(error).includes("locked")) throw Error("另一项资源准备还在进行，请等待完成后重试");
      throw error;
    }
    if (quality === "high") checkPython(installPython);
    if (lips) {
      const options:ExecFileSyncOptions={windowsHide:true,stdio:["ignore","ignore","inherit"],env:{...process.env,DRAMA_VIDEO_TOKEN:""}};
      if (!existsSync(lipPython)) execFileSync(process.env.DRAMA_PYTHON || (process.platform==="win32"?"python":"python3"),
        ["-m","venv",lipEnv],options);
      execFileSync(lipPython,["-m","pip","install","--disable-pip-version-check","--only-binary=:all:",
        "mediapipe==0.10.21","numpy==1.26.4","opencv-contrib-python==4.11.0.86","jax==0.4.38","jaxlib==0.4.38"],options);
      execFileSync(lipPython,["-I",lipEntry,"--check"],options);
      writeFileSync(join(lipEnv,"ready"),"0.10.21\n");
    }
    const queue = selectedResources(quality);
    console.error("校验本地质检资源", quality);
    const results = await Promise.allSettled(Array.from({ length: 4 }, async () => {
      for (let task = queue.shift(); task; task = queue.shift()) await install(task);
    }));
    for (const result of results) if (result.status === "rejected") throw result.reason;
  } finally {
    lock.close();
  }
}
