import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { hash } from "./content.ts";
import { data, db } from "./storage.ts";
import { plan, type Script, type Scene } from "./contract.ts";
import { portraitScene, shootOrder, splitTurns, validate, type Reference } from "./story.ts";
import { prepareSound, type Soundtrack } from "./soundtrack.ts";
import type { Take } from "./edit.ts";
import { importAsset } from "./imports.ts";
import { asset } from "./media.ts";

export type Counts = { queued: number; reused: number; replacements?: number };
export type CastingItem = {
  who: string;
  studio: boolean;
  source?: Awaited<ReturnType<typeof importAsset>>;
  outfits: NonNullable<Reference["outfits"]>;
  revision: number;
  look?: string;
  current?: number;
  jobId?: number;
  videoRequests: Counts;
  candidate?: Reference;
  previewId?: string;
  problems?: string[];
  approved?: boolean;
};

export type Progress = {
  takes: Take[];
  attempts: Take[];
  order?: number[];
  pendingJobs?: Record<number, number>; // 已提前提交的首拍，按播放镜号保存，轮到该镜再选片
  videoRequests?: Counts;
  current?: number;
  exportJob?: number;
  video?: string;
  duration?: number;
  review?: string[];
};
type RevisionText = Pick<Scene, "visual" | "seconds" | "lines">;
export type Series = {
  sound?: Record<number,Soundtrack>;
  script: Script;
  revision?: { changes: { shot: number; before: RevisionText; after: RevisionText; trimStart?: number; trimEnd?: number }[];
    parent: string; episode: number; requested: number[]; remake: number[]; retained: number[];
    continuity: number[]; review: { episode: number; shots: number[]; shared: string[] }[] };
  refs: [string, Reference][];
  casting?: CastingItem[];
  gallery?: string;
  episodes: Record<string, Progress>;
  phase: string;
  error?: string;
};

export function readPlan(id: string): Series {
  const row = db.prepare("select state from dramaPlans where id=?").get(id);
  if (!row) throw Error("当前视频服务下找不到计划 " + id + "，请检查计划号和视频服务配置");
  const series: Series = JSON.parse(String(row.state));
  // 旧记录未注明预算时不可套用新建计划的补拍上限。
  series.script.retakes ??= 0;
  series.script = plan.parse(series.script);
  // A voice selected during casting before the first take supersedes a system fallback.
  if (series.sound && !Object.keys(series.episodes).length) {
    const voices=new Map(series.refs);
    for (const e of series.script.episodes) e.shots.forEach((scene,i)=>{
      const track=series.sound?.[e.number]?.shots[i];
      if (track?.mode==="drive" && !scene.dialogueAudio && !scene.strictTiming && (!scene.audioMode || scene.audioMode==="auto")
        && scene.lines.every(l=>voices.get(l.who)?.voice && !series.script.cast.find(c=>c.name===l.who)?.speechVoice)) series.sound![e.number].shots[i]={mode:"native",composition:track.composition,effects:track.effects};
    });
  }
  return series;
}
export function writePlan(id: string, series: Series) {
  db.prepare("update dramaPlans set state=? where id=?").run(JSON.stringify(series), id);
}

export function playback(p: Progress) {
  const order = p.order;
  return order ? p.takes.map((take, i) => ({ take, index: order[i] })).sort((a, b) => a.index - b.index) :
    p.takes.map((take, index) => ({ take, index }));
}

