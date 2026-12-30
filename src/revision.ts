import { existsSync } from "node:fs";
import { hash } from "./content.ts";
import type { Preflight, Scene, Script } from "./contract.ts";
import { sourceTask } from "./jobStore.ts";
import { playback, type Series } from "./plans.ts";
import { unique, type Span } from "./spec.ts";
import { db } from "./storage.ts";
import { validate } from "./story.ts";
import { prepareSound } from "./soundtrack.ts";

export function selectStories(script: Script, numbers?: number[]) {
  const selected = script.episodes.filter((e) => !numbers || numbers.includes(e.number));
  if (numbers && selected.length !== numbers.length) throw Error("集号重复或不存在");
  return selected;
}

function assets(scene: Scene) {
  return [...scene.people, ...scene.objects, ...scene.lines.map((line) => line.who)];
}

// 用户看到的是剪过的镜头。跨越闪帧等已剪除区间时只数实际入剪的帧，不能把删掉的部分接回来。
export function trimTake(keep: Span[], head = 0, tail = 0): Span[] {
  const spans = keep.map(([a, b]) => [Math.round(a * 24), Math.round(b * 24)]);
  const from = Math.round(head * 24);
  const to = spans.reduce((n, [a, b]) => n + b - a, 0) - Math.round(tail * 24);
  if (to <= from) throw Error("剪掉的时长过长，至少保留一帧");
  let offset = 0;
  const result: Span[] = [];
  for (const [a, b] of spans) {
    const start = Math.max(a, a + from - offset);
    const end = Math.min(b, a + to - offset);
    if (end > start) result.push([start / 24, end / 24]);
    offset += b - a;
  }
  return result;
}

// 返工只创建子计划。冻结各镜最终选中的任务和剪辑区间，不依赖后续缓存命中。
export async function fork(parent: string, original: Series, change: NonNullable<Preflight["revision"]>) {
  const episode = change.episode;
  const before = original.script.episodes.find((e) => e.number === episode);
  const progress = original.episodes[episode];
  if (!before || !progress?.video || !progress.exportJob || !existsSync(progress.video) ||
      progress.takes.length !== before.shots.length) throw Error("返工要求该集已完整导出，请先检查原计划");
  unique(change.shots, (v) => v.shot);
  const story = structuredClone(before);
  const trims = new Map<number, { trimStart?: number; trimEnd?: number }>();
  for (const { shot, trimStart, trimEnd, ...edits } of change.shots) {
    if (!story.shots[shot - 1]) throw Error("返工镜号不存在 " + shot);
    if (trimStart || trimEnd) {
      if (Object.keys(edits).length || change.cascade) throw Error("同一镜头的本地裁剪不能与重拍或接戏扩拍混用");
      trims.set(shot, { trimStart, trimEnd });
    }
    const scene = story.shots[shot - 1];
    if ((edits.lines || edits.audioMode==="native") && !edits.dialogueAudio) {
      delete scene.dialogueAudio;
      if (edits.audioMode==="native" || !edits.lines?.length) delete scene.strictTiming;
      if (edits.lines && !edits.lines.length && !edits.audioMode) delete scene.audioMode;
    }
    if (edits.people && !edits.composition) delete scene.composition;
    Object.assign(scene, edits);
    if (edits.people && !edits.outfits && scene.outfits)
      scene.outfits = scene.outfits.filter((o) => scene.people.includes(o.who));
  }
  const script = { ...original.script, episodes: [story], retakes: trims.size === change.shots.length ? 0 : change.retakes ?? 1 };
  validate(script);
  const track=await prepareSound(script,story,new Map(original.refs),original.sound?.[episode],change.shots);
  const remix=new Set<number>();
  for(const {shot,...edits} of change.shots){
    const keys=Object.keys(edits);
    if(!keys.length || !keys.every(k=>["effects","lines","dialogueAudio","audioMode"].includes(k)))continue;
    if(keys.every(k=>k==="effects") ||
        (original.sound?.[episode]?.shots[shot-1]?.mode==="narration" && track.shots[shot-1].mode==="narration")){
      remix.add(shot);
    }
  }
  const requested = change.shots.map((v) => v.shot).sort((a, b) => a - b);
  const reshoots = requested.filter((n) => !trims.has(n) && !remix.has(n));
  if(!reshoots.length)script.retakes=0;
  const chain = new Set(reshoots);
  const continuity: number[] = [];
  for (const [i, scene] of story.shots.entries()) {
    if (scene.followPrevious && chain.has(i) && !chain.has(i + 1)) {
      chain.add(i + 1);
      continuity.push(i + 1);
    }
  }
  const remake = change.cascade ? [...chain].sort((a, b) => a - b) : reshoots;
  const touched = new Set(remake.flatMap((n) => [...assets(before.shots[n - 1]), ...assets(story.shots[n - 1])]));
  const review = original.script.episodes.flatMap((e) => {
    const shared = new Set<string>();
    const shots = e.shots.flatMap((s, i) => {
      if (e.number === episode && remake.includes(i + 1)) return [];
      const names = assets(s).filter((n) => touched.has(n));
      for (const name of names) shared.add(name);
      return names.length ? [i + 1] : [];
    });
    return shots.length ? [{ episode: e.number, shots, shared: [...shared] }] : [];
  });
  const frozen = structuredClone(playback(progress).filter(({ index }) => !remake.includes(index + 1)));
  for (const { take, index } of frozen) {
    sourceTask(take.jobId, "shot" + (index + 1));
    if(remix.has(index+1)){
      const s=track.shots[index];
      if(s.mode==="narration" && s.cues?.some(c=>!take.keep.some(([a,b])=>a<=c.start+.02 && b>=c.end-.02)))
        throw Error("新旁白超出第"+(index+1)+"镜已保留的画面范围，请缩短旁白或同步修改画面时长");
      take.edits.push("沿用画面，本地重新混音");
    }
    const trim = trims.get(index + 1);
    if (trim) {
      take.keep = trimTake(take.keep, trim.trimStart, trim.trimEnd);
      take.edits.push("按要求剪去开头 " + (trim.trimStart ?? 0) + " 秒、结尾 " + (trim.trimEnd ?? 0) + " 秒");
    }
  }
  const retained = frozen.map(({ index }) => index + 1);
  const text = ({ visual, seconds, lines }: Scene) => ({ visual, seconds, lines });
  const changes = requested.map((shot) => ({ shot, before: text(before.shots[shot - 1]), after: text(story.shots[shot - 1]), ...trims.get(shot) }));
  const revision = { parent, episode, requested, remake, retained, continuity, review, changes };
  const derived: Series = {
    script, revision, refs: original.refs, phase: "返工已规划",
    sound:{ [episode]:track },
    episodes: { [episode]: {
      order: [...retained, ...remake].map((n) => n - 1),
      takes: frozen.map(({ take }) => take), attempts: [],
      videoRequests: { queued: 0, reused: retained.length },
    } },
  };
  const planId = parent[0] + hash(["revision1", progress.exportJob, derived]).slice(0, 24);
  db.prepare("insert or ignore into dramaPlans values (?,?)").run(planId, JSON.stringify(derived));
  return planId;
}
