import { invoke, type Handle } from "./bridge.ts";
import { z } from "zod";
import { actions, descriptions, type Action } from "./contract.ts";
import { hasVideoModel, listActors, resolveVideo, type VideoContext } from "./video.ts";
import { validatePath, validateAudio } from "./content.ts";

export const name = "shortDrama";
export const inject = ["tools", "jobs", "llm", "settings", "credentials", "fs"];

type Execution = { agent?: { id: string }; signal: AbortSignal; callId: string; rootCallId: string };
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

export function apply(ctx: Context) {
  // 同一会话开拍时直接把逐镜页交给对话，不再查询一次完整剧本。重启后仍可用 dramaStatus 找回。
  const links = new Map<string, string[]>();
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
        const checkImage = async (file: string, imageOnly = true) => {
          validatePath(file, imageOnly);
          if ((await ctx.fs.lstat(file))?.type !== "file") throw Error("请选择 Harness 可读取的本机普通文件 " + file);
        };
        const checkAudio = async (file: string) => {
          validateAudio(file);
          if ((await ctx.fs.lstat(file))?.type !== "file") throw Error("Harness 无法读取音频文件 " + file);
        };
        const checkScene = async (s: { composition?: string; dialogueAudio?: string; effects?: { file: string }[] }) => {
          if (s.composition) await checkImage(s.composition);
          if (s.dialogueAudio) await checkAudio(s.dialogueAudio);
          for (const e of s.effects ?? []) await checkAudio(e.file);
        };
        if (action === "dramaRehearse") {
          const input = actions.dramaRehearse.parse(args);
          for (const still of input.stills ?? []) await checkImage(still.image);
          const video = input.planId ? await resolveVideo(ctx, action, { planId: input.planId }) : undefined;
          return invoke(action, input, video, exec.signal);
        }
        if (action === "dramaPreflight" || (action === "dramaProduce" && !actions.dramaProduce.parse(args).confirmation)) {
          const input = actions.dramaPreflight.parse(args);
          for (const s of input.revision?.shots ?? []) await checkScene(s);
          const result = await invoke("dramaPreflight", input, await resolveVideo(ctx, "dramaPreflight", input), exec.signal);
          const report: { confirmation: string; reviews: { reviewLink?: string }[] } = JSON.parse(result);
          links.set(report.confirmation, report.reviews.flatMap((r) => r.reviewLink ? [r.reviewLink] : []));
          if (links.size > 32) links.delete(links.keys().next().value!);
          return result;
        }
        if (action === "dramaStatus") {
          const { planId, library } = actions.dramaStatus.parse(args);
          if (!planId) {
            if (library) return JSON.stringify({ actors: await listActors(ctx), submitted: false });
            const report = await invoke(action, {}, undefined, exec.signal);
            return JSON.stringify({ ...JSON.parse(report), h3Configured: hasVideoModel(ctx) });
          }
          const video = await resolveVideo(ctx, action, { planId });
          const report = await invoke(action, { planId }, video, exec.signal);
          if (library) return JSON.stringify({ ...JSON.parse(report), actors: await listActors(ctx, video.instance) });
          return report;
        }
        if (action === "dramaPlan") {
          const input = actions.dramaPlan.parse(args);
          for (const story of input.episodes) {
            if (story.music) await checkAudio(story.music.file);
            if (story.ambience) await checkAudio(story.ambience.file);
            for (const s of story.shots) await checkScene(s);
          }
          for (const prop of input.objects) if (prop.image) await checkImage(prop.image);
          for (const actor of input.cast) {
            if (actor.source) await checkImage(actor.source, false);
            for (const outfit of actor.outfits ?? []) if (outfit.image) await checkImage(outfit.image);
          }
          return invoke(action, input, await resolveVideo(ctx, action, input), exec.signal);
        }
        if (action === "dramaCleanup") {
          // 清理只读本机任务目录，同步返回报告，不占用后台任务。
          const input = actions.dramaCleanup.parse(args);
          return invoke(action, input, await resolveVideo(ctx, action, input), exec.signal);
        }
        if (!exec.agent) throw Error("需要在 DeepSeek Harness 对话中启动后台任务");
        const input = actions[action].parse(args);
        const video = "planId" in input ? await resolveVideo(ctx, action, input) : undefined;
        const task = "planId" in input ? {
          label: "短剧制作 " + input.planId,
          completed: "请用 dramaStatus 查询 " + input.planId + "，展示粗剪、逐镜预览和重点复核镜头，制作中请勿重复提交",
          cancelled: "停止后续镜头。已提交的素材仍会就绪，可用原计划续作。",
          response: { planId: input.planId, reviewLinks: links.get(input.confirmation!) },
        } : {
          label: "准备短剧资源 " + input.quality,
          completed: "短剧资源已就绪 " + input.quality,
          cancelled: "已停止准备资源，可用 dramaSetup 续传。",
          response: { quality: input.quality, submitted: false },
        };
        exec.signal.throwIfAborted();
        const jobId = ctx.jobs.start({
          kind: "drama",
          label: task.label,
          owner: exec.agent.id,
          toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
          run(job) {
            const controller = new AbortController();
            const done = invoke(action, input, video, controller.signal, job).then<Result, Result>(
              (result) => ({ status: "completed", result, detail: task.completed }),
              (err) => controller.signal.aborted
                ? { status: "killed", detail: task.cancelled }
                : { status: "failed", detail: String(err).slice(-1000) },
            );
            return { cancel() { controller.abort(); }, done };
          },
        });
        return JSON.stringify({ jobId, state: "background", ...task.response });
      },
    });
  }
}
