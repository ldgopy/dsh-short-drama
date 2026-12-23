import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { hash } from "./content.ts";
import type { Story } from "./contract.ts";
import type { Screening } from "./dailies.ts";
import { ffmpeg, writeAtomic } from "./media.ts";
import { escape, sceneText, url } from "./preview.ts";

const MiB = 1024 * 1024;
const proxy = (file: string) => join(dirname(file), "preview.mp4");
const fresh = (file: string) => (statSync(proxy(file), { throwIfNoEntry: false })?.mtimeMs ?? 0) >= statSync(file).mtimeMs;

// 只压缩侧栏里的粗剪副本。原始导出和逐镜原片保持原分辨率。
export async function prepareCutPreview(video: string) {
  const temp = video + "." + randomUUID() + ".mp4";
  try {
    if (statSync(video).size <= 7 * MiB || fresh(video)) return;
    await ffmpeg(["-i", video, "-vf", "scale=360:-2", "-c:v", "libx264", "-preset", "veryfast",
      "-crf", "25", "-maxrate", "540k", "-bufsize", "1M", "-threads", "2",
      "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", temp]);
    renameSync(temp, proxy(video));
  } catch {
    console.error("粗剪小样不可用，保留全尺寸视频链接");
  } finally {
    if (existsSync(temp)) {
      try { rmSync(temp, { force: true }); } catch { console.error("粗剪临时文件暂时被占用"); }
    }
  }
}

const time = (s: number) => [Math.floor(s / 60), Math.floor(s % 60)].map((n) => String(n).padStart(2, "0")).join(":");
const pad = (n: number) => String(n).padStart(2, "0");
const css = `
*{box-sizing:border-box}body{margin:0;background:#f4f5f1;color:#192e2c;font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
main{max-width:1120px;margin:auto;padding:clamp(14px,3vw,36px)}h1,h2,h3,p,blockquote{margin:0}h1{font-size:clamp(24px,4vw,36px);line-height:1.35}
h2{font-size:20px}h3{font-size:17px}a,button{color:#11675f;text-decoration:none}a:hover{text-decoration:underline}
header,nav,h3,.line{display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px}header,.line{justify-content:space-between}
small,figcaption,.dim{font-size:13px;color:#596c69}header small,strong{font-weight:650;color:#11675f}
header small{letter-spacing:.08em}code{font-size:12px;color:#627470}nav{margin:17px 0}nav span,badge,em,nav a{font-size:13px;font-style:normal;font-weight:600;background:#e2eee9;color:#1b645e;border-radius:7px;padding:4px 10px}
nav span{background:#e7ebe8;color:#415855}nav a.hot,em.hot{background:#ffdfcd;color:#953811}
.hero,.grid{display:grid;gap:16px}.hero{grid-template-columns:minmax(230px,35%) 1fr;margin:18px 0 26px}.hero.solo{grid-template-columns:1fr}
figure{margin:0}video,.empty{display:block;width:100%;aspect-ratio:9/16;max-height:360px;background:#10211f;border-radius:10px;object-fit:contain}
.empty{background:#edf0ec;display:grid;place-content:center;color:#5c706c}.hero video{max-height:500px}figcaption{margin-top:6px}
aside,article{background:white;border:1px solid #dfe5de;border-radius:16px;padding:18px;min-width:0}aside{align-self:start}
aside p{margin:10px 0}.risk{color:#9b411e}.list{margin:14px 0}.list a{padding:8px 0;border-bottom:1px solid #eee4db;display:grid;grid-template-columns:auto auto 1fr;gap:12px;font-size:14px;color:#8a391a}
time{font-variant-numeric:tabular-nums}.hint{background:#eef5f1;border-radius:10px;padding:12px 14px;color:#235952;font-size:14px}
.grid{grid-template-columns:repeat(auto-fit,minmax(min(100%,460px),1fr));margin:12px 0}article.hot{border-color:#e4b29b;box-shadow:inset 0 3px #c15b2c}
article:target{outline:3px solid #478d84}article .line{margin-bottom:12px}article em{font-size:12px}
.body{display:grid;grid-template-columns:38% 1fr;gap:16px}article p{margin:0 0 8px}.notes{font-size:14px;color:#875021;margin-bottom:10px}
.fix{font-size:14px;color:#136958;margin-bottom:10px}blockquote{margin-top:8px;padding-left:10px;border-left:2px solid #dce4dd;font-size:14px}
details{margin-top:10px;font-size:14px}summary{cursor:pointer;color:#506862}button{font:inherit;font-size:13px;border:0;background:none;cursor:pointer;padding:0}
footer{margin:24px 0;color:#546c69;font-size:13px}
@media(max-width:660px){.hero{grid-template-columns:1fr}.hero video{max-height:390px}aside,article{padding:14px}.body{gap:12px}}
@media(max-width:430px){.body{grid-template-columns:1fr}.body video,.empty{max-height:320px}}
`;

