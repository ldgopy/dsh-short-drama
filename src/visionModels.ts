import { createRequire } from "node:module";
import { join } from "node:path";
import type { InferenceSession } from "onnxruntime-common";
import { modelDir } from "./resources.ts";

const require = createRequire(import.meta.url);
const sessions = new Map<string, Promise<InferenceSession>>();

export function visionRuntime(): typeof import("onnxruntime-common") {
  return require("./ort/dist/index.js");
}

export function visionModel(name: string) {
  const existing = sessions.get(name);
  if (existing) return existing;
  const session = visionRuntime().InferenceSession.create(join(modelDir, name + ".onnx"), {
    intraOpNumThreads: 2, interOpNumThreads: 1, logSeverityLevel: 3,
  }).catch((error) => {
    sessions.delete(name);
    throw error;
  });
  sessions.set(name, session);
  return session;
}

// Windows 下要在进程退出前释放 ONNX 的原生线程，避免后台进程继续占用工作目录。
export async function closeVisionModels() {
  const pending = [...sessions.values()];
  sessions.clear();
  for (const session of pending) await (await session).release();
}
