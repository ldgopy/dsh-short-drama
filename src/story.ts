import { corrupted, hash } from "./content.ts";
import { shotSpec, unique } from "./spec.ts";
import type { Scene, Script, Story } from "./contract.ts";
import type { Sound } from "./soundtrack.ts";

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

export function emotional(s: Scene) {
  return /哭|泣|哽咽|落泪|流泪|抽噎|激动|愤怒|吵|怒|喊|咆哮|崩溃|嘶吼|尖叫|悲痛/.test(
    [s.visual,...s.lines.map(l=>l.emotion)].join(" "));
}

// A turn with one visible speaker is safer than three competing mouths. Keep
// explicitly timed, blocked and continuous scenes intact and show the new count before approval.
export function splitTurns(script: Script) {
  const notes: string[] = [];
  for (const story of script.episodes) {
    const shots = story.shots.flatMap((s,i)=>{
      if (s.strictTiming || s.dialogueAudio || s.effects?.length || s.composition || s.followPrevious || story.shots[i+1]?.followPrevious ||
          s.audioMode==="native" || /一镜到底|同框|同一画面/.test(s.visual) ||
          new Set(s.lines.map(l=>l.who)).size<3 || s.lines.some(l=>!s.people.includes(l.who))) return [s];
      const turns:Scene["lines"][] = [];
      for (const line of s.lines) {
        if (turns.at(-1)?.[0].who!==line.who) turns.push([]);
        turns.at(-1)!.push(line);
      }
      notes.push("第"+story.number+"集原第"+(i+1)+"镜按发言顺序拆为"+turns.length+"个正反打镜头，时长和预算已重算");
      // 拆分后要追加正反打说明，画面描述必须截断。超长原文不能无声丢弃。
      if (s.visual.length > 610)
        notes.push("第"+story.number+"集原第"+(i+1)+"镜画面描述超过 610 字，拆分时已截断末尾 "+(s.visual.length-610)+" 字，请复核或精简原文");
      return turns.map(lines=>{
        const who=lines[0].who;
        return { ...s, lines, people:[who], outfits:s.outfits?.filter(o=>o.who===who),
          seconds:Math.min(15,Math.max(4,Math.ceil(s.seconds/turns.length),Math.ceil(lines.reduce((n,l)=>n+l.text.length,0)/4+0.7))),
          visual:(s.visual.slice(0,610)+"。正反打，只拍"+who+"的半身近景，视线朝向画外对方，保持轴线和光线。") };
      });
    });
    if (shots.length>100) throw Error("多人正反打拆分后超过每集 100 镜，请分集");
    story.shots = shots;
  }
  return notes;
}

export function wardrobe(script: Script, shot: Scene, who: string) {
  const outfits = script.cast.find((person) => person.name === who)?.outfits;
  const choice = shot.outfits?.find((o) => o.who === who);
  return choice ? outfits?.find((o) => o.name === choice.name) : outfits?.[0];
}

export function portraitScene(shot: Scene) {
  return shot.people.length === 1 && (shot.portrait ?? !/背影|背对|遮脸|蒙面|远景|剪影|背面|不露脸/.test(shot.visual));
}

export function narrator(shot: Scene) {
  const who = shot.lines[0]?.who;
  return who && !shot.people.includes(who) && shot.lines.every((l) => l.who === who) ? who : undefined;
}

export function silentScene(shot: Scene) {
  return !shot.lines.length && /全程静音|完全无声|无声空镜|绝对安静/.test(shot.visual);
}

