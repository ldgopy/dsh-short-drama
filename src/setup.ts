import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { home, modelDir, fontDir, qwenEnv, qwenPython, qwenEntry, resourcePath, selectedResources, type resources } from "./resources.ts";
import { requireMedia } from "./runtime.ts";

type Resource = (typeof resources)[number];

async function verified(file: string, item: Resource) {
  if (statSync(file, { throwIfNoEntry: false })?.size !== item.size) return false;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex") === item.sha256;
}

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
  if (await verified(target, item)) {
    console.log("校验通过", item.name);
    return;
  }
  const base = process.env.DRAMA_MODEL_BASE?.replace(/\/+$/, "");
  const urls = base ? [base + "/" + item.name] : item.urls;
  if (urls.some((url) => !url.startsWith("https://"))) throw Error("模型资源地址必须使用 HTTPS");
  const part = target + ".part";
  let offset = statSync(part, { throwIfNoEntry: false })?.size ?? 0;
  const step = item.size > 20 * 1024 ** 2 ? 4 * 1024 ** 2 : item.size;
  console.log("下载", item.name, Math.ceil(item.size / 1048576) + " MiB");
  while (offset < item.size) {
    const ranges: Promise<Buffer>[] = [];
    for (let from = offset; from < item.size && ranges.length < 6; from += step) {
      ranges.push(download(urls, from, Math.min(item.size, from + step), item.size));
    }
    const parts = await Promise.allSettled(ranges);
    for (const result of parts) {
      if (result.status === "rejected") throw Error(item.name + " 下载中断，请重跑 npm run setup 续传。" + result.reason);
      appendFileSync(part, result.value);
      offset += result.value.length;
    }
    console.log(item.name, Math.round(offset / item.size * 100) + "%");
  }
  if (!await verified(part, item)) {
    rmSync(part, { force: true });
    throw Error(item.name + " 校验未通过，请重新运行 npm run setup");
  }
  renameSync(part, target);
}

mkdirSync(modelDir, { recursive: true });
mkdirSync(fontDir, { recursive: true });
const lock = new DatabaseSync(join(home, "setup.sqlite"));
try {
  lock.exec("begin immediate");
} catch (error) {
  if (String(error).includes("locked")) throw Error("另一项安装还在进行，请等待它完成");
  throw error;
}
console.log("视频服务使用 DeepSeek Harness 设置中的 H3 模型");
requireMedia();
console.log("质检资源目录", modelDir);
const high = process.argv.includes("--high");
if (high) {
  const python = process.env.DRAMA_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const options = { windowsHide: true, stdio: "inherit" } as const;
  const marker = join(qwenEnv, "ready");
  if (!existsSync(qwenPython)) execFileSync(python, ["-m", "venv", qwenEnv], options);
  if (!existsSync(marker)) {
    execFileSync(qwenPython, ["-m", "pip", "install", "--disable-pip-version-check", "--timeout", "120",
      "qwen-asr==0.0.6", "torch==2.11.0"], options);
  }
  execFileSync(qwenPython, ["-I", qwenEntry, "--version"], options);
  writeFileSync(marker, "0.0.6\n");
}
const queue = selectedResources(high ? "high" : "light");
const results = await Promise.allSettled(Array.from({ length: 4 }, async () => {
  for (let task = queue.shift(); task; task = queue.shift()) await install(task);
}));
lock.close();
for (const result of results) {
  if (result.status === "rejected") {
    console.error(result.reason.message);
    process.exitCode = 1;
  }
}
