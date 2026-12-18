import { z } from "zod";

const text = (size: number) => z.string().trim().min(1).max(size).regex(/^[^\u0000-\u001f]+$/);
const role = text(28);
const planId = z.string().regex(/^[lc][a-f0-9]{24}$/);
const videoProvider = text(128).optional().describe("Harness 视频提供商 ID。多个候选时请用户选择，不要猜测");
const number = z.int().min(1).max(9999);
const names = z.array(role).max(6).default([]);
const shot = z.strictObject({
  visual: text(700).describe("单个连续镜头的景别、场景、动作和结束姿势。不要写对白、引用标签或字幕"),
  seconds: z.int().min(4).max(15).describe("单镜时长，4 至 15 秒的整数"),
  followPrevious: z.boolean().optional().describe("本集内同一场景连续动作填 true，自动引用上镜末段画面。第一镜和转场省略"),
  people: names.describe("画面内的人，按出场顺序填写。首次露脸请给单人正面近景"),
  objects: names.describe("沿用的场景或道具名。首次请给无人的独立空镜或特写"),
  lines: z.array(z.strictObject({ who: role, text: text(80) })).max(8).default([])
    .describe("按顺序填实际台词，画外音也填。无对白用空数组"),
});
export const plan = z.strictObject({
  title: text(40),
  style: text(350).describe("简写全剧固定的时代、环境、光色与摄影，建议 80 字以内。音色放 cast.voice，台词只放 lines，避免写长串禁令、读音示例或解释文字"),
  cast: z.array(z.strictObject({ name: role, look: text(220), voice: text(120) })).max(60),
  objects: z.array(z.strictObject({ name: role, look: text(160) })).max(60).default([]),
  episodes: z.array(z.strictObject({ number, title: text(50), shots: z.array(shot).min(1).max(100) })).min(1).max(30),
  backend: z.enum(["local", "cloud"]).default("local").describe("仅用户指定云端时使用 cloud"),
  quality: z.enum(["light", "high"]).optional().describe("新建和续拍计划默认使用轻量模式 light。用户未指定时省略此项。仅当用户明确要求高质量模式时填 high，需预先安装增强模型"),
  videoProvider,
  videoModel: text(128).optional().describe("Harness 已配置的 H3 模型 ID。只有一个候选时省略"),
  continueFrom: planId.optional().describe("续拍时复用同一服务中旧计划已提取的同名角色和道具"),
  retakes: z.int().min(0).max(2).default(1).describe("本地剪修后仍有明确风险才补拍，每镜上限 0 至 2 次，默认 1，0 仅剪修"),
});
export const produce = z.strictObject({
  planId,
  videoProvider,
  episodes: z.array(number).min(1).max(30).optional().describe("仅制作选中的集号，省略时按顺序制作整份计划"),
  attach: z.strictObject({ jobId: z.int().positive(), remoteId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) })
    .optional().describe("仅在提交结果不明并已核实远端任务号时填写"),
  replaceLost: z.strictObject({ jobId: z.int().positive(), remoteId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/) })
    .optional().describe("仅当 dramaStatus 返回 replaceLost，且用户核实远端任务丢失并明确同意额外付费重发该镜时原样传入。不可用于普通恢复或提交结果未知"),
});
export const status = z.strictObject({
  planId: planId.optional().describe("查询计划时填写。省略时仅检查插件、轻量资源和 H3 配置，不请求视频服务"),
});
export const setup = z.strictObject({
  quality: z.enum(["light", "high"]).default("light").describe("默认 light。仅限用户明确要求安装高质量资源和 Python 依赖时使用 high"),
});
export const actions = { dramaPlan: plan, dramaProduce: produce, dramaStatus: status, dramaSetup: setup };
export type Script = z.infer<typeof plan>;
export type Story = Script["episodes"][number];
export type Scene = Story["shots"][number];
export type Request = z.infer<typeof produce>;
export type Action = keyof typeof actions;
export const descriptions: Record<Action, string> = {
  dramaSetup: "仅当用户要求提前下载、修复资源或安装高质量模式时调用。后台校验并续传本地质检模型与字体，不访问视频服务。轻量资源约 326 MiB，首次制作会自动准备。high 需要 Python，联网安装独立环境并下载共约 3.84 GiB 资源。返回后台任务，请等任务完成。",
  dramaPlan: "在聊天中按用户要求确定剧情后，你负责把定稿转换为连贯的竖屏分镜并保存，不请求视频。默认使用轻量模式，无需询问用户。仅当用户明确要求本次使用高质量模式时才选 high，续拍也不沿用上次的模式。自动使用 Harness 中的本地 H3，若返回多个候选，请用户选定后再用 videoProvider 和 videoModel 重试。不要让用户写 JSON。可一次规划多集。每镜4至15秒，场景和服饰连贯，台词短。保持节奏和对白完整，同机位连续动作尽量一镜拍完，避免为参考图或音色单独付费生成。首次露脸在剧情中安排单人正面镜头并单独说话，反复出现的道具用剧情中的无人特写。改稿保留未改镜头的原文和顺序，以便复用。预检后，若用户已要求制作直接调用 dramaProduce。",
  dramaProduce: "仅在用户要求生成或续拍时调用。用一个视频模型生成并质检、剪修、加字幕、导出所选各集。会消耗视频调用额度。使用已确认的计划号，重复调用会复用已完成镜头，失败或中断后同参数恢复。禁止直接编辑制作数据库。返回后台任务，完成通知后用 dramaStatus 展示每集 MP4 链接及待复核问题。",
  dramaStatus: "不传计划号时检查插件安装，不读取密钥或调用视频服务。传入计划号时查询系列的分镜进度、角色素材、每集成片路径、已处理及待复核问题。videoRequests 给出新增生成队列数和复用数，实际计费以服务为准。listenAt 是成片秒数，heard 为语音识别结果，仅供复听，以实际原声为准。返回视频后给用户可点击的本地链接。未完成不要宣称完成。",
};
