import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { actions, descriptions, type Action } from "./contract.ts";
import { resolveVideo, type Video, type VideoContext } from "./video.ts";

export const name = "shortDrama";
export const inject = ["tools", "jobs", "llm", "settings", "credentials", "fs"];
const runner = fileURLToPath(new URL("./runner.js", import.meta.url));

type Execution = { agent?: { id: string }; signal: AbortSignal; callId: string; rootCallId: string };
type Handle = { append(text: string): void; updateProgress(text: string): void };
type Result = { status: "completed" | "failed" | "killed"; detail?: string; result?: string };
type Context = VideoContext & {
  tools: { register(definition: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    output: { schema: { type: "string" }; render(args: unknown, value: string): { type: "text"; text: string }[] };
    execute(args: unknown, exec: Execution): Promise<string>;
  }): void };
  jobs: { start(job: {
    kind: string;
    owner: string;
    label: string;
    toolCall: { callId: string; rootCallId: string };
    run(handle: Handle): { cancel(): void; done: Promise<Result> };
  }): string };
};

function invoke(action: Action, input: object, video: Video, signal: AbortSignal, job?: Handle) {
  signal.throwIfAborted();
  const child = spawn(process.env.DRAMA_NODE || "node", ["--disable-warning=ExperimentalWarning", runner, action], {
    cwd: fileURLToPath(new URL("../", import.meta.url)), windowsHide: true, stdio: "pipe", signal,
  });
  return new Promise<string>((resolve, reject) => {
    let output = "";
    let error = "";
    child.once("error", (err) => { error = err.message; });
    child.stdin.on("error", (err) => { error ||= err.message; });
    child.stdout.setEncoding("utf8").on("data", (s: string) => { output += s; });
    child.stderr.setEncoding("utf8").on("data", (s: string) => {
      error = (error + s).slice(-1600);
      if (job) {
        job.updateProgress(s.trim().slice(-220));
        job.append(s);
      }
    });
    child.once("close", (code) => {
      if (signal.aborted) return reject(signal.reason);
      if (code !== 0 || !output.trim()) return reject(Error(error.trim() || "短剧制作进程未返回结果"));
      resolve(output.trim());
    });
    child.stdin.end(JSON.stringify({ input, video }));
  });
}

export function apply(ctx: Context) {
  for (const action of Object.keys(actions) as Action[]) {
    const parameters = z.toJSONSchema(actions[action], {
      target: "draft-7", io: "input",
      override({ jsonSchema }) {
        // Harness 的 PTC 只接受 JSON Schema 子集，边界约束仍由 Zod 在实际执行时校验。
        for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems", "pattern"])
          delete jsonSchema[key];
      },
    });
    delete parameters.$schema;
    ctx.tools.register({
      name: action,
      description: descriptions[action],
      // Zod 还附带不可枚举的 ~standard 元数据，Harness 只接收纯 JSON 对象。
      parameters: structuredClone(parameters),
      output: { schema: { type: "string" }, render: (_, text) => [{ type: "text", text }] },
      async execute(args, exec) {
        exec.signal.throwIfAborted();
        if (action !== "dramaProduce") {
          const input = actions[action].parse(args);
          return invoke(action, input, await resolveVideo(ctx, action, input), exec.signal);
        }
        if (!exec.agent) throw Error("需要在 DeepSeek Harness 对话中启动制作");
        const input = actions.dramaProduce.parse(args);
        const video = await resolveVideo(ctx, action, input);
        exec.signal.throwIfAborted();
        const jobId = ctx.jobs.start({
          kind: "drama",
          label: "短剧制作 " + input.planId,
          owner: exec.agent.id,
          toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
          run(job) {
            const controller = new AbortController();
            const done = invoke(action, input, video, controller.signal, job).then<Result, Result>(
              (result) => ({ status: "completed", result, detail: "已导出，请用 dramaStatus 查看 " + input.planId }),
              (err) => controller.signal.aborted
                ? { status: "killed", detail: "停止后续镜头。已提交的素材仍会就绪，可用原计划续作。" }
                : { status: "failed", detail: String(err).slice(-1000) },
            );
            return { cancel() { controller.abort(); }, done };
          },
        });
        return JSON.stringify({ jobId, planId: input.planId, state: "background" });
      },
    });
  }
}
