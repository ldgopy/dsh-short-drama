import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { hash } from "./content.ts";
import { asset, writeAtomic } from "./media.ts";
import { output } from "./storage.ts";
import type { CastingItem } from "./plans.ts";
import type { Scene } from "./contract.ts";
import { getJob } from "./jobStore.ts";

export const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
export const url = (file: string) => escape(pathToFileURL(file).href);

// Media paths remain stable across a fresh download or re-export. Include
// their versions before deciding to skip a potentially large inline preview.
export function previewPrefix(content: unknown, files: (string | undefined)[]) {
  const versions = [];
  for (const file of new Set(files)) {
    if (!file) continue;
    const stat = statSync(file, { throwIfNoEntry: false });
    versions.push([file, stat?.size, stat?.mtimeMs]);
  }
  return `<!doctype html><!--${hash([content, versions])}-->`;
}

export function unchanged(file: string, prefix: string) {
  if (!existsSync(file)) return false;
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(prefix.length);
    return readSync(fd, buf) === buf.length && buf.toString() === prefix;
  } finally {
    closeSync(fd);
  }
}
// Harness 的聊天链接用绝对路径，file: 会被当成外部网址。HTML 内的本机媒体仍用 file:。
export function fileLink(label: string, file: string) {
  const path = file.replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/").replace(/^([A-Za-z])%3A\//, "$1:/");
  return `[${label}](<${path}>)`;
}

// Harness 静态预览会移除脚本和链接，分镜正文必须能独立阅读。
export function sceneText(scene: Scene) {
  const cast = scene.people.length ? "出镜　" + scene.people.join("、") : "空镜";
  const info = [cast, scene.objects.length && "场景与道具　" + scene.objects.join("、"), scene.followPrevious && "接上镜"];
  const lines = scene.lines.map(({ who, text }) =>
    `<div><b>${escape(who)}${scene.people.includes(who) ? "" : "（画外音）"}</b>　${escape(text)}</div>`);
  return `<p>${escape(scene.visual)}</p><small>${escape(info.filter(Boolean).join("　·　"))}</small>
    <blockquote>${lines.join("") || "无对白"}</blockquote>`;
}
const angles = { front: "正面", left: "左侧", right: "右侧" };

function card(item: CastingItem) {
  const ref = item.candidate!;
  const video = item.jobId && getJob(item.jobId).tasks[0]?.file;
  const figures = new Map<string, string>();
  if (ref.picture) figures.set(ref.picture, "身份主图");
  for (const key of ["front", "left", "right"] as const) {
    const id = ref.angles?.[key];
    if (id && !figures.has(id)) figures.set(id, angles[key]);
  }
  for (const o of ref.outfits ?? []) figures.set(o.image, (figures.get(o.image) ?? "服装") + " · " + o.name);
  const photos = [...figures].map(([id, label]) => {
    const src = url(asset(id, "image").file);
    return `<figure><a href="${src}"><img src="${src}" alt="${escape(label)}"></a><figcaption>${escape(label)}</figcaption></figure>`;
  });
  if (video) photos.push(`<figure><video controls preload="metadata" src="${url(video)}"></video><figcaption>试镜原片</figcaption></figure>`);
  return `<section><h2>${escape(item.who)} <small>${item.approved ? "已确认" : "待确认"} · 第 ${item.revision + 1} 版</small></h2>
    <div>${photos.join("")}</div>
    ${ref.voice ? `<audio controls preload="none" aria-label="音色试听" src="${url(asset(ref.voice, "audio").file)}"></audio>` : ""}
    ${item.problems?.length ? `<p>${escape(item.problems.join(" · "))}</p>` : ""}
    <code>${item.previewId}</code></section>`;
}

// 每版保留独立的只读预览。所有资源都来自本地素材库，确认操作始终走 Harness 的计划锁。
export function gallery(id: string, title: string, items: CastingItem[]) {
  const ready = items.filter((item) => item.candidate && item.previewId);
  if (!ready.length) return;
  const key = hash(ready.map((item) => [item.previewId, item.approved])).slice(0, 16);
  const file = join(output, "casting-" + id + "-" + key + ".html");
  const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file:; media-src file:; style-src 'unsafe-inline'; base-uri 'none'">
<title>${escape(title)} · 定妆预览</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;max-width:1240px;padding:4vw;background:#161819;color:#f5efe5;font:16px/1.6 system-ui,sans-serif}
header{padding:1rem 0 2rem;color:#d1c9bd}h1{font-size:clamp(24px,4vw,44px);margin:0;color:#fff}
section{border-top:1px solid #424747;padding:1.5rem 0}h2{margin:0 0 1rem}small{font-size:14px;color:#b1e5ce;font-weight:500}
div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:1rem}
figure{margin:0}img,video{display:block;width:100%;height:clamp(280px,42vh,600px);object-fit:contain;background:#0d0f10;border-radius:8px}
figcaption,code{display:block;color:#cdcac5;margin:.6rem 0}audio{max-width:100%;margin:.5rem 0}p{color:#ffc795}code{overflow-wrap:anywhere}
</style><header><h1>${escape(title)} · 定妆预览</h1>
点击图片查看原图。请回到 Harness，按角色名确认或要求重拍。以最新预览为准。</header>
${ready.map(card).join("")}</html>`;
  writeAtomic(file, page);
  return file;
}