// 内嵌预览会去掉脚本，列表、时间和所有播放器均为静态 HTML。系统浏览器额外支持定位和刷新。
const script = `
const cut=document.querySelector("#cut");
document.addEventListener("play",e=>{for(const v of document.querySelectorAll("video,audio"))if(v!==e.target)v.pause()},true);
if(cut)for(const t of document.querySelectorAll("time[data-at]")){
 const b=document.createElement("button");b.textContent=t.textContent+" ↗";
 b.onclick=()=>{cut.currentTime=Number(t.dataset.at);cut.scrollIntoView({block:"center"});cut.play().catch(()=>{})};t.replaceWith(b);
}
if(location.protocol==="file:"&&document.querySelector("main[data-live]"))setInterval(()=>{
 if(!document.hidden&&[...document.querySelectorAll("video")].every(v=>v.paused))location.reload();
},10000);
`;

function unchanged(file: string, prefix: string) {
  if (!existsSync(file)) return false;
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(prefix.length);
    return readSync(fd, buf) === buf.length && buf.toString() === prefix;
  } finally { closeSync(fd); }
}

export function writeScreening(view: Screening, story: Story) {
  const { id, episode, version, previousVideo, video, shotReviews: shots, reviewPage, active } = view;
  const cut = video && fresh(video) ? proxy(video) : video;
  const prefix = `<!doctype html><!--${hash([view, story, cut, css, script])}-->`;
  if (unchanged(reviewPage, prefix)) return;
  // 限制 base64 后的页面大小。大文件仍有独立的 Harness 链接及系统浏览器原片入口。
  let available = 21 * MiB, external = false;
  function player(file: string, label: string, main = false) {
    const size = statSync(file).size;
    let src = url(file);
    if (size && size <= (main ? 8 * MiB : available)) {
      available -= size;
      src = "data:video/mp4;base64," + readFileSync(file).toString("base64");
    } else external = true;
    return `<video controls playsinline preload="metadata"${main ? ' id="cut"' : ""} aria-label="${label}" src="${src}"></video>`;
  }
  const film = cut && video ? `<figure>${player(cut, "粗剪合集", true)}
    <figcaption>V${version} 粗剪 · ${time(view.seconds ?? 0)}　<a href="${url(video)}">打开全尺寸视频</a></figcaption></figure>` : "";
  const priority = shots.filter((s) => s.priority);
  const fixed = shots.filter((s) => s.appliedEdits.length).length;
  const ready = shots.filter((s) => s.video).length;
  const waiting = shots.filter((s) => s.state === "待复核").length;
  const top = priority.map((s) => `<a href="#shot${s.shot}"><b>第 ${pad(s.shot)} 镜</b>
    <time>${s.at == null ? "原片" : time(s.at)}</time><span>${escape(s.problems[0] ?? "检查画面和原声")}</span></a>`).join("");
  const cards = shots.map((s, i) => {
    const perf=s.performance, timing=s.timing;
    const metrics=[
      perf?.timing && ("可靠匹配 "+perf.timing.matches.length+" / "+perf.timing.windows+" 个录音片段"+
        (perf.timing.matches.length>1?"，典型分段偏移上限约 "+perf.timing.drift+" 秒":"")),
      perf?.method && ((perf.method==="landmarks"?"逐帧口型":"嘴部抽帧")+" · 跟踪 "+perf.tracked+" / "+perf.frames+" 帧"),
        perf?.expression && ("强情绪参考 · 眉眼变化 "+perf.expression.brow+" · 嘴部变化 "+perf.expression.mouth+" · 声音动态 "+perf.expression.dynamicsDb+" dB"),
      ...perf?.turns.map(t=>t.start.toFixed(2)+"–"+t.end.toFixed(2)+" 秒 · "+t.who+" · 口部变化（自左至右） "+t.motion.join(" / ")+
        (t.offset==null?"":" · 声音相对录音 "+(t.offset>0?"+":"")+t.offset+" 秒"))??[],
      timing?.queueSeconds!=null && "排队约 "+timing.queueSeconds+" 秒",
      timing?.generationSeconds!=null && "生成约 "+timing.generationSeconds+" 秒",
      timing?.reviewSeconds!=null && "质检 "+timing.reviewSeconds+" 秒",
    ].filter((m):m is string=>typeof m==="string");
    let audio="";
    if(s.recording && existsSync(s.recording)){
      const size=statSync(s.recording).size;
      let link=url(s.recording);
      if(size<available){available-=size;link="data:audio/wav;base64,"+readFileSync(s.recording,"base64");}
      else external=true;
      audio=`<audio style="width:100%" preload="none" controls src="${link}"></audio>`;
    }
    const title = "第 " + pad(s.shot) + " 镜";
    const edits = video ? s.appliedEdits : s.plannedEdits;
    const listen = view.listenAt?.filter((note) => note.shot === s.shot).map((note) =>
      `<p><time data-at="${note.seconds}">${time(note.seconds)}</time>　${escape(note.heard || "未识别")}${note.caption ? "　原文「" + escape(note.caption) + "」" : ""}</p>`);
    const stamp = s.at == null ? `分镜 ${s.seconds} 秒` :
      `<time data-at="${s.at}">粗剪 ${time(s.at)}</time> · 入剪 ${s.cutSeconds} 秒`;
    const tag = s.priority ? "hot" : "";
    const history = s.attempts?.map((a, n) =>
      `<p>${n ? "补拍 " + n : "首拍"} · 任务 ${a.jobId}${a.selected ? " · 已选用" : ""}<br>${escape(a.problems.join("，") || "未发现异常")}</p>`);
    return `<article class="${tag}" id="shot${s.shot}">
      <div class="line"><h3>${title}<em class="${tag}">${s.state}</em>${s.change ? `<small>${s.change}</small>` : ""}</h3><small>${stamp}</small></div>
      <div class="body"><figure>${s.video ? player(s.video, title + " 原片") : `<div class="empty">${s.state}</div>`}
      ${s.video ? `<figcaption><a href="${url(s.video)}">未剪原片</a> · 任务 ${s.jobId}</figcaption>` : ""}</figure>
      <div>${s.problems.length ? `<div class="notes">${s.problems.map(escape).join("<br>")}</div>` : ""}
      ${edits.length ? `<div class="fix">${video ? "已剪修" : "合成时处理"} · ${edits.map(escape).join("，")}</div>` : ""}
      ${sceneText(story.shots[i])}
      <small>${escape(s.sound)}</small>
      ${metrics.length || audio ? `<details><summary>声音与口型 · 检测详情</summary>${audio}${metrics.map(m=>"<p>"+escape(m)+"</p>").join("")}<small>口部变化用于辅助复核，无法证明逐字同步。原片未混入本地旁白。</small></details>`:""}
      ${history?.length ? `<details><summary>补拍与选片记录</summary>${history.join("")}</details>` : ""}
      ${listen?.length ? `<details><summary>复听位置 · ${listen.length} 处</summary><small>以下为语音识别结果，以原声为准</small>${listen.join("")}</details>` : ""}
      </div></div></article>`;
  });
  const hint = video ? `在对话中说“第 ${priority[0]?.shot ?? 1} 镜改成缓慢推近，保留台词”，或“第 1 镜剪掉开头半秒”。会保留本版，并重新合成 V${version + 1}。` :
    active ? "镜头就绪后可先看原片。系统浏览器空闲时每 10 秒刷新，侧栏可重新打开此页查看进度。" :
      "启动或恢复制作后，重新打开本页查看逐镜进度。";
  writeAtomic(reviewPage, `${prefix}<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src file: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escape(view.title)} · V${version} 逐镜预览</title><style>${css}</style>
<main${active ? " data-live" : ""}><header><div><small>第 ${episode} 集　/　V${version}　${video ? "粗剪合集" : active ? "制作中" : "分镜预览"}</small>
<h1>${escape(view.title)}</h1></div><span>${escape(view.chapter)}</span></header>
<nav><span>原片 ${ready} / ${shots.length}</span><a class="hot" href="#focus">重点复核 ${priority.length}</a>
<span>一般复核 ${waiting}</span><span>已剪修 ${fixed}</span>${previousVideo ? `<a href="${url(previousVideo)}">对照 V${version - 1} ↗</a>` : ""}</nav>
<section class="hero${film ? "" : " solo"}">${film}<aside id="focus">
<h2 class="risk">${priority.length ? "可能需要重拍 · " + priority.length + " 镜" : "暂无重点复核镜头"}</h2>
<p class="dim">${video && priority.length ? "本版仍有未解决的质检问题，请先核对标记镜头的原声和画面。" : "质检结果随选片更新。"}
${view.retakes ? `本计划每镜最多自动补拍 ${view.retakes} 次。` : "不会自动付费重拍。"}</p>
${top ? `<div class="list">${top}</div>` : ""}<div class="hint">${hint}</div>
${external ? "<p>部分视频较大，请用系统浏览器打开此页，或从对话中的视频链接播放。</p>" : ""}
</aside></section><div class="line"><h2>逐镜原片</h2><small>按播放顺序 · 剪修效果请看上方粗剪</small></div>
<section class="grid">${cards.join("")}</section>
<footer>计划 <code>${escape(id)}</code>　·　第 ${episode} 集　·　V${version}</footer></main><script>${script}</script></html>`);
}
