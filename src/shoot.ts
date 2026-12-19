import { hash } from "./content.ts";
import { db } from "./storage.ts";
import { host, parameters } from "./h3.ts";
import type { Episode } from "./spec.ts";
import type { Story, Script } from "./contract.ts";
import type { Series, Progress } from "./plans.ts";
import { makeShot, shootOrder, type Library } from "./story.ts";

// 旧计划已提交的镜头按原始顺序恢复，预检与执行必须使用同一镜号。
export function orderFor(script: Script, story: Story, refs: Library, p?: Progress) {
  return p?.order ?? (p?.current || p?.attempts.length || p?.takes.length
    ? story.shots.map((_, i) => i) : shootOrder(script, story, refs));
}

// 老版用计划号派生随机种子。仅在完整生成请求的哈希命中时沿用，包含原参考素材和补拍序号。
function matchRequest(shot: Episode["shots"][number], number: number, index: number, attempt: number) {
  const request = parameters(shot);
  const find = db.prepare("select 1 from shots where key=?");
  if (find.get(hash([host, request]))) return true;
  for (const { id } of db.prepare("select id from dramaPlans").iterate()) {
    const seed = parseInt(hash([id, number, index, attempt]).slice(0, 7), 16);
    if (!find.get(hash([host, { ...request, seed }]))) continue;
    shot.generate!.seed = seed;
    return true;
  }
  return false;
}

export function prepareShot(id: string, series: Series, story: Story, index: number, attempt: number, refs: Library, anchor?: string) {
  const { request: shot, legacyPrompt } = makeShot(series.script, story, index, attempt, refs, anchor);
  if (series.revision) {
    shot.generate!.seed = parseInt(hash(["remake", id, story.number, index, attempt]).slice(0, 7), 16);
  } else if (!matchRequest(shot, story.number, index, attempt) && shot.prompt !== legacyPrompt) {
    const prior = { ...shot, prompt: legacyPrompt };
    if (matchRequest(prior, story.number, index, attempt)) shot.prompt = legacyPrompt;
  }
  return shot;
}

export function cached(shot: Episode["shots"][number]) {
  return !!db.prepare("select 1 from shots where key=?").get(hash([host, parameters(shot)]));
}
