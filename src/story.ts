import { corrupted, hash } from "./content.ts";
import { shotSpec, unique } from "./spec.ts";
import type { Scene, Script, Story } from "./contract.ts";

export type Reference = {
  picture?: string;
  angles?: Partial<Record<"front" | "left" | "right", string>>;
  voice?: string;
  samples?: string[];
  locked?: boolean;
  outfits?: { name: string; look: string; image: string }[];
  lookOverride?: string;
};
export type Library = Map<string, Reference>;

export function wardrobe(script: Script, shot: Scene, who: string) {
  const outfits = script.cast.find((person) => person.name === who)?.outfits;
  const choice = shot.outfits?.find((o) => o.who === who);
  return choice ? outfits?.find((o) => o.name === choice.name) : outfits?.[0];
}

export function portraitScene(shot: Scene) {
  return shot.people.length === 1 && (shot.portrait ?? !/背影|背对|遮脸|蒙面|远景|剪影|背面|不露脸/.test(shot.visual));
}

// 仅提前拍独立镜头。原镜号决定种子、接戏来源和最终剪辑位置。
export function shootOrder(script: Script, story: Story, refs: Library) {
  const order: number[] = [];
  const planned = new Set<number>();
  const known = new Set([...refs].filter(([, r]) => r.picture).map(([who]) => who));
  const add = (i: number) => {
    order.push(i);
    planned.add(i);
    const s = story.shots[i];
    if (portraitScene(s)) known.add(s.people[0]);
    if (!s.people.length && s.objects.length === 1) known.add(s.objects[0]);
  };
  for (const [i, s] of story.shots.entries()) {
    if (planned.has(i)) continue;
    if ((script.casting ?? "auto") === "auto" && !portraitScene(s)) {
      for (const who of s.people) {
        if (known.has(who)) continue;
        const choices = story.shots.flatMap((c, j) => {
          if (j <= i || planned.has(j) || !portraitScene(c) || c.people[0] !== who || c.followPrevious ||
            c.objects.some((obj) => !known.has(obj)) || c.lines.some((line) => line.who !== who) ||
            wardrobe(script, c, who)?.name !== wardrobe(script, s, who)?.name) return [];
          const score = (c.portrait ? 10 : 0) + (/正面|正脸/.test(c.visual) ? 4 : 0) +
            (/近景|特写|半身/.test(c.visual) ? 2 : 0) + Number(c.lines.length > 0);
          return [{ j, score }];
        });
        const best = choices.sort((a, b) => b.score - a.score)[0];
        if (best) add(best.j);
      }
    }
    add(i);
  }
  return order;
}

export function validate(script: Script) {
  const names = [...script.cast, ...script.objects].map((entry) => entry.name);
  unique(names, (value) => value);
  unique(script.episodes, (e) => e.number);
  const cast = new Set(script.cast.map((person) => person.name));
  const objects = new Set(script.objects.map((item) => item.name));
  const notes = [];
  for (const person of script.cast) {
    unique(person.outfits ?? [], (o) => o.name);
    if (person.actorId && person.source) throw Error(person.name + " 不能同时指定演员和导入人像");
  }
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
      // 提前定妆只是排程偏好。保留原分镜与接戏关系，在计算计划号之前纠正冲突标记。
      if (shot.portrait && (shot.people.length !== 1 || shot.followPrevious)) {
        shot.portrait = false;
        notes.push(prefix + " 不是独立单人镜头，已取消提前定妆，保留原分镜");
      }
      unique(shot.outfits ?? [], (o) => o.who);
      for (const o of shot.outfits ?? []) if (!shot.people.includes(o.who) || !wardrobe(script, shot, o.who))
        throw Error(prefix + " 角色未出镜或未声明该套服装 " + o.who + " " + o.name);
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
  const costumes: Record<string, string | null> = {};
  // 先给每个主图、场景和接戏末帧留位置，再按轮次给角色分配服装和侧脸。
  const extra = new Map<string, { id: string; label: string }[]>();
  let remaining = 9 - Number(!!anchor) - [...shot.people, ...shot.objects].filter((n) => refs.get(n)?.picture).length;
  const candidates = shot.people.map((who) => {
    const ref = refs.get(who);
    const outfit = wardrobe(script, shot, who);
    const clothes = ref?.outfits?.find((o) => o.name === outfit?.name && o.look === outfit.look)?.image;
    if (outfit && ref?.picture) costumes[ref.picture] = clothes ?? null;
    const sides = /右侧|向右/.test(shot.visual) ? ["right", "left"] as const : ["left", "right"] as const;
    const seen = new Set([ref?.picture]);
    return [{ id: clothes, label: "服装" }, { id: ref?.angles?.front, label: "正脸" },
      ...sides.map((side) => ({ id: ref?.angles?.[side], label: side === "left" ? "左侧脸" : "右侧脸" }))]
      .flatMap(({ id, label }) => {
        if (!id || seen.has(id)) return [];
        seen.add(id);
        return [{ id, label }];
      });
  });
  for (let round = 0; round < 4 && remaining > 0; round++) {
    for (const [i, who] of shot.people.entries()) {
      const item = candidates[i][round];
      if (!item || !remaining) continue;
      extra.set(who, [...(extra.get(who) ?? []), item]);
      remaining--;
    }
  }
  const hints = ["竖屏短剧，" + script.style];
  for (const who of new Set([...shot.people, ...speakers])) {
    const role = script.cast.find((person) => person.name === who)!;
    const ref = refs.get(who);
    if (shot.people.includes(who)) {
      const tag = ref?.picture ? "<Picture " + images.push(ref.picture) + ">" : "";
      if (ref?.picture) people.push(ref.picture);
      if (ref?.picture && script.quality === "high" && ref.angles)
        faceRefs[ref.picture] = Object.values(ref.angles).filter((id) => id !== ref.picture);
      const outfit = wardrobe(script, shot, who);
      const details = extra.get(who)?.map(({ id, label }) => "<Picture " + images.push(id) + ">仅参考" + who + "的" + label);
      const look = ref?.lookOverride ?? role.look;
      hints.push([tag + who + "，" + look, ...(details ?? []),
        ...(outfit ? [who + "的人像仅固定五官和发型，本镜穿" + outfit.name + "，" + outfit.look] : [])].join("。"));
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
    costumes: Object.keys(costumes).length ? costumes : undefined,
    portrait: portraitScene(shot) && (!people.length || shot.portrait) ? true : undefined,
    speakers: shot.lines.map(({ who }) => {
      const ref = refs.get(who);
      return { who, voices: ref?.voice ? [ref.voice, ...ref.samples ?? []] : [] };
    }),
    generate: { seed, images, voices, steps: images.length || voices.length ? 18 : 32, duration: shot.seconds },
    people, props,
  });
  return { request, legacyPrompt };
}
