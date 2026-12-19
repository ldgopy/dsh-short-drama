import { corrupted, hash } from "./content.ts";
import type { Request, Scene, Story } from "./contract.ts";
import { capture, selectPortraits, source, type Take } from "./edit.ts";
import { enqueue } from "./jobs.ts";
import { asset } from "./media.ts";
import { writePlan, type CastingItem, type Series } from "./plans.ts";
import { episode, shotSpec, unique } from "./spec.ts";
import { makeShot, type Reference } from "./story.ts";
import { parameters } from "./h3.ts";
import { gallery } from "./preview.ts";

export function selectedCasting(series: Series, selected: Story[]) {
  const visible = new Set(selected.flatMap((s) => s.shots.flatMap((shot) => shot.people)));
  return (series.casting ?? []).filter((c) => visible.has(c.who));
}

async function importedPortrait(item: CastingItem, series: Series) {
  const { id, kind } = item.source!;
  const { analyzeFrames, referenceFace } = await import("./vision.ts");
  if (kind === "image") {
    const face = await referenceFace(id);
    if (!face) throw Error(item.who + " 导入图需恰好一张清晰人脸，请更换图片后重新规划");
    return { picture: id, locked: true, angles: { [face.angle]: id } };
  }
  const file = asset(id, "video").file;
  const report = await analyzeFrames(file, shotSpec.parse({ id: "portrait", asset: id, quality: series.script.quality, portrait: true }));
  if (report.frames.some((f) => f.faceCount > 1 || f.portraitScore === 0))
    throw Error(item.who + " 导入视频出现多人或身份不稳定，请使用单人短片重新规划");
  const ref = await selectPortraits(file, report);
  if (!ref.picture) throw Error(item.who + " 导入视频未提取到清晰人脸，请更换素材后重新规划");
  return ref;
}

export function auditionShot(series: Series, who: string, revision: number, look?: string) {
  const scene: Scene = {
    seconds: 6, people: [who], objects: [], portrait: true,
    visual: "单人半身正面近景，柔和均匀的自然光，纯色背景，固定镜头。先正视镜头自然说话，再缓慢向左、向右微转头，五官清晰，头发不遮脸，不切镜",
    lines: [{ who, text: "今天的天气很好，我们出去走走吧。" }],
  };
  const story: Story = { number: 1, title: "定妆", shots: [scene] };
  const refs = new Map<string, Reference>();
  if (look) refs.set(who, { lookOverride: look });
  const { request } = makeShot(series.script, story, 0, 0, refs);
  request.generate!.seed = parseInt(hash(["studio", request.prompt, revision]).slice(0, 7), 16);
  return { request, scene, refs };
}

async function audition(id: string, series: Series, item: CastingItem, wait: (jobId: number, label: string) => Promise<unknown>, allowed: Set<string>) {
  const { who, revision, look } = item;
  const { request, scene, refs } = auditionShot(series, who, revision, look);
  if (!item.current) {
    const name = "studio" + id + "R" + series.script.cast.findIndex((p) => p.name === who);
    const reuseOnly = !allowed.has(hash(parameters(request)));
    const job = await enqueue(episode.parse({ name, shots: [request], mode: "review" }), { reuseOnly });
    item.current = job.jobId;
    item.videoRequests[job.queued ? "queued" : "reused"]++;
    writePlan(id, series);
  }
  await wait(item.current, series.phase);
  const { report } = source(item.current);
  const take: Take = { jobId: item.current, keep: [[0, scene.seconds]], problems: [], edits: [], cost: 0 };
  await capture(scene, take, refs, series.script);
  const ref = refs.get(who) ?? {};
  if (!ref.picture) take.problems.push("未提取到清晰人脸，请单独重拍该角色或改用导入");
  item.problems = [...new Set([...report.flags, ...take.problems])];
  item.jobId = item.current;
  delete item.current;
  return ref;
}

export function canApprove(item: CastingItem) {
  return Boolean(item.candidate && (item.candidate.picture || (!item.studio && !item.source)));
}

// 预检和执行共用同一次定妆选择规则，不修改计划。
export function castingSelection(items: CastingItem[], input: Request) {
  const redo = input.redoCasting;
  const approvals = input.approveCasting ?? [];
  unique(approvals, (v) => v);
  const approved = approvals.map((key) => {
    const item = items.find((c) => c.previewId === key);
    if (!item || !canApprove(item)) throw Error("预览已失效、未选中对应集或定妆未通过，请核对 dramaStatus");
    return item;
  }).filter((c) => !c.approved);
  const pending = items.filter((c) => !c.approved && !approved.includes(c));
  const retake = redo && pending.find((c) => c.previewId === redo.previewId);
  if (redo) {
    if (!retake?.studio || input.approveCasting || input.attach || input.replaceLost)
      throw Error("仅可单独重拍尚未确认的当前独立定妆预览");
    if (redo.look && (corrupted(redo.look) || /<(Picture|Audio|Video)\s*\d+>/i.test(redo.look))) throw Error("请清理定妆描述");
  }
  return { approved, retake, pending: retake ? [retake] : pending };
}

// 将预览和已生效的角色分开持久化。未确认的素材不会出现在演员库和续拍计划中。
export async function prepareCasting(id: string, series: Series, items: CastingItem[], input: Request,
  wait: (jobId: number, label: string) => Promise<unknown>, allowed = new Set<string>()) {
  const refs = new Map(series.refs);
  const { approved, retake, pending } = castingSelection(items, input);
  const redo = input.redoCasting;
  if (redo && retake) {
    const item = retake;
    item.revision++;
    item.look = redo.look ?? item.look;
    delete item.candidate;
    delete item.jobId;
    delete item.previewId;
    delete item.problems;
    delete series.gallery;
    writePlan(id, series);
  }
  if (input.approveCasting) {
    for (const item of approved) {
      refs.set(item.who, item.candidate!);
      item.approved = true;
    }
    series.refs = [...refs];
    writePlan(id, series);
    // 单纯确认操作不会顺带发起其他角色的试镜。
    pending.length = 0;
  }
  // 先验证本地导入，以免付费试镜后才发现输入素材不可用。
  pending.sort((a, b) => Number(a.studio) - Number(b.studio));
  for (const item of pending) {
    if (item.previewId) continue;
    series.phase = (item.studio ? "独立定妆 " : "导入素材 ") + item.who;
    writePlan(id, series);
    const candidate: Reference = item.studio ? await audition(id, series, item, wait, allowed)
      : item.source ? await importedPortrait(item, series) : { ...refs.get(item.who) };
    if (item.outfits.length) candidate.outfits = [
      ...item.outfits, ...(candidate.outfits?.filter((o) => !item.outfits.some((c) => c.name === o.name)) ?? []),
    ];
    item.candidate = candidate;
    item.previewId = "p" + hash([id, item.who, item.revision, candidate]).slice(0, 24);
    writePlan(id, series);
  }
  const waiting = items.filter((c) => !c.approved);
  if (items.length && (input.approveCasting || pending.length)) {
    series.gallery = gallery(id, series.script.title, series.casting ?? []);
  }
  if (!waiting.length && input.stage !== "casting" && !redo) return;
  series.phase = waiting.length ? "定妆待确认" : "定妆阶段已完成，尚未拍摄正片";
  return { planId: id, phase: series.phase, pending: waiting.map((c) => c.who) };
}