export async function save(script: Script) {
  script.episodes.sort((a, b) => a.number - b.number);
  const notes = [...validate(script,true),...splitTurns(script),...validate(script)];
  const prior = script.continueFrom ? readPlan(script.continueFrom) : undefined;
  script.quality ??= "light";
  const library = new Map(prior?.refs.filter(([name]) =>
    [script.cast, script.objects].some((list, i) => list.some((r) => r.name === name) &&
      [prior.script.cast, prior.script.objects][i].some((r) => r.name === name))));
  const visible = new Set(script.episodes.flatMap((story) => story.shots.flatMap((s) => s.people)));
  const casting: CastingItem[] = [];
  for (const person of script.cast) {
    const who = person.name;
    if (person.actorId) {
      const [id, index] = person.actorId.split("_");
      const project = readPlan(id);
      const actor = project.script.cast[Number(index) - 1];
      const ref = actor && new Map(project.refs).get(actor.name);
      if ((!ref?.picture && (!ref?.voice || visible.has(who))) || (project.script.videoProvider && project.script.videoProvider !== script.videoProvider))
        throw Error("同一视频服务中找不到已确认演员 " + person.actorId);
      if (ref.picture) asset(ref.picture, "image");
      if (ref.voice) asset(ref.voice, "audio");
      library.set(who, { ...ref, locked: true, lookOverride: undefined });
    }
    if (person.source) library.delete(who);
    const missing = visible.has(who) && !library.get(who)?.picture && !person.source;
    if (script.casting === "reuse" && missing) throw Error(who + " 缺少人像，请导入素材、指定 actorId 或使用已有定妆的续拍计划");
    const studio = script.casting === "studio" && missing;
    const outfits = [];
    for (const o of person.outfits ?? []) if (o.image)
      outfits.push({ name: o.name, look: o.look, image: (await importAsset(o.image, true)).id });
    if (studio || person.source || outfits.length) casting.push({
      who, studio, outfits, source: person.source ? await importAsset(person.source) : undefined,
      revision: 0, videoRequests: { queued: 0, reused: 0 },
    });
  }
  for (const prop of script.objects) if (prop.image)
    library.set(prop.name, { picture: (await importAsset(prop.image, true)).id, locked: true });
  const refs = [...library];
  const sound:Record<number,Soundtrack> = {};
  for (const e of script.episodes) {
    const pack = sound[e.number] = await prepareSound(script,e,library);
    pack.shots.forEach((s,i)=>{ if(s.note) notes.push("第"+e.number+"集第"+(i+1)+"镜 "+s.note); });
  }
  const frozen = Object.values(sound).some(p=>p.music||p.ambience||p.shots.some(t=>t.speech||t.composition||t.effects?.length));
  const planId = (script.backend === "cloud" ? "c" : "l") +
    hash([script, refs, process.env.DRAMA_INSTANCE, ...(frozen?[sound]:[]), ...casting]).slice(0, 24);
  const series: Series = { script, refs, casting, sound, episodes: {}, phase: "已规划" };
  const studio = casting.filter((c) => c.studio).map((c) => c.who);
  const expected = new Map(library);
  for (const c of casting) if (c.studio || c.source) expected.set(c.who, { picture: "planned" });
  const episodes = script.episodes.map((s) => {
    const order = shootOrder(script, s, expected);
    for (const index of order) {
      const shot = s.shots[index];
      if (portraitScene(shot)) expected.set(shot.people[0], { picture: "planned" });
      if (!shot.people.length && shot.objects.length === 1) expected.set(shot.objects[0], { picture: "planned" });
      for (const who of shot.people) if (!expected.get(who)?.picture)
        notes.push("第" + s.number + "集第" + (index + 1) + "镜 " + who + " 缺少可提前拍的单人近景，可选择导入或独立定妆");
    }
    return {
      number: s.number, title: s.title, shots: s.shots.length, shootOrder: order.map((i) => i + 1),
      secondsBeforeEditing: 2 + s.shots.reduce((sum, shot) => sum + shot.seconds, 0),
      maxVideoRequests: s.shots.length * (1 + script.retakes),
    };
  });
  db.prepare("insert or ignore into dramaPlans values (?,?)").run(planId, JSON.stringify(series));
  return {
    planId, title: script.title, backend: script.backend, videoProvider: script.videoProvider, videoModel: script.videoModel,
    quality: script.quality, retakes: script.retakes, inherited: refs.map(([name]) => name),
    casting: { mode: script.casting ?? "auto", studio, seconds: studio.length * 6,
      maxVideoRequests: studio.length, requiresApproval: casting.map((c) => c.who) },
    maxVideoRequests: studio.length + episodes.reduce((sum, e) => sum + e.maxVideoRequests, 0),
    episodes,
    notes, submitted: false,
  };
}

// 任务锁由单独的 SQLite 连接持有，退出自动释放，不阻塞渲染进程写入制作库。
export function lockPlan(id: string) {
  const file = new DatabaseSync(join(data, id + ".sqlite"));
  try {
    file.exec("begin immediate");
    return file;
  } catch (err) {
    file.close();
    if (!String(err).includes("locked")) throw err;
  }
}
