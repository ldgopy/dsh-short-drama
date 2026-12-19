import { join } from "node:path";
import { auditionShot, castingSelection, selectedCasting } from "./casting.ts";
import { hash } from "./content.ts";
import { produce, type Preflight, type Request } from "./contract.ts";
import { previousFrame } from "./edit.ts";
import { host, parameters } from "./h3.ts";
import { getJob } from "./jobs.ts";
import { writeAtomic } from "./media.ts";
import { lockPlan, playback, readPlan, type Series } from "./plans.ts";
import { escape, url } from "./preview.ts";
import { fork, selectStories } from "./revision.ts";
import { cached, orderFor, prepareShot } from "./shoot.ts";
import type { Shot } from "./spec.ts";
import { output } from "./storage.ts";
import type { Library } from "./story.ts";

type Row = {
  episode?: number; shot?: number; reason: string; seconds: number; visual: string;
  maxVideoRequests: number; jobId?: number; pending?: string[];
  references?: { type: string; label: string; file: string }[];
  requests?: { attempt: number; seed: number; prompt: string; cached: boolean }[];
};

function describe(shot: Shot, refs: Library) {
  const g = shot.generate!;
  const ids = [...g.images, ...(g.dialogueAudio ? [g.dialogueAudio] : g.voices)];
  const names = new Map<string, string[]>();
  function label(id: string | undefined, text: string) {
    if (id) names.set(id, [...names.get(id) ?? [], text]);
  }
  for (const [name, ref] of refs) {
    label(ref.picture, name);
    label(ref.voice, name + " · 音色");
    label(ref.angles?.front, name + " · 正面");
    label(ref.angles?.left, name + " · 左侧");
    label(ref.angles?.right, name + " · 右侧");
    for (const o of ref.outfits ?? []) label(o.image, name + " · " + o.name);
  }
  label(shot.anchor, "上镜末帧");
  return parameters(shot).conditions.map(({ type, uri }, i) => ({
    type, file: uri, label: names.get(ids[i])?.join(" / ") ?? ids[i],
  }));
}

