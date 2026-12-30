import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { auditionShot, castingSelection, selectedCasting } from "./casting.ts";
import { hash } from "./content.ts";
import { produce, type Preflight, type Request, type Scene } from "./contract.ts";
import { previousFrame } from "./edit.ts";
import { publish, screening } from "./dailies.ts";
import { host } from "./h3.ts";
import { getJob, sourceTask } from "./jobStore.ts";
import { status } from "./jobs.ts";
import { asset, mediaType, writeAtomic } from "./media.ts";
import { soundLabel } from "./soundtrack.ts";
import { lockPlan, playback, readPlan, type Series } from "./plans.ts";
import { escape, fileLink, previewPrefix, sceneText, unchanged, url } from "./preview.ts";
import { fork, selectStories } from "./revision.ts";
import { orderFor, prepareShot } from "./shoot.ts";
import { resolveShot, type ResolvedShot } from "./shotCache.ts";
import { output } from "./storage.ts";
import type { Library } from "./story.ts";

type Row = {
  sound?: string; localAudio?: { file:string; label:string }[];
  episode?: number; shot?: number; reason: string; seconds: number; visual: string;
  maxVideoRequests: number; jobId?: number; pending?: string[];
  references?: { type: string; label: string; file: string }[];
  requests?: { attempt: number; seed: number; prompt: string; cached: boolean; referenceLabels: string[] }[];
};

function describe({ shot, request }: ResolvedShot, refs: Library) {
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
  label(g.dialogueAudio,"完整对白录音");
  const group=shot.prompt.match(/<Picture (\d+)> fixes the two-shot/);
  if(group)label(g.images[+group[1]-1],"同框构图");
  return request.conditions.map(({ type, uri }, i) => ({
    type, file: uri, label: names.get(ids[i])?.join(" / ") ?? ids[i],
  }));
}

