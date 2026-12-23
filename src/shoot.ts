import { hash } from "./content.ts";
import { db } from "./storage.ts";
import { host, parameters } from "./h3.ts";
import type { Episode } from "./spec.ts";
import type { Story, Script } from "./contract.ts";
import type { Series, Progress } from "./plans.ts";
import { makeShot, portraitScene, shootOrder, type Library } from "./story.ts";
import type { Soundtrack } from "./soundtrack.ts";

export function concurrency() {
  return Math.max(1, Math.min(4, parseInt(process.env.H3_CONCURRENCY ?? "2", 10) || 1));
}

// 与 capture 的写入规则对应。跨过等待中的镜头时，也必须尊重该镜将来可能产生的参考。
export function independentShots(story: Story, order: number[], completed: number, refs: Library, sound?:Soundtrack) {
  const pictures = new Set<string>();
  const voices = new Set<string>();
  const ready: number[] = [];
  for (const i of order.slice(completed)) {
    const scene = story.shots[i];
    const prepared = sound?.shots[i]?.speech;
    if (i !== order[completed] && !scene.followPrevious &&
        ![...scene.people, ...scene.objects].some((name) => pictures.has(name)) &&
        (prepared || !scene.lines.some((line) => voices.has(line.who)))) ready.push(i);
    if (portraitScene(scene)) pictures.add(scene.people[0]);
    if (!scene.people.length && scene.objects.length === 1 && !refs.get(scene.objects[0])?.picture)
      pictures.add(scene.objects[0]);
    // 后续样本只参与本地声纹比对，已锁定的主音色不会被覆盖。
    if (sound?.shots[i]?.mode!=="narration") for (const { who } of scene.lines) if (!refs.get(who)?.voice) voices.add(who);
  }
  return ready;
}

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
  const p=series.episodes[story.number];
  const prev=attempt && p?.order?.[p.takes.length]===index ? p.attempts[attempt-1] : undefined;
  const problems=prev?.problems.join(" ") ?? "";
  const track=series.sound?.[story.number]?.shots[index];
  const repair = /口型|发言|同框/.test(problems) ? (story.shots[index].people.length===2 ?
    "Hold both faces in view. Only the current speaker moves their lips. Keep positions fixed." :
    "Keep the speaker's face in view, articulate each word precisely and keep the mouth still in pauses.") :
    /字幕|文字/.test(problems) ? "Clean photographic image. Keep the entire frame free of letters, subtitles and symbols." :
    /漂移|台词|声音|语音|混读|无声/.test(problems) ? "Keep every word and breath at its recorded time. Only pronounce dialogue tags, in order and once." : undefined;
  // Only use approved on-camera speech as a native performance voice reference.
  // Local narration and sound effects must never be uploaded.
  const library=new Map(refs);
  if(track?.mode==="native")for(const {who} of story.shots[index].lines){
    if(library.get(who)?.voice)continue;
    const voice=series.sound?.[story.number]?.shots.flatMap(s=>s?.mode==="drive" && s.voices?.[0]!=="本机录音"?s.samples??[]:[])
      .find(s=>s.who===who)?.audio;
    if(voice)library.set(who,{...library.get(who),voice});
  }
  const { request: shot } = makeShot(series.script, story, index, attempt, library, anchor,
    track && prev?.groupFrame && !track.composition ? {...track,composition:prev.groupFrame} : track,repair);
  if (series.revision) {
    shot.generate!.seed = parseInt(hash(["remake", id, story.number, index, attempt]).slice(0, 7), 16);
  } else matchRequest(shot, story.number, index, attempt);
  return shot;
}

export function cached(shot: Episode["shots"][number]) {
  return !!db.prepare("select 1 from shots where key=?").get(hash([host, parameters(shot)]));
}
