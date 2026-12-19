import { z } from "zod";

const text = (size: number) => z.string().trim().min(1).max(size).regex(/^[^\u0000-\u001f]+$/);
const role = text(28);
const planId = z.string().regex(/^[lc][a-f0-9]{24}$/);
const videoProvider = text(128).optional().describe("Harness 视频提供商 ID。多个候选时请用户选择，不要猜测");
const number = z.int().min(1).max(9999);
const names = z.array(role).max(6).default([]);
const previewId = z.string().regex(/^p[a-f0-9]{24}$/);
const localFile = text(1024).describe("仅使用用户指定且有权使用的本机文件绝对路径，定妆后展示预览并等待确认");
const actor = z.strictObject({
  name: role,
  look: text(220).describe("固定五官、发型等身份特征。需要换装时把服装单列到 outfits"),
  voice: text(120),
  actorId: z.string().regex(/^[lc][a-f0-9]{24}_[1-9]\d?$/).optional().describe("从同一服务的演员库选用，可换角色名，纯音色演员仅限画外音。不能与 source 同填"),
  source: localFile.optional().describe("用户指定的单人 JPG、PNG、WebP 或单人 MP4 绝对路径，仅提取人像"),
  outfits: z.array(z.strictObject({
    name: role, look: text(160), image: localFile.optional().describe("可选的服装参考图绝对路径，优先使用单独的服装照片"),
  })).min(1).max(20).optional().describe("第一套为默认服装，换装时用镜头 outfits 指定"),
});
const lines = z.array(z.strictObject({ who: role, text: text(80) })).max(8);
const shot = z.strictObject({
  visual: text(700).describe("单个连续镜头的景别、场景、动作和结束姿势。不要写对白、引用标签或字幕"),
  seconds: z.int().min(4).max(15).describe("单镜时长，4 至 15 秒的整数"),
  followPrevious: z.boolean().optional().describe("本集内同一场景连续动作填 true，自动引用上镜末段画面。第一镜和转场省略"),
  people: names.describe("画面内的人，按出场顺序填写。可先多人同框，后续安排独立的单人近景"),
  portrait: z.boolean().optional().describe("适合提前定妆的独立单人近景填 true，背影、遮脸或有剧情依赖的镜头填 false"),
  outfits: z.array(z.strictObject({ who: role, name: role })).max(6).optional().describe("该镜角色穿的服装，限该角色已声明的服装名"),
  objects: names.describe("沿用的场景或道具名。首次请给无人的独立空镜或特写"),
  lines: lines.default([])
    .describe("按顺序填实际台词，画外音也填。无对白用空数组"),
});
export const plan = z.strictObject({
  title: text(40),
  style: text(350).describe("简写全剧固定的时代、环境、光色与摄影，建议 80 字以内。音色放 cast.voice，台词只放 lines，避免写长串禁令、读音示例或解释文字"),
  cast: z.array(actor).max(60),
  casting: z.enum(["auto", "studio", "reuse"]).optional().describe("默认 auto 先拍本集独立单人戏，不另拍。仅明确要求独立定妆时用 studio，缺人像的出镜角色每人另拍6秒。reuse 要求已有素材"),
  objects: z.array(z.strictObject({ name: role, look: text(160),
    image: localFile.optional().describe("可指定用户授权的本机场景或道具图，跨镜共享，拍前展示"),
  })).max(60).default([]),
  episodes: z.array(z.strictObject({ number, title: text(50), shots: z.array(shot).min(1).max(100) })).min(1).max(30),
  backend: z.enum(["local", "cloud"]).default("local").describe("仅用户指定云端时使用 cloud"),
  quality: z.enum(["light", "high"]).optional().describe("新建和续拍计划默认使用轻量模式 light。用户未指定时省略此项。仅当用户明确要求高质量模式时填 high，需预先安装增强模型"),
  videoProvider,
  videoModel: text(128).optional().describe("Harness 已配置的 H3 模型 ID。只有一个候选时省略"),
  continueFrom: planId.optional().describe("续拍时复用同一服务中旧计划已提取的同名角色和道具"),
  retakes: z.int().min(0).max(2).default(1).describe("本地剪修后仍有明确风险才补拍，每镜上限 0 至 2 次，默认 1，0 仅剪修"),
});
const scope = z.strictObject({
  planId,
  videoProvider,
  episodes: z.array(number).min(1).max(30).optional().describe("仅制作选中的集号，省略时按顺序制作整份计划"),
  stage: z.enum(["casting", "produce"]).optional().describe("casting 仅处理独立试镜和导入，不拍正片。默认 produce 在试镜或导入待确认时暂停"),
  approveCasting: z.array(previewId).min(1).max(60).optional().describe("仅在用户看过并同意后传入同一计划的 previewId 列表。只确认不开拍时同时用 stage=casting"),
  redoCasting: z.strictObject({ previewId, look: text(220).optional() }).optional()
    .describe("明确同意额外付费后仅重拍这一位未确认的 studio 角色一次，可指定新的固定长相描述。不会开拍正片"),
  attach: z.strictObject({ jobId: z.int().positive(), remoteId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) })
    .optional().describe("仅在提交结果不明并已核实远端任务号时填写"),
  replaceLost: z.strictObject({ jobId: z.int().positive(), remoteId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/) })
    .optional().describe("仅当 dramaStatus 返回 replaceLost，且用户核实远端任务丢失并明确同意额外付费重发该镜时原样传入。不可用于普通恢复或提交结果未知"),
});
export const produce = scope.extend({
  confirmation: z.string().regex(/^ok[a-f0-9]{32}$/).optional().describe("用户明确同意本次清单后原样传入预检码。省略时只预检"),
});
export const preflight = scope.extend({
  revision: z.strictObject({
    episode: number,
    shots: z.array(z.strictObject({
      shot: z.int().min(1).max(100).describe("播放顺序中的镜号，从 1 开始。只给镜号时用原剧本重拍"),
      visual: shot.shape.visual.optional(), seconds: shot.shape.seconds.optional(),
      lines: lines.optional().describe("替换整镜对白。省略沿用原文，空数组清空对白"),
    })).min(1).max(100),
    cascade: z.boolean().optional().describe("仅用户要求时才把直接连续接戏的后续镜头一起重拍"),
    retakes: z.int().min(0).max(2).optional().describe("返工每镜额外自动补拍上限，默认 0"),
  }).optional().describe("从已导出的集派生局部返工计划，原成片不变。不要同时传其他制作操作"),
});
export const rehearse = z.strictObject({
  planId: planId.optional(),
  script: plan.optional().describe("未配置视频模型时可直接试演独立剧本，与 planId 二选一。不读取演员库或导入资产"),
  episodes: scope.shape.episodes,
  stills: z.array(z.strictObject({ episode: number, shot: z.int().min(1).max(100),
    image: text(1024).describe("只用于试演的本机静态分镜图，须经用户授权，绝不发送给视频服务") })).max(100).optional(),
  music: z.enum(["calm", "suspense", "off"]).default("calm"),
});
export const status = z.strictObject({
  planId: planId.optional().describe("查询计划时填写。省略时仅检查插件、轻量资源和 H3 配置，不请求视频服务"),
  library: z.boolean().optional().describe("列出本地已定妆演员及 actorId。可同时传计划号限定到该计划所在服务"),
});
export const setup = z.strictObject({
  quality: z.enum(["light", "high"]).default("light").describe("默认 light。仅限用户明确要求安装高质量资源和 Python 依赖时使用 high"),
});
export const actions = { dramaPlan: plan, dramaRehearse: rehearse, dramaPreflight: preflight, dramaProduce: produce, dramaStatus: status, dramaSetup: setup };
export type Preflight = z.infer<typeof preflight>;
export type Rehearsal = z.infer<typeof rehearse>;
export type Script = z.infer<typeof plan>;
export type Story = Script["episodes"][number];
export type Scene = Story["shots"][number];
export type Request = z.infer<typeof produce>;
export type Action = keyof typeof actions;
export const descriptions: Record<Action, string> = {
  dramaRehearse: "开拍前离线试演。传 planId 或独立 script，生成可打开的本地分镜页，含逐句试读、超时提示和可切换的简易配乐。给用户页面链接，说明估时与实读区别。无需视频额度。",
  dramaPreflight: "拍摄、定妆、重拍或恢复前先调用。按所选集给出实际模型、时长、参考图片和音色、待生成镜头和新增请求上限。只重拍某镜用 revision，默认保留其余镜头并提示接戏风险。展示清单链接与影响，等待用户明确同意后将返回的 produceArgs 原样交给 dramaProduce。不会提交视频。",
  dramaSetup: "仅当用户要求提前下载、修复资源或安装高质量模式时调用。后台校验并续传本地质检模型与字体，不访问视频服务。轻量资源约 326 MiB，首次制作会自动准备。high 需要 Python，联网安装独立环境并下载共约 3.84 GiB 资源。返回后台任务，请等任务完成。",
  dramaPlan: "在聊天中按用户要求确定剧情后，你负责把定稿转换为连贯的竖屏分镜并保存，不请求视频。默认使用轻量模式，无需询问用户。仅当用户明确要求本次使用高质量模式时才选 high，续拍也不沿用上次的模式。自动使用 Harness 中的本地 H3，若返回多个候选，请用户选定后再用 videoProvider 和 videoModel 重试。不要让用户写 JSON。可一次规划多集。每镜4至15秒，场景和服饰连贯，台词短。保持节奏和对白完整，同机位连续动作尽量一镜拍完，避免为参考图或音色单独付费生成。按播放顺序填分镜，用 portrait 标出适合先拍的独立单人正面近景。默认 auto 无额外定妆费。独立试镜需明确要求 studio，单列预算。已有演员用 actorId，导入只使用用户给定的文件。改稿保留未改镜头的原文和顺序，以便复用。拍摄前用 dramaPreflight，给出预览和上限并等待用户确认。",
  dramaProduce: "用户同意本轮预检清单后传入 produceArgs，缺少 confirmation 仅返回预检。新参考待确认时重新预检并等待同意。用一个视频模型生成并质检、剪修、加字幕、导出所选各集。会消耗视频调用额度。使用已确认的计划号，重复调用会复用已完成镜头，失败或中断后重新预检确认再恢复。禁止直接编辑制作数据库。返回后台任务，完成通知后查询 dramaStatus。待确认时展示定妆预览链接并等待用户，不得自行确认或付费重拍。仅定妆或只确认时用 stage=casting。",
  dramaStatus: "空参数检查插件安装，不读取密钥或调用视频服务。传入计划号时查询系列的分镜进度、角色素材、每集成片路径、已处理及待复核问题。library=true 查演员库及画外音。新参考待确认时重新用 dramaPreflight 展示清单并等待用户同意。定妆待确认时展示 casting.gallery 本地预览链接及 casting.items 下的图片、音色、视频和问题。videoRequests 给出新增生成队列数和复用数，实际计费以服务为准。listenAt 是成片秒数，heard 为语音识别结果，仅供复听，以实际原声为准。返回视频后给用户可点击的本地链接。未完成不要宣称完成。",
};