// 同一计划锁内重算完整请求。仅允许清单中的请求，已经存在的缓存可以无提交复用。
export async function checklist(series: Series, input: Request) {
  const { confirmation: _, ...scope } = produce.parse(input);
  const { script } = series;
  const model = process.env.DRAMA_VIDEO_MODEL;
  if (!model || !host || (script.videoModel && script.videoModel !== model)) throw Error("请恢复原视频服务和模型");
  const selected = selectStories(script, scope.episodes);
  const items = selectedCasting(series, selected);
  const refs = new Map(series.refs);
  const rows: Row[] = [];
  const allowed = new Set<string>();
  const { redoCasting: redo, approveCasting: approvals, replaceLost, attach } = scope;
  if ((attach && replaceLost) || ((attach || replaceLost) && (redo || approvals))) throw Error("请单独预检恢复操作");
  const recover = attach ?? replaceLost;
  if (recover && !items.some((i) => i.current === recover.jobId) &&
      !(scope.stage !== "casting" && selected.some((s) => series.episodes[s.number]?.current === recover.jobId)))
    throw Error("只能恢复所选范围内的当前任务");
  const { approved, pending } = castingSelection(items, scope);
  for (const item of approved) refs.set(item.who, item.candidate!);
  function add(row: Omit<Row, "maxVideoRequests">, shots: Shot[], offset = 0, replacement = false) {
    const requests = shots.map((s, i) => {
      const p = parameters(s);
      const reuse = !replacement && cached(s);
      if (!reuse) allowed.add(hash(p));
      return { attempt: offset + i + 1, seed: p.seed, prompt: p.prompt, cached: reuse };
    });
    rows.push({ ...row, references: shots.length ? describe(shots[0], refs) : [], requests,
      maxVideoRequests: requests.filter((r) => !r.cached).length });
  }
  if (replaceLost) {
    const shot = getJob(replaceLost.jobId).plan.shots[0];
    const episode = selected.find((s) => series.episodes[s.number]?.current === replaceLost.jobId)?.number;
    add({ reason: "已丢失任务，重新提交一次", visual: shot.id, jobId: replaceLost.jobId, episode,
      seconds: shot.generate!.duration! }, [shot], 0, true);
  }
  for (const item of pending) {
    const shoot = item.studio && !approvals && (!item.previewId || redo) && !item.current;
    const candidate = shoot && auditionShot(series, item.who, item.revision + Number(!!redo), redo?.look ?? item.look);
    add({ reason: candidate ? (redo ? "重拍定妆" : "独立定妆") : item.current ? "恢复试镜" : "导入或待确认",
      seconds: candidate || item.current ? 6 : 0, visual: item.who, jobId: item.current },
      candidate ? [candidate.request] : []);
  }
  const filming = !pending.length && !redo && scope.stage !== "casting";
  if (filming) for (const story of selected) {
    const episode = story.number;
    const p = series.episodes[episode];
    const kept = new Map(p && playback(p).map(({ index, take }) => [index, take]));
    const order = orderFor(script, story, refs, p);
    for (const [i, scene] of story.shots.entries()) {
      const base = { episode, shot: i + 1, seconds: scene.seconds, visual: scene.visual };
      const take = kept.get(i);
      if (take) {
        add({ ...base, reason: "保留", jobId: take.jobId }, []);
        continue;
      }
      const next = order[kept.size] === i;
      const attempts = next && p ? p.attempts : [];
      const current = next ? p?.current : undefined;
      const offset = attempts.length + Number(!!current);
      const previous = kept.get(i - 1);
      const anchor = scene.followPrevious && previous ? await previousFrame(previous) : undefined;
      const shots: Shot[] = [];
      if (attempts.every((a) => a.retake ?? a.cost > 0)) {
        for (let n = offset; n <= script.retakes; n++)
          shots.push(prepareShot(scope.planId, series, story, i, n, refs, anchor));
      }
      const missing = [...scene.people, ...scene.objects].filter((name) => !refs.get(name)?.picture);
      const voices = [...new Set(scene.lines.map((l) => l.who))].filter((name) => !refs.get(name)?.voice);
      add({ ...base, jobId: current, reason: current ? "恢复，清单仅计后续补拍" : series.revision ? "返工" : "正片",
        pending: [...missing.map((n) => n + " 暂无图片"), ...voices.map((n) => n + " 暂无音色样本"),
          ...(scene.followPrevious && !anchor ? ["上镜末帧未就绪"] : [])] }, shots, offset);
    }
  }
  const episodes = filming ? selected.map(({ number }) => {
    const group = rows.filter((r) => r.episode === number);
    return { number, retained: group.filter((r) => r.reason === "保留").map((r) => r.shot),
      pending: group.flatMap((r) => r.shot && r.reason !== "保留" ? [r.shot] : []),
      maxVideoRequests: group.reduce((sum, r) => sum + r.maxVideoRequests, 0) };
  }) : [];
  const confirmation = "ok" + hash(["shoot1", host, model, scope, series, rows, [...allowed]]).slice(0, 32);
  const maxVideoRequests = rows.reduce((sum, r) => sum + r.maxVideoRequests, 0);
  const maxVideoSeconds = rows.reduce((sum, r) => sum + r.maxVideoRequests * r.seconds, 0);
  return { allowed, rows, report: {
    planId: scope.planId, videoProvider: script.videoProvider, videoModel: model, backend: script.backend,
    stage: filming ? "produce" : "casting", maxVideoRequests, maxVideoSeconds, submitted: false,
    episodes, revision: series.revision, confirmation, produceArgs: { ...scope, confirmation },
    note: "上限只计本轮新增视频生成，含可能的自动补拍，不代表金额。命中缓存不新增。新参考改变请求时，提交前会暂停并要求再次预检。",
  } };
}