// 在计划锁内重算清单。正片按集、镜和轮次逐项授权，不把缓存或未用的补拍额度挪给其他镜头。
export async function checklist(series: Series, input: Request) {
  const { confirmation: _, ...scope } = produce.parse(input);
  const referencePolicy = scope.referencePolicy ?? "auto";
  const { script } = series;
  const model = process.env.DRAMA_VIDEO_MODEL;
  if (!model || !host || (script.videoModel && script.videoModel !== model)) throw Error("请恢复原视频服务和模型");
  const selected = selectStories(script, scope.episodes);
  const items = selectedCasting(series, selected);
  const refs = new Map(series.refs);
  const rows: Row[] = [];
  const allowed = new Set<string>();
  const slots = new Map<string, { request: string; seconds: number; seed: number }>();
  const { redoCasting: redo, approveCasting: approvals, replaceLost, attach } = scope;
  if ((attach && replaceLost) || ((attach || replaceLost) && (redo || approvals))) throw Error("请单独预检恢复操作");
  const recover = attach ?? replaceLost;
  if (recover && !items.some((i) => i.current === recover.jobId) &&
      !(scope.stage !== "casting" && selected.some((s) => series.episodes[s.number]?.current === recover.jobId)))
    throw Error("只能恢复所选范围内的当前任务");
  const { approved, pending } = castingSelection(items, scope);
  for (const item of approved) refs.set(item.who, item.candidate!);
  function add(row: Omit<Row, "maxVideoRequests">, shots: ResolvedShot[], offset = 0, replacement = false) {
    const references = shots.map((s) => describe(s, refs));
    const requests = shots.map((s, i) => {
      const p = s.request;
      const reuse = !replacement && s.cached;
      if (!reuse) {
        const request = hash(p);
        allowed.add(request);
        if (row.episode && row.shot)
          slots.set([row.episode, row.shot, offset + i].join("/"), { request, seconds: row.seconds, seed: p.seed });
      }
      return { attempt: offset + i + 1, seed: p.seed, prompt: p.prompt, cached: reuse,
        referenceLabels: references[i].map((r) => r.label) };
    });
    rows.push({ ...row, references: references[0] ?? [], requests,
      maxVideoRequests: requests.filter((r) => !r.cached).length });
  }
  if (replaceLost) {
    const shot = getJob(replaceLost.jobId).plan.shots[0];
    const episode = selected.find((s) => series.episodes[s.number]?.current === replaceLost.jobId)?.number;
    add({ reason: "已丢失任务，重新提交一次", visual: shot.id, jobId: replaceLost.jobId, episode,
      seconds: shot.generate!.duration ?? asset(shot.generate!.dialogueAudio!,"audio").duration }, [resolveShot(shot)], 0, true);
  }
  for (const item of pending) {
    const shoot = item.studio && !approvals && (!item.previewId || redo) && !item.current;
    const candidate = shoot && auditionShot(series, item.who, item.revision + Number(!!redo), redo?.look ?? item.look);
    add({ reason: candidate ? (redo ? "重拍定妆" : "独立定妆") : item.current ? "恢复试镜" : "导入或待确认",
      seconds: candidate || item.current ? 6 : 0, visual: item.who, jobId: item.current },
      candidate ? [resolveShot(candidate.request)] : []);
  }
  const filming = !pending.length && !redo && scope.stage !== "casting";
  if (filming) for (const story of selected) {
    const episode = story.number;
    const p = series.episodes[episode];
    const kept = new Map(p && playback(p).map(({ index, take }) => [index, take]));
    const order = orderFor(script, story, refs, p);
    for (const [i, scene] of story.shots.entries()) {
      const pack = series.sound?.[episode], track = pack?.shots[i];
      const localAudio:{ file:string;label:string }[] = [];
      const audio = (id:string|undefined,label:string)=>{if(id)localAudio.push({file:asset(id,"audio").file,label})};
      if (!i) { audio(pack?.music?.audio,"配乐");audio(pack?.ambience?.audio,"环境底声"); }
      if (track?.mode==="narration") audio(track.speech,"画外旁白");
      for (const e of track?.effects??[]) audio(e.audio,"动作音效 "+e.at+" 秒");
      const base = { episode, shot: i + 1, seconds: scene.seconds, visual: scene.visual, sound:soundLabel(track), localAudio };
      const take = kept.get(i);
      if (take) {
        add({ ...base, reason: "保留", jobId: take.jobId }, []);
        continue;
      }
      const next = order[kept.size] === i;
      const attempts = next && p ? p.attempts : [];
      const current = (next ? p?.current : undefined) ?? p?.pendingJobs?.[i + 1];
      const offset = attempts.length + Number(!!current);
      const previous = kept.get(i - 1);
      const anchor = scene.followPrevious && previous ? await previousFrame(previous,story.shots[i-1],scene) : undefined;
      const shots: ResolvedShot[] = [];
      if (attempts.every((a) => a.retake ?? a.cost > 0)) {
        for (let n = offset; n <= script.retakes; n++)
          shots.push(prepareShot(scope.planId, series, story, i, n, refs, anchor));
      }
      const missing = [...scene.people, ...scene.objects].filter((name) => !refs.get(name)?.picture);
      const voices = track?.speech ? [] : [...new Set(scene.lines.map((l) => l.who))].filter((name) => !refs.get(name)?.voice);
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
  // 只按已选剧本重建请求，不接受调用方传入的提示词或生成参数。新素材只来自本轮选片与接戏。
  function prepare(episode: number, index: number, attempt: number, library: Library, anchor?: string) {
    const story = selected.find((s) => s.number === episode);
    if (!filming || !story?.shots[index] || attempt < 0 || attempt > script.retakes) throw Error("镜头超出本轮清单");
    const { shot, request, cached } = prepareShot(scope.planId, series, story, index, attempt, library, anchor);
    const slot = slots.get([episode, index + 1, attempt].join("/"));
    const g=shot.generate!;
    const seconds = g.dialogueAudio ? asset(g.dialogueAudio,"audio").duration : g.duration;
    const paid = slot && slot.seconds === seconds &&
      (referencePolicy === "auto" ? slot.seed === request.seed : slot.request === hash(request));
    if (!paid && !cached) return;
    return { shot, reuseOnly: !paid };
  }
  const confirmation = "ok" + hash(["shoot3", host, model, scope, series, rows, [...allowed]]).slice(0, 32);
  const maxVideoRequests = rows.reduce((sum, r) => sum + r.maxVideoRequests, 0);
  const maxVideoSeconds = rows.reduce((sum, r) => sum + r.maxVideoRequests * r.seconds, 0);
  const localEdit = series.revision && !series.revision.remake.length && !maxVideoRequests;
  const policy = !filming ? "本轮仅处理定妆，不提交正片。" : localEdit ? "仅使用现有原片，在本机剪辑并重新合成。" : referencePolicy === "review"
    ? "新参考改变请求时，提交前会暂停并要求再次预检。"
    : "确认后连续制作所选分镜，自动将本计划中提取的人像、服装、音色、道具、同框图和接戏帧用于后续镜头并发送给同一视频服务，不再逐次询问。超出清单预算会暂停。";
  return { allowed, prepare, rows, report: {
    planId: scope.planId, videoProvider: script.videoProvider, videoModel: model, backend: script.backend,
    stage: filming ? "produce" : "casting", maxVideoRequests, maxVideoSeconds, submitted: false,
    episodes, revision: series.revision, confirmation, produceArgs: { ...scope, confirmation },
    referencePolicy, retakes: filming ? script.retakes : 0,
    note: "上限只计本轮新增视频生成，不代表金额。命中缓存不新增。" + policy +
      (filming && !localEdit ? "清单中的画内预配对白和构图图随请求发送给所选视频服务。独立旁白、配乐、环境底声和动作音效仅在本机混音。" : "") + (filming ?
      (script.retakes ? "上限包含每镜最多 " + script.retakes + " 次自动补拍。能安全剪修的先剪修，无声、混读、漏词或画面异常时才补拍并重新质检选片。" : "本轮不自动补拍，剪修后先交付粗剪与逐镜质检。") : ""),
  } };
}

type PreviewRow = Row & { scene?: Scene; video?: string };

// 只给展示层补充分镜和已选原片，避免把本机播放路径或预览格式纳入确认码。
function previewRows(series: Series, rows: Row[]): PreviewRow[] {
  const stories = new Map(series.script.episodes.map((e) => [e.number, e.shots]));
  return rows.map((row) => {
    if (!row.episode || !row.shot) return row;
    const scene = stories.get(row.episode)![row.shot - 1];
    if (row.reason === "保留" && row.jobId) {
      try {
        return { ...row, scene, video: sourceTask(row.jobId, "shot" + row.shot).file };
      } catch {
        return { ...row, scene, pending: ["原片缺失或未就绪，仅显示分镜"] };
      }
    }
    return { ...row, scene };
  });
}

function sheet(title: string, rows: PreviewRow[], report: Awaited<ReturnType<typeof checklist>>["report"]) {
  const file = join(output, "preflight-" + report.confirmation + ".html");
  const media = rows.flatMap((r) => [
    r.video, ...r.references?.map((v) => v.file) ?? [], ...r.localAudio?.map((v) => v.file) ?? [],
  ]);
  const prefix = previewPrefix(["sheet1", title, rows, report], media);
  if (unchanged(file, prefix)) return file;
  // 侧栏的沙箱允许 data: 媒体，不允许 file:。限制内嵌总量，给长剧本和提示词留出空间。
  let remaining = 12 * 1024 * 1024;
  let external = false;
  function source(path: string) {
    const mime = mediaType(path);
    const bytes = statSync(path, { throwIfNoEntry: false })?.size;
    if (bytes && bytes <= remaining && /^(image|audio|video)\//.test(mime)) {
      remaining -= bytes;
      return "data:" + mime + ";base64," + readFileSync(path, "base64");
    }
    external = true;
    return url(path);
  }
  const revision = report.revision;
  const differences = revision?.changes.map(({ shot, before, after, trimStart, trimEnd }) => {
    function line(scene: typeof before) {
      const lines = scene.lines.map((l) => l.who + "「" + l.text + "」").join(" ") || "无对白";
      return escape(scene.seconds + " 秒 · " + scene.visual + " · " + lines);
    }
    if (trimStart || trimEnd)
      return `<h3>第 ${shot} 镜 · 本地剪辑</h3><p>从当前粗剪剪去开头 ${trimStart ?? 0} 秒、结尾 ${trimEnd ?? 0} 秒，保留原片。</p>`;
    return "<h3>第 " + shot + " 镜</h3><p>原稿　" + line(before) + "</p><p>本次　" + line(after) + "</p>";
  });
  const index = rows.filter((r) => r.shot).map((r) =>
    `<a href="#ep${r.episode}-shot${r.shot}">第 ${r.episode} 集 · 第 ${r.shot} 镜</a>`);
  const cards = rows.map((row) => {
    const figures = [...(row.references??[]),...(row.localAudio??[]).map(a=>({...a,type:"audio",label:a.label+" · 仅本机混音"}))].map((ref, i) => {
      const src = source(ref.file);
      return `<figure>${ref.type === "audio" ? `<audio src="${src}" controls preload="none"></audio>` :
        `<a href="${url(ref.file)}"><img loading="lazy" src="${src}" alt="${escape(ref.label)}"></a>`}
        <figcaption>${i + 1} · ${escape(ref.label)}</figcaption></figure>`;
    });
    const label = row.shot ? `第 ${row.episode} 集 · 第 ${row.shot} 镜` : escape(row.reason);
    return `<section${row.shot ? ` id="ep${row.episode}-shot${row.shot}"` : ""}>
      <h2>${label}<small>${row.seconds} 秒</small></h2>
      ${row.scene ? sceneText(row.scene) : `<p>${escape(row.visual)}</p>`}
      ${row.sound ? "<strong>"+escape(row.sound)+"</strong>" : ""}
      ${row.video ? `<figure><video controls preload="metadata" src="${source(row.video)}" aria-label="${label} 原片"></video><figcaption>已选原片 · 未剪辑</figcaption></figure>` : ""}
      <small>${row.shot ? escape(row.reason) + " · " : ""}最多新增 ${row.maxVideoRequests} 次${row.jobId ? " · 任务 " + row.jobId : ""}</small>
      <div class="refs">${figures?.join("") || (row.requests?.length ? "无图片或音色上传" : "")}</div>
      <aside>${escape(row.pending?.join(" · ") ?? "")}</aside>
      ${row.requests?.map((r) => `<details><summary>${r.cached ? "复用" : "生成"} · 第 ${r.attempt} 次 · 种子 ${r.seed}</summary>
        <small>本次参考 · ${escape(r.referenceLabels.join("、") || "无")}</small>
        <pre>${escape(r.prompt)}</pre></details>`).join("")}</section>`;
  });
  writeAtomic(file, `${prefix}<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: file:; media-src data: file:; style-src 'unsafe-inline'; base-uri 'none'">
<title>拍前清单 · ${escape(title)}</title><style>
body{max-width:960px;margin:auto;padding:4vw;background:#111817;color:#faf4e9;font:16px/1.65 system-ui;overflow-wrap:anywhere}
h1{font-size:clamp(22px,4vw,34px);margin:0 0 .5rem}h2{display:flex;justify-content:space-between;align-items:center;margin:0;font-size:20px}
small,strong{display:block;color:#9ee1ca}aside{color:#ffc085;font-size:14px}
nav{display:flex;gap:.6rem;flex-wrap:wrap;max-height:24vh;overflow:auto;margin:1rem 0}nav:not(:has(a[href])){display:none}
nav a{color:#c7e9de;text-decoration:none;padding:.3em .7em;border:1px solid #465152;border-radius:6px;font-size:14px}
nav a:hover,nav a:focus-visible{background:#314741}section{background:#1c2625;border:1px solid #34423f;border-radius:12px;margin:1rem 0;padding:clamp(14px,3vw,28px);scroll-margin:1rem}
section:target{border-color:#9ee1ca}section p{font-size:18px;margin:.7rem 0}blockquote{margin:1rem 0;padding-left:1em;border-left:3px solid #e5bc79}b{color:#e5bc79}
.refs{display:flex;flex-wrap:wrap;gap:1rem;font-size:14px;color:#c3cfcb}figure{max-width:100%;margin:.5rem 0}img{height:220px;max-width:100%;object-fit:contain}
audio,video{width:280px;max-width:100%}video{max-height:55vh}details{border-top:1px solid #34423f;margin-top:.6rem;padding-top:.6rem}
summary{cursor:pointer;font-size:14px;color:#c3cfcb}pre{white-space:pre-wrap;color:#d9dce0}</style>
<h1>${escape(title)} · 拍前清单</h1>${escape([report.backend, report.videoProvider, report.videoModel].filter(Boolean).join(" / "))}
<strong>本轮最多新增 ${report.maxVideoRequests} 次 · ${report.maxVideoSeconds} 秒</strong><p>${report.note}</p>
${revision ? `<aside>原计划 ${revision.parent} · 第 ${revision.episode} 集${revision.remake.length ? "重拍 " + revision.remake.join("、") + " 镜" : "仅本地剪辑"}。
接戏关联 ${revision.continuity.join("、") || "无"}。${revision.review.map((e) =>
  `第 ${e.episode} 集 ${e.shots.join("、")} 镜共用 ${escape(e.shared.join("、"))}，仅提示复核。`).join("")}</aside>` : ""}
${differences?.join("") ?? ""}
${index.length ? `<h2>分镜预览 · 共 ${index.length} 镜</h2><nav aria-label="分镜目录">${index.join("")}</nav>` : ""}
${external ? "<p>部分素材较大，请用系统浏览器打开此文件查看全部本机素材。</p>" : ""}
${cards.join("")}</html>`);
  return file;
}

export async function preview(input: Preflight) {
  const { revision, ...scope } = input;
  const guard = lockPlan(scope.planId);
  if (!guard) throw Error("计划正在制作，请稍后重新预检");
  let child;
  try {
    if (revision) {
      if (Object.keys(scope).some((k) => k !== "planId" && k !== "videoProvider" && k !== "referencePolicy")) throw Error("返工请单独预检");
      scope.planId = await fork(scope.planId, readPlan(scope.planId), revision);
      child = lockPlan(scope.planId);
      if (!child) throw Error("返工计划正在制作");
    }
    const series = readPlan(scope.planId);
    const checked = await checklist(series, scope);
    const rows = previewRows(series, checked.rows);
    const file = sheet(series.script.title, rows, checked.report);
    const listing = rows.length <= 20 ? rows :
      [...rows.filter((r) => r.reason !== "保留"), ...rows.filter((r) => r.reason === "保留")];
    const shots = listing.slice(0, 20).map(({ requests, scene, ...r }) => ({
      ...r, ...scene, videoLink: r.video && fileLink(`第 ${r.episode} 集第 ${r.shot} 镜原片`, r.video),
      attempts: requests?.map(({ attempt, cached, seed, referenceLabels }) => ({ attempt, cached, seed, referenceLabels })),
    }));
    const reviews = checked.report.episodes.map(({ number }) => {
      const story = series.script.episodes.find((s) => s.number === number)!;
      const p = series.episodes[number];
      const info = p?.video && p.exportJob ? status(p.exportJob, true).exportInfo : undefined;
      return { number, ...publish(screening(scope.planId, series, story, false, info), story) };
    });
    return { sheetLink: fileLink("打开拍摄预览", file), sheet: file, ...checked.report, reviews, shots, totalRows: rows.length,
      truncated: shots.length < rows.length };
  } finally {
    child?.close();
    guard.close();
  }
}