// 音色、朗诵和字幕说明不能同时作为全剧视觉描述传入，尤其是要求纯环境声的空镜。
function visualStyle(style: string) {
  return style.split(/[，,。；;]+/).map((s) => s.trim()).filter((s) =>
    s && !/旁白|画外音|朗诵|朗读|男声|女声|配音|音色|对白|字幕|配乐|声线|解说/.test(s)).join("，");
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
            c.objects.some((obj) => !known.has(obj)) || (!narrator(c) && c.lines.some((line) => line.who !== who)) ||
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

export function validate(script: Script,beforeSplit=false) {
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
  if (corrupted(JSON.stringify(script)) || /<\/?(?:Picture|Audio|Video|Subject|d)\s*\d*\s*>/i.test(JSON.stringify(script)))
    throw Error("请清理剧本乱码或手写的素材标签，引用由插件生成");
  for (const story of script.episodes) {
    for (const [i, shot] of story.shots.entries()) {
      const prefix = "第" + story.number + "集第" + (i + 1) + "镜";
      unique([...shot.people, ...shot.objects], (s) => s);
      const speakers = new Set(shot.lines.map((line) => line.who));
      if (shot.audioMode==="narration" && !narrator(shot)) throw Error(prefix+" 独立旁白只适用于一位画外讲述者");
      if ((shot.audioMode==="drive" || shot.dialogueAudio || shot.strictTiming) && !shot.lines.length)
        throw Error(prefix+" 录音必须同时给出实际台词");
      if (shot.audioMode==="native" && (shot.dialogueAudio || shot.strictTiming)) throw Error(prefix+" 原生模式不能同时绑定对白录音或要求严格同步");
      if (shot.composition && shot.people.length<2) throw Error(prefix+" 同框图至少需要两位出镜角色");
      if (shot.effects?.some(e=>e.at>=shot.seconds)) throw Error(prefix+" 音效起点超出本镜");
      if (shot.followPrevious && !i) throw Error(prefix + " 首镜不能接上镜");
      if (!beforeSplit && (speakers.size > 3 || shot.people.length + shot.objects.length + Number(!!shot.followPrevious) + Number(!!shot.composition)> 9))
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
      if (!beforeSplit && shot.lines.reduce((sum, line) => sum + line.text.replace(/[^\p{L}\p{N}]/gu, "").length, 0) > (shot.seconds - 0.5) * 4)
        notes.push(prefix + " 台词可能超时，请考虑拆镜");
      if (shot.lines.some((line) => !/[\p{L}\p{N}]/u.test(line.text))) throw Error(prefix + " 台词缺少可识别内容");
    }
  }
  return notes;
}

export function makeShot(script: Script, episode: Story, index: number, attempt: number, refs: Library, anchor?: string,
  track?: Sound, repair?: string) {
  const shot = episode.shots[index];
  const voiceOver = narrator(shot);
  const separate = track?.mode==="narration" && !!track.speech;
  const drive = track?.mode==="drive" ? track.speech : undefined;
  const speakers = separate ? [] : [...new Set(shot.lines.map((line) => line.who))];
  const composition = track?.composition && track.composition!==anchor ? track.composition : undefined;
  const images: string[] = [], voices: string[] = [];
  const people: string[] = [], props: { image: string }[] = [];
  const faceRefs: Record<string, string[]> = {};
  const costumes: Record<string, string | null> = {};
  // 先给每个主图、场景和接戏末帧留位置，再按轮次给角色分配服装和侧脸。
  const extra = new Map<string, { id: string; label: string }[]>();
  // 自动截取的无人背景容易在人物镜头中被照搬。旁白人物戏和补拍只保留文字场景，
  // 用户指定的道具图、服装、人像和接戏帧仍然沿用。
  function objectPicture(name: string) {
    const ref = refs.get(name);
    if (!ref?.locked && ref?.picture?.endsWith("Object") && (attempt || (voiceOver && shot.people.length))) return;
    return ref?.picture;
  }
  let remaining = 9 - Number(!!anchor) - Number(!!composition) - shot.people.filter((n) => refs.get(n)?.picture).length -
    shot.objects.filter(objectPicture).length;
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
  const hints = [["竖屏短剧", visualStyle(script.style)].filter(Boolean).join("，")];
  const voicesText: string[] = [];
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
      hints.push([(tag ? tag + "仅参考" + who + "的外貌" : who) + "，" + look, ...(details ?? []),
        ...(outfit ? [who + "的人像仅固定五官和发型，本镜穿" + outfit.name + "，" + outfit.look] : [])].join("。"));
    }
    if (!drive && speakers.includes(who)) {
      const tag = ref?.voice ? "<Audio " + voices.push(ref.voice) + ">仅参考音色，" : "";
      voicesText.push(tag + who + (shot.people.includes(who) ? "说话" : "画外音") + "，" + role.voice);
    }
  }
  for (const name of shot.objects) {
    const ref = objectPicture(name);
    const tag = ref ? "<Picture " + images.push(ref) + ">" : "";
    if (ref) props.push({ image: ref });
    const look = script.objects.find((item) => item.name === name)!.look;
    hints.push(ref ? tag + "仅参考" + name + "的造型和色调" : name + "，" + look);
  }
  if (anchor) hints.push("<Picture " + images.push(anchor) + ">是上镜末段，开头接续人物姿势、位置和光线");
  if (anchor && props.length < 8) props.push({ image: anchor });
  const group = composition && images.length < 9 ? "<Picture "+images.push(composition)+">" : undefined;
  hints.push(shot.visual, attempt ? "稳定长镜头，保持同一场景和主体，动作连贯，不切镜、不闪白、不插入参考图" : "一个连续镜头");
  hints.push("无字幕，无水印");
  // 朗读文本放在末尾，避免读完后接着念画面说明。整个提示中每句台词只出现一次。
  const sound = [];
  if (separate) {
    // No transcript or speaker reference is sent to H3 on the voice-over route.
    sound.push("仅现场环境声，画面中人物闭口，不做说话动作，全程无人声、无歌声、无配乐");
  } else if (shot.lines.length) {
    sound.push(...voicesText);
    if (attempt) sound.push("人声清晰干净，逐字读准，保留完整尾音，不抢读、不叠声、不重复");
    if (voiceOver) {
      sound.push("仅一人画外朗读，画中人物全程不说话。只读引号内原文一次，前后仅有轻微环境声");
      sound.push(shot.lines.map((line) => "“" + line.text + "”").join(" "));
    } else {
      sound.push("低声环境音，依次说完各自的台词，人声不重叠");
      for (const line of shot.lines) sound.push(line.who + "：“" + line.text + "”");
    }
  } else if (silentScene(shot)) sound.push("全程静音");
  else sound.push(attempt ? "从头到尾只有清晰自然的现场环境声，完全没有人声或歌声" : "仅现场环境声，无人说话");
  // 片名、质检档位、补拍预算和其他镜头的编辑不改变本镜随机种子。
  const seed = parseInt(hash([shot.visual, episode.number, index, attempt]).slice(0, 7), 16);
  const visible = shot.lines.length && (!voiceOver || !!drive) && !separate;
  let prompt = hints.join("。") + "。\n声音（无配乐）\n" + sound.join("\n");
  if (visible) {
    const ids = [...new Set([...shot.people,...speakers])];
    const tag = (who:string)=>"<Subject "+(ids.indexOf(who)+1)+">";
    const lines = shot.lines.map((l,i)=>{
      const listen = shot.people.filter(p=>p!==l.who).map(tag).join(" and ");
      const emotion = l.emotion ? " ("+l.emotion+")" : "";
      const cue = track?.cues?.length===shot.lines.length ? track.cues[i] : undefined;
      const when = cue ? "At "+cue.start.toFixed(2)+"–"+cue.end.toFixed(2)+"s, " : "";
      return when+tag(l.who)+(shot.people.includes(l.who) ? " speaks" : " speaks off camera")+emotion+
        " <d>[" + (/[\u3400-\u9fff]/.test(l.text)?"Chinese":"English")+"] "+l.text+"</d>."+
        (listen?" "+listen+" listens silently with a natural reaction, lips at rest.":"")+
        (l.pause?" Pause "+l.pause+"s.":"");
    });
    const both = shot.people.length===2 && speakers.every(p=>shot.people.includes(p));
    prompt = ["subject_definitions:",
      ...ids.map((who,i)=>tag(who)+" is "+who+(i<shot.people.length && both?(i?" on the right":" on the left"):"")+"."),
      ...hints.slice(1,-3),...voicesText,
      group && group+" fixes the two-shot composition, framing and blocking.",
      drive && "<Audio 1> is the complete dialogue recording including pauses.",
      "summary:",hints[0]+"。"+shot.visual,
      "retention_analysis:",drive ? "<Audio 1>: fully_copy - reuse the entire original soundtrack including all voices, words, breaths, pauses and original timing." :
        "Keep speaker identity and voice timbre consistent. Generate synchronized dialogue and movement.",
      "detailed_description:", "[Shot 1] "+hints.at(-2)+". "+(both?"Continuous static two-shot. Keep both faces and mouths visible. ":"")+
        "No subtitles, captions, graphics or watermark. Only the speaker articulates. React with eyes and posture. Lips rest during silence.",
      attempt ? repair || "Hold the shot. Keep each full line audible exactly once. Do not read directions." : undefined,
      ...lines,"overall_soundscape:",drive?"Replay the recording once. No other speech or score.":
        "Quiet location sound beneath the distinct voices. No overlapping dialogue, narration or music.",
      "non_diegetic_music: None."].filter(Boolean).join("\n");
  }
  const request = shotSpec.parse({
    id: "shot" + (index + 1),
    prompt,
    dialogue: separate ? [] : shot.lines.map((l) => l.text),
    quality: script.quality,
    anchor,
    faceRefs,
    costumes: Object.keys(costumes).length ? costumes : undefined,
    portrait: portraitScene(shot) && (!people.length || shot.portrait) ? true : undefined,
    speakers: (separate ? [] : shot.lines).map(({ who }) => {
      const ref = refs.get(who);
      const sample=track?.samples?.find(s=>s.who===who)?.audio;
      return { who, voices: sample ? [sample] : ref?.voice ? [ref.voice, ...ref.samples ?? []] : [] };
    }),
    generate: { seed, images, voices, steps: !attempt && (images.length || voices.length || drive) ? 18 : 32,
      ...(drive ? { dialogueAudio:drive } : { duration: shot.seconds }) },
    people, props,
  });
  return { request };
}