function sheet(title: string, { rows, report }: Awaited<ReturnType<typeof checklist>>) {
  const file = join(output, "preflight-" + report.confirmation + ".html");
  const revision = report.revision;
  const differences = revision?.changes.map(({ shot, before, after }) => {
    function line(scene: typeof before) {
      const lines = scene.lines.map((l) => l.who + "「" + l.text + "」").join(" ") || "无对白";
      return escape(scene.seconds + " 秒 · " + scene.visual + " · " + lines);
    }
    return "<h3>第 " + shot + " 镜</h3><p>原稿　" + line(before) + "</p><p>本次　" + line(after) + "</p>";
  });
  const cards = rows.map((row) => {
    const figures = row.references?.map((ref, i) => {
      const path = url(ref.file);
      return `<figure>${ref.type === "audio" ? `<audio src="${path}" controls preload="none"></audio>` :
        `<a href="${path}"><img loading="lazy" src="${path}" alt=""></a>`}
        <figcaption>${i + 1} · ${escape(ref.label)}</figcaption></figure>`;
    });
    return `<section><h2>${row.episode ? `第 ${row.episode} 集 · 第 ${row.shot} 镜　` : ""}${escape(row.reason)}
      <small>${row.seconds} 秒 · 最多新增 ${row.maxVideoRequests} 次</small></h2>
      <p>${escape(row.visual)}</p>${row.jobId ? "任务 " + row.jobId : ""}
      <div>${figures?.join("") || (row.requests?.length ? "无图片或音色上传" : "")}</div>
      <aside>${escape(row.pending?.join(" · ") ?? "")}</aside>
      ${row.requests?.map((r) => `<details><summary>${r.cached ? "复用" : "生成"} · 第 ${r.attempt} 次 · 种子 ${r.seed}</summary>
        <pre>${escape(r.prompt)}</pre></details>`).join("")}</section>`;
  });
  writeAtomic(file, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file:; media-src file:; style-src 'unsafe-inline'; base-uri 'none'">
<title>拍前清单 · ${escape(title)}</title><style>
body{max-width:1100px;margin:auto;padding:4vw;background:#151a1d;color:#faf4e9;font:16px/1.65 system-ui;overflow-wrap:anywhere}
section{border-top:1px solid #465152;padding:1rem 0}small,strong{display:block;color:#8be3ca}aside{color:#ffc085}
div{display:flex;flex-wrap:wrap;gap:1rem}figure{margin:0}img{height:220px;max-width:100%;object-fit:contain}
audio{width:220px}summary{cursor:pointer}pre{white-space:pre-wrap;color:#d9dce0}</style>
<h1>${escape(title)} · 拍前清单</h1>${escape([report.backend, report.videoProvider, report.videoModel].filter(Boolean).join(" / "))}
<strong>本轮最多新增 ${report.maxVideoRequests} 次 · ${report.maxVideoSeconds} 秒</strong><p>${report.note}</p>
${revision ? `<aside>原计划 ${revision.parent} · 第 ${revision.episode} 集重拍 ${revision.remake.join("、")} 镜。
接戏关联 ${revision.continuity.join("、") || "无"}。${revision.review.map((e) =>
  `第 ${e.episode} 集 ${e.shots.join("、")} 镜共用 ${escape(e.shared.join("、"))}，仅提示复核。`).join("")}</aside>` : ""}
${differences?.join("") ?? ""}${cards.join("")}</html>`);
  return file;
}

export async function preview(input: Preflight) {
  const { revision, ...scope } = input;
  const guard = lockPlan(scope.planId);
  if (!guard) throw Error("计划正在制作，请稍后重新预检");
  let child;
  try {
    if (revision) {
      if (Object.keys(scope).some((k) => k !== "planId" && k !== "videoProvider")) throw Error("返工请单独预检");
      scope.planId = fork(scope.planId, readPlan(scope.planId), revision);
      child = lockPlan(scope.planId);
      if (!child) throw Error("返工计划正在制作");
    }
    const series = readPlan(scope.planId);
    const checked = await checklist(series, scope);
    const listing = checked.rows.length <= 20 ? checked.rows :
      [...checked.rows.filter((r) => r.reason !== "保留"), ...checked.rows.filter((r) => r.reason === "保留")];
    const shots = listing.slice(0, 20).map(({ requests, ...r }) => ({
      ...r, attempts: requests?.map(({ attempt, cached, seed }) => ({ attempt, cached, seed })),
    }));
    return { ...checked.report, sheet: sheet(series.script.title, checked), shots, totalRows: checked.rows.length,
      truncated: shots.length < checked.rows.length };
  } finally {
    child?.close();
    guard.close();
  }
}
