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
  speechVoice: text(100).optional().describe("指定本地配音引擎已安装的音色名。省略按角色固定选择"),
  actorId: z.string().regex(/^[lc][a-f0-9]{24}_[1-9]\d?$/).optional().describe("从同一服务的演员库选用，可换角色名，纯音色演员仅限画外音。不能与 source 同填"),
  source: localFile.optional().describe("用户指定的单人 JPG、PNG、WebP 或单人 MP4 绝对路径，仅提取人像"),
  outfits: z.array(z.strictObject({
    name: role, look: text(160), image: localFile.optional().describe("可选的服装参考图绝对路径，优先使用单独的服装照片"),
  })).min(1).max(20).optional().describe("第一套为默认服装，换装时用镜头 outfits 指定"),
});
const lines = z.array(z.strictObject({
  who: role, text: text(80), emotion: text(60).optional().describe("本句表演，如忍泪、低声质问，不放进台词"),
  pause: z.number().min(0).max(3).optional().describe("本句之后的停顿秒数"),
})).max(8);
const audioFile = text(1024).describe("仅用用户指定的本机 WAV 或 MP3 绝对路径");
const bed = z.strictObject({ file: audioFile, volume: z.number().min(0).max(1).optional() });
const soundFields = {
  audioMode: z.enum(["auto","native","drive","narration"]).optional()
    .describe("默认 auto。native 原生表演，drive 要求预配对白，narration 为独立画外配音"),
  dialogueAudio: audioFile.optional().describe("本镜完整干净录音，按台词顺序含停顿，不能超过镜头时长。画内对白会随拍摄上传给 H3"),
  composition: localFile.optional().describe("指定本机多人同框构图图，人物顺序从左到右"),
  strictTiming: z.boolean().optional().describe("必须复现对白时间时开启，明显漂移自动补拍"),
  effects: z.array(bed.extend({ at: z.number().min(0).max(15) })).max(8).optional().describe("本机动作音效，按本镜原始秒数定位"),
};
const shot = z.strictObject({
  ...soundFields,
  visual: text(700).describe("单个连续镜头的景别、场景、动作和结束姿势。不要写对白、引用标签或字幕"),
  seconds: z.int().min(4).max(15).describe("单镜时长，4 至 15 秒的整数"),
  followPrevious: z.boolean().optional().describe("本集内同一场景连续动作填 true，自动引用上镜末段画面。第一镜和转场省略"),
  people: names.describe("画面内的人，双人同框按画面从左到右填写，固定站位。可先多人同框，后续安排独立的单人近景"),
  portrait: z.boolean().optional().describe("仅 people 恰有一人、未接上镜的独立正面近景可标 true。多人、空镜、接戏、背影或遮脸填 false"),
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
  episodes: z.array(z.strictObject({ number, title: text(50), shots: z.array(shot).min(1).max(100),
    music: bed.optional().describe("整集配乐，本地循环并在人声时降低音量"),
    ambience: bed.optional().describe("整集连续环境底声，仅本地混音"),
  })).min(1).max(30),
  backend: z.enum(["local", "cloud"]).default("local").describe("仅用户指定云端时使用 cloud"),
  quality: z.enum(["light", "high"]).optional().describe("新建和续拍计划默认使用轻量模式 light。用户未指定时省略此项。仅当用户明确要求高质量模式时填 high，需预先安装增强模型"),
  videoProvider,
  videoModel: text(128).optional().describe("Harness 已配置的 H3 模型 ID。只有一个候选时省略"),
  continueFrom: planId.optional().describe("续拍时复用同一服务中旧计划已提取的同名角色和道具"),
  retakes: z.int().min(0).max(2).default(1).describe("默认每镜最多自动补拍 1 次，计入预检上限。质检发现无法安全剪修的问题才补拍。用户要求不补拍时填 0，要求最多补拍两次时填 2"),
});
const scope = z.strictObject({
  planId,
  videoProvider,
  episodes: z.array(number).min(1).max(30).optional().describe("仅制作选中的集号，省略时按顺序制作整份计划"),
  referencePolicy: z.enum(["auto", "review"]).optional().describe("正片默认 auto，首次确认后在所选范围和预算内自动复用拍摄中提取的参考，连续拍完。仅用户要求逐次审核新参考时选 review"),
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
      ...soundFields,
      shot: z.int().min(1).max(100).describe("播放顺序中的镜号，从 1 开始。只给镜号时用原剧本重拍"),
      visual: shot.shape.visual.optional(), seconds: shot.shape.seconds.optional(),
      people: z.array(role).max(6).optional().describe("修改出镜人物时填本镜全部角色名，沿用已声明的演员。改为空镜用 []，保留的台词转为画外音"),
      objects: z.array(role).max(6).optional().describe("替换本镜引用的已声明场景和道具，省略保持不变"),
      followPrevious: shot.shape.followPrevious,
      portrait: shot.shape.portrait,
      outfits: shot.shape.outfits,
      lines: lines.optional().describe("替换整镜对白。省略沿用原文，空数组清空对白"),
      trimStart: z.number().min(1 / 24).max(15).optional().describe("从当前粗剪中该镜开头剪掉的秒数。仅本地剪辑，与重拍参数分开使用"),
      trimEnd: z.number().min(1 / 24).max(15).optional().describe("从当前粗剪中该镜末尾剪掉的秒数。保留原始素材，不生成视频"),
    })).min(1).max(100),
    cascade: z.boolean().optional().describe("仅用户要求时才把直接连续接戏的后续镜头一起重拍"),
    retakes: z.int().min(0).max(2).optional().describe("新生成的返工镜头默认最多自动补拍 1 次，要求仅生成一次时填 0。纯剪辑不调用模型"),
  }).optional().describe("按用户自然语言修改当前粗剪。先读 dramaStatus 的 shotReviews，按播放镜号定位，仅传要改的镜头和字段。visual 是包含原场景和新要求的完整画面描述。保留原版，自动重新合成新版。不要同时传其他制作操作"),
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
  lips: z.boolean().optional().describe("安装可选的独立 Python 逐帧口型检测环境"),
  quality: z.enum(["light", "high"]).default("light").describe("默认 light。仅限用户明确要求安装高质量资源和 Python 依赖时使用 high"),
});
export const cleanup = z.strictObject({
  planId: planId.describe("用于定位本次清理所属的视频服务任务目录"),
  olderThanDays: z.int().min(1).max(3650).default(7)
    .describe("只回收超过该天数未改动的预览页和语音抽帧缓存。默认 7 天。未被引用的原片、素材和任务目录不受此限制"),
  confirmation: z.string().regex(/^ok[a-f0-9]{32}$/).optional()
    .describe("仅在用户看过报告并明确同意删除后，原样传回报告里的 confirmation。省略时只统计不删除"),
});
export const actions = { dramaPlan: plan, dramaRehearse: rehearse, dramaPreflight: preflight, dramaProduce: produce, dramaStatus: status, dramaSetup: setup, dramaCleanup: cleanup };
export type Preflight = z.infer<typeof preflight>;
export type Rehearsal = z.infer<typeof rehearse>;
export type Script = z.infer<typeof plan>;
export type Story = Script["episodes"][number];
export type Scene = Story["shots"][number];
export type Request = z.infer<typeof produce>;
export type Action = keyof typeof actions;
export const descriptions: Record<Action, string> = {
  dramaRehearse: "开拍前离线试演。传 planId 或独立 script，生成本地分镜页，含逐句试读、超时提示和配乐。原样展示 pageLink，勿加 file://。试读请用系统浏览器打开 page，说明估时与实读区别。无需视频额度。",
  dramaPreflight: "拍摄、定妆、重拍或恢复前先预检。原样展示 sheetLink 和逐镜摘要，勿加 file://。说明预算与参考复用范围，首次明确同意后将 produceArgs 原样交给 dramaProduce。默认连续拍完，不拆分预检。收到自然语言改镜要求，用用户指定版本或最近完成的 planId 查询 dramaStatus 的 shotReviews，按播放镜号把修改转换为 revision。只改指定镜，保留未改台词和画面，勿重建整剧。独立旁白换词、换录音以及动作音效修改可沿用画面。若用户已明确要求本地修改且无新增请求，可直接用子计划 produceArgs 合成。重拍先说明要生成的镜号及上限并取得同意。本工具不会提交视频。",
  dramaSetup: "仅当用户要求提前下载、修复资源、安装高质量模式或逐帧口型检测时调用。lips=true 会联网安装独立 Python 环境，启用本地逐帧嘴唇和眉眼检测。后台校验并续传本地质检模型与字体，不访问视频服务。轻量资源约 326 MiB，首次制作会自动准备。high 需要 Python，联网安装独立环境并下载共约 3.84 GiB 资源。返回后台任务，请等任务完成。",
  dramaPlan: "在聊天中按用户要求确定剧情后，你负责把定稿转换为连贯的竖屏分镜并保存，不请求视频。默认使用轻量模式，无需询问用户。仅当用户明确要求本次使用高质量模式时才选 high，续拍也不沿用上次的模式。自动使用 Harness 中的本地 H3，若返回多个候选，请用户选定后再用 videoProvider 和 videoModel 重试。不要让用户写 JSON。可一次规划多集。每镜4至15秒，场景和服饰连贯，台词短。保持节奏和对白完整，同机位连续动作尽量一镜拍完，避免为参考图或音色单独付费生成。按播放顺序填分镜，用 portrait 标出适合先拍的独立单人正面近景。默认 auto 无额外定妆费。默认 retakes=1，质检未通过且无法安全剪修时在清单内自动补拍。诗词朗诵保持原文和顺序，一镜一句、一位画外讲述者，按自然语速分配时长，风格只写画面。声音默认自动选择。画外音角色不列入 people。普通对白用短句，双人同框固定左右站位和视线，在 visual 写明听者反应，尽量安排一人一句，三人以上优先拆成正反打。强情绪写在 lines.emotion，停顿用 pause。用户有完整对白录音时用 dialogueAudio，需要卡点才设 strictTiming。用户提供的同框图用 composition。配乐、环境底声和动作音效分别用 music、ambience 和 effects，仅使用用户指定的本机文件。避免无意的长空镜、把同一背景图用于所有镜头、在一镜写多个切换动作。用户要修改已导出的镜头时改用 dramaPreflight 的 revision。独立试镜需明确要求 studio，单列预算。已有演员用 actorId，导入只使用用户给定的文件。改稿保留未改镜头的原文和顺序，以便复用。拍摄前用 dramaPreflight 一次预检用户选定的范围，给出预览、参考复用说明和上限并等待用户确认。",
  dramaProduce: "按已同意的清单传入 produceArgs，缺确认码仅预检。首次确认后连续拍完选中分镜，插件会自动质检、剪修、按已确认上限补拍并择优合成粗剪。启动后立即原样展示本次预检 reviews[].reviewLink 供逐镜查看，勿按镜轮询、重复询问或自行重拍。收到后台完成通知后查本次 planId 的 dramaStatus，展示粗剪、逐镜链接和重点镜头。仅在明确待确认时说明原因并等待用户。仅定妆或只确认时用 stage=casting。失败或中断后重新预检再恢复。勿直接修改制作库。",
  dramaStatus: "空参数自检，不读密钥或请求视频。library=true 查演员。传 planId 查进度或版本。制作中展示 reviewLink 和新就绪镜头的 videoLink，不重复提交。导出后先原样给出每集 cutLink 和 reviewLink，勿加 file://，列出 priorityShots 对应的镜号、粗剪秒数 at 和原因，简述 appliedEdits 和补拍选片记录 attempts。若有 unresolvedShots，明确是仍有问题的粗剪，列出对应原因，不可称质检通过。需要解释质量或耗时时，结合 sound、performance、timing 和 recordingLink。录音与原声偏移不等于声画失步，口型与表情为检测线索。识别结果仅供复听，不断言错读。若页面打不开按镜展示 shotReviews 的 videoLink。接受自然语言改镜，基于当前 planId 和 shotReviews 的原稿用 dramaPreflight.revision 局部修改，合成后展示新版和 previousCutLink。定妆待确认展示 casting.galleryLink 和 items，预算外或选择逐次审核才暂停重新预检。pendingJobs 为并行任务，videoRequests 为新增与复用数，以服务计费为准。未完成勿宣称完成。",
  dramaCleanup: "回收磁盘空间。默认只统计各目录占用和可回收量，不删除任何文件。按组列出 files、bytes 和 reclaimable，原样展示给用户。只有用户明确同意删除后，才把报告里的 confirmation 原样传回。制作库、素材库和成片缓存登记过的文件一律保留，不会被回收。任务在途时拒绝执行。不要代替用户决定 olderThanDays。",
};
