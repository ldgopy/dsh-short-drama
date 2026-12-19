import { existsSync } from "node:fs";
import { hash } from "./content.ts";
import type { Preflight, Scene, Script } from "./contract.ts";
import { sourceTask } from "./jobs.ts";
import { playback, type Series } from "./plans.ts";
import { unique } from "./spec.ts";
import { db } from "./storage.ts";
import { validate } from "./story.ts";

export function selectStories(script: Script, numbers?: number[]) {
  const selected = script.episodes.filter((e) => !numbers || numbers.includes(e.number));
  if (numbers && selected.length !== numbers.length) throw Error("集号重复或不存在");
  return selected;
}

function assets(scene: Scene) {
  return [...scene.people, ...scene.objects, ...scene.lines.map((line) => line.who)];
}

// 返工只创建子计划。冻结各镜最终选中的任务和剪辑区间，不依赖后续缓存命中。
export function fork(parent: string, original: Series, change: NonNullable<Preflight["revision"]>) {
  const episode = change.episode;
  const before = original.script.episodes.find((e) => e.number === episode);
  const progress = original.episodes[episode];
  if (!before || !progress?.video || !progress.exportJob || !existsSync(progress.video) ||
      progress.takes.length !== before.shots.length) throw Error("返工要求该集已完整导出，请先检查原计划");
  unique(change.shots, (v) => v.shot);
  const story = structuredClone(before);
  for (const { shot, ...edits } of change.shots) {
    if (!story.shots[shot - 1]) throw Error("返工镜号不存在 " + shot);
    Object.assign(story.shots[shot - 1], edits);
  }
  const script = { ...original.script, episodes: [story], retakes: change.retakes ?? 0 };
  validate(script);
  const requested = change.shots.map((v) => v.shot).sort((a, b) => a - b);
  const chain = new Set(requested);
  const continuity: number[] = [];
  for (const [i, scene] of story.shots.entries()) {
    if (scene.followPrevious && chain.has(i) && !chain.has(i + 1)) {
      chain.add(i + 1);
      continuity.push(i + 1);
    }
  }
  const remake = change.cascade ? [...chain].sort((a, b) => a - b) : requested;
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
  const frozen = playback(progress).filter(({ index }) => !remake.includes(index + 1));
  for (const { take, index } of frozen) sourceTask(take.jobId, "shot" + (index + 1));
  const retained = frozen.map(({ index }) => index + 1);
  const text = ({ visual, seconds, lines }: Scene) => ({ visual, seconds, lines });
  const changes = requested.map((shot) => ({ shot, before: text(before.shots[shot - 1]), after: text(story.shots[shot - 1]) }));
  const revision = { parent, episode, requested, remake, retained, continuity, review, changes };
  const derived: Series = {
    script, revision, refs: original.refs, phase: "返工已规划",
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
