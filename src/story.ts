import { hash } from "./media.ts";
import { shotSpec, unique } from "./spec.ts";
import { corrupted } from "./render.ts";
import type { Script, Story } from "./contract.ts";

export type Reference = {
  picture?: string;
  angles?: Partial<Record<"front" | "left" | "right", string>>;
  voice?: string;
  samples?: string[];
};
export type Library = Map<string, Reference>;

export function validate(script: Script) {
  const names = [...script.cast, ...script.objects].map((entry) => entry.name);
  unique(names, (value) => value);
  unique(script.episodes, (e) => e.number);
  const cast = new Set(script.cast.map((person) => person.name));
  const objects = new Set(script.objects.map((item) => item.name));
  const notes = [];
  const seen = new Set<string>();
  if (corrupted(JSON.stringify(script)) || /<(Picture|Audio|Video)\s*\d+>/i.test(JSON.stringify(script)))
    throw Error("请清理剧本乱码或手写的素材标签，引用由插件生成");
  for (const story of script.episodes) {
    for (const [i, shot] of story.shots.entries()) {
      const prefix = "第" + story.number + "集第" + (i + 1) + "镜";
      unique([...shot.people, ...shot.objects], (s) => s);
      const speakers = new Set(shot.lines.map((line) => line.who));
      if (shot.followPrevious && !i) throw Error(prefix + " 首镜不能接上镜");
      if (speakers.size > 3 || shot.people.length + shot.objects.length + Number(!!shot.followPrevious) > 9)
        throw Error(prefix + " 超过单镜 3 个音色或 9 张参考图的上限");
      for (const role of [...shot.people, ...speakers]) if (!cast.has(role)) throw Error(prefix + " 未声明角色 " + role);
      for (const item of shot.objects) if (!objects.has(item)) throw Error(prefix + " 未声明场景或道具 " + item);
      for (const who of shot.people) {
        if (!seen.has(who) && shot.people.length > 1) notes.push(prefix + " " + who + " 首次多人同框，建议先安排单人近景");
        if (shot.people.length === 1) seen.add(who);
      }
      if (shot.lines.reduce((sum, line) => sum + line.text.replace(/[^\p{L}\p{N}]/gu, "").length, 0) > (shot.seconds - 0.5) * 4)
        notes.push(prefix + " 台词可能超时，请考虑拆镜");
      if (shot.lines.some((line) => !/[\p{L}\p{N}]/u.test(line.text))) throw Error(prefix + " 台词缺少可识别内容");
    }
  }
  return notes;
}

export function makeShot(script: Script, episode: Story, index: number, attempt: number, refs: Library, anchor?: string) {
  const shot = episode.shots[index];
  const speakers = [...new Set(shot.lines.map((line) => line.who))];
  const images: string[] = [], voices: string[] = [];
  const people: string[] = [], props: { image: string }[] = [];
  const faceRefs: Record<string, string[]> = {};
  const hints = ["竖屏短剧，" + script.style];
  for (const who of new Set([...shot.people, ...speakers])) {
    const role = script.cast.find((person) => person.name === who)!;
    const ref = refs.get(who);
    if (shot.people.includes(who)) {
      const tag = ref?.picture ? "<Picture " + images.push(ref.picture) + ">" : "";
      if (ref?.picture) people.push(ref.picture);
      if (ref?.picture && script.quality === "high" && ref.angles)
        faceRefs[ref.picture] = Object.values(ref.angles).filter((id) => id !== ref.picture);
      hints.push(tag + who + "，" + role.look);
    }
    if (speakers.includes(who)) {
      const tag = ref?.voice ? "<Audio " + voices.push(ref.voice) + ">仅参考音色，" : "";
      hints.push(tag + who + (shot.people.includes(who) ? "说话" : "画外音") + "，" + role.voice);
    }
  }
  for (const name of shot.objects) {
    const ref = refs.get(name)?.picture;
    const tag = ref ? "<Picture " + images.push(ref) + ">" : "";
    if (ref) props.push({ image: ref });
    hints.push(tag + name + "，" + script.objects.find((item) => item.name === name)!.look);
  }
  if (anchor) hints.push("<Picture " + images.push(anchor) + ">是上镜末段，开头接续人物姿势、位置和光线");
  if (anchor && props.length < 8) props.push({ image: anchor });
  hints.push(shot.visual);
  // 纯画外音单列朗读内容，避免把长篇画面描述、机位指令当作旁白。
  let narration: string | undefined;
  if (speakers.length === 1 && !shot.people.includes(speakers[0])) {
    const voiceIndex = 1 + shot.people.length;
    const visual = hints.filter((_, i) => i !== voiceIndex).map((s) => s.replace(/。+$/, "")).join("。");
    const lines = shot.lines.map((line) => "“" + line.text + "”").join(" ");
    narration = [
      hints[voiceIndex] + "。只朗读以下引号内的原文一次",
      lines,
      "画面（不朗读）",
      visual + "。画面无字幕、无水印" + (attempt ? "。连续拍摄，人物衣着和物品位置保持一致" : ""),
    ].join("\n");
  }
  if (attempt) hints.push("固定机位，保持同一人物衣着及物品位置，不切镜。只说引号中的台词");
  if (shot.lines.length) {
    hints.push("同期对白，依次说完，不念旁白提示");
    for (const line of shot.lines) hints.push(line.who + "：“" + line.text + "”");
  } else hints.push("仅现场环境声，无人说话");
  hints.push("保留自然环境声，无配乐，无字幕，无水印");
  // 片名、质检档位、补拍预算和其他镜头的编辑不改变本镜随机种子。
  const seed = parseInt(hash([shot.visual, episode.number, index, attempt]).slice(0, 7), 16);
  const legacyPrompt = hints.join("。");
  const request = shotSpec.parse({
    id: "shot" + (index + 1),
    prompt: narration ?? legacyPrompt,
    dialogue: shot.lines.map((l) => l.text),
    quality: script.quality,
    anchor,
    faceRefs,
    speakers: shot.lines.map(({ who }) => {
      const ref = refs.get(who);
      return { who, voices: ref?.voice ? [ref.voice, ...ref.samples ?? []] : [] };
    }),
    generate: { seed, images, voices, steps: images.length || voices.length ? 18 : 32, duration: shot.seconds },
    people, props,
  });
  return { request, legacyPrompt };
}
