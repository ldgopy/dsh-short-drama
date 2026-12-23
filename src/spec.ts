import { z } from "zod";

export const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,63}$/);
export const jobId = z.number().int().positive();
export const remoteId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const seconds = z.number().min(0).max(21600);
const length = seconds.positive();
const text = z.string().trim().min(1).max(500);
const volume = z.number().min(0).max(4);
const span = z.tuple([seconds, length]).refine(([a, b]) => b > a, "结束时间必须晚于起点");
const crop = z
  .tuple([z.int().nonnegative(), z.int().nonnegative(), z.int().positive(), z.int().positive()])
  .describe("原图像素 [x,y,width,height]");
const generation = z
  .strictObject({
    seed: z.int().min(0).max(2147483647),
    steps: z.int().min(1).max(100).default(12),
    images: z.array(name).max(9).default([]).describe("图片素材名，按 <Picture 1> 开始编号"),
    voices: z.array(name).max(3).default([]).describe("音色素材名，按 <Audio 1> 开始编号"),
    duration: z.int().min(4).max(15).optional().describe("普通生成必传，单位为秒"),
    dialogueAudio: name.optional().describe("已编排的 4 至 15 秒对白音轨素材名，使用时省略 duration 和 voices"),
  })
  .refine(
    (g) => (g.dialogueAudio ? !g.voices.length && g.duration == null : g.duration != null),
    "音色模式需指定 duration，对白驱动仅传 dialogueAudio，不传 voices 和 duration",
  );
export const shotSpec = z
  .strictObject({
    id: name,
    asset: name.optional(),
    from: z.strictObject({ jobId, shot: name }).optional().describe("复用指定任务中已就绪的镜头，不调用 H3"),
    remoteId: remoteId.optional(),
    generate: generation.optional(),
    prompt: z.string().trim().max(12000).default(""),
    dialogue: z.array(text).max(100).optional().describe("按发言顺序填写，无人说话填空数组"),
    quality: z.enum(["light", "high"]).default("light"),
    anchor: name.optional(),
    speakers: z.array(z.strictObject({ who: text, voices: z.array(name).max(3) })).max(100).default([]),
    faceRefs: z.record(name, z.array(name).max(3)).default({}),
    costumes: z.record(name, name.nullable()).optional(),
    portrait: z.boolean().optional(),
    people: z.array(name).max(8).default([]).describe("要比对的角色参考图素材名"),
    props: z
      .array(z.strictObject({ image: name, region: crop.optional() }))
      .max(8)
      .default([]),
  })
  .refine(
    (s) => [s.asset, s.from, s.remoteId, s.generate].filter(Boolean).length === 1 && (!s.generate || !!s.prompt),
    "每个镜头只能选一种来源，已有视频 asset、from、remoteId 或 generate 加 prompt",
  );
const subtitle = z
  .strictObject({
    start: seconds,
    end: length,
    text,
    style: z.enum(["speech", "echo"]).optional(),
    centerY: z.int().min(64).max(1216).optional(),
  })
  .refine((s) => s.end > s.start, "字幕区间无效");
const effect = z
  .strictObject({
    at: seconds,
    sourceStart: seconds.optional(),
    kind: z.enum(["narration","foley"]).optional(),
    audio: name.optional(),
    hz: z.number().min(30).max(16000).optional(),
    duration: length.optional(),
    volume: volume.default(0.5),
  })
  .refine((e) => (e.audio ? !e.hz : !!e.hz && !!e.duration), "音效需指定 audio 或 hz 加 duration");
const clip = z
  .strictObject({
    shot: name,
    subtitles: z.array(subtitle).max(300).optional().describe("从当前剪辑段开头计时，自动跟随片头和前面镜头的时长"),
    subtitleTime: z
      .enum(["clip", "source"])
      .optional()
      .describe("source 按对白音源绝对时间，跟随裁剪、移除、静音和延时"),
    effects: z.array(effect).max(100).optional().describe("at 从当前剪辑段开头计时，尾音可跨段"),
    start: seconds.default(0),
    end: length.optional(),
    crop: crop.optional(),
    flip: z.boolean().default(false),
    look: z.literal("dusk").optional().describe("青灰暗调，降低白天窗光，保留原音和原片"),
    fadeOut: length.optional().describe("画面在本段结束前淡至黑色的秒数，字幕与音频独立"),
    audioShot: name.optional(),
    audioStart: seconds.optional(),
    volume: volume.default(1),
    speechWindows:z.array(z.strictObject({start:seconds,end:length,text:text.optional()})).max(100).optional(),
    mute: z.array(span).max(50).default([]).describe("相对于所选音源原片的静音区间"),
    removeAudio: span.optional(),
    delay: seconds.default(0),
  })
  .refine((c) => c.end == null || c.end > c.start, "剪辑区间无效");
const bed = z.strictObject({ audio: name, volume });
export const edits = {
  music: bed.optional(),
  ambience: bed.optional(),
  timeline: z.array(clip).min(1).max(500).optional(),
  title: z
    .strictObject({
      after: z.int().nonnegative().default(0),
      duration: length.max(60),
      text: text.optional(),
      chapter: text.optional(),
      seal: z.string().trim().min(1).max(2).optional().describe("系列片头朱印文字，如叁"),
      credit: text.optional().describe("片头底部小字"),
    })
    .optional(),
  targetLufs: z.number().min(-30).max(-12).optional().describe("可选整集响度目标，限制真峰值，默认保留原混音"),
  subtitles: z.array(subtitle).max(3000).default([]),
  effects: z.array(effect).max(1000).default([]),
  mode: z
    .enum(["prepare", "review", "export", "repair"])
    .default("export")
    .describe("prepare 只备片，review 只质检，export 按时间线导出，repair 质检并修复后导出"),
};
export const episode = z.strictObject({
  name,
  shots: z.array(shotSpec).min(1).max(200),
  ...edits,
});
export const draft = z.strictObject({
  name,
  sources: z
    .array(z.strictObject({ jobId, shots: z.array(name).min(1).max(200).optional() }))
    .min(1)
    .max(100)
    .describe("按顺序选用已质检的原镜头，每组可用 shots 指定镜头顺序"),
  skipExtras: z
    .union([z.boolean(), z.literal("mute")])
    .default(true)
    .describe("true 剪掉孤立剧本外语音，mute 只静音保留画面，false 原样保留"),
  cropText: z.boolean().default(false).describe("采用 OCR 给出的居中裁切建议，请检查构图"),
});
export type SubmitOptions = { reuseOnly?: boolean };
export type Episode = z.infer<typeof episode>;
export type Shot = z.infer<typeof shotSpec>;
export type Span = [number, number];
export function clips(plan: Episode) {
  return plan.timeline ?? plan.shots.map((s) => clip.parse({ shot: s.id }));
}
export function unique<T>(list: T[], key: (item: T) => string | number) {
  if (new Set(list.map(key)).size !== list.length) throw Error("同一批次中名称或序号不能重复");
}
