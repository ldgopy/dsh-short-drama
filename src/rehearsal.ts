import { lstatSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { hash, validatePath } from "./content.ts";
import type { Rehearsal, Scene } from "./contract.ts";
import { asset, writeAtomic } from "./media.ts";
import { readPlan } from "./plans.ts";
import { escape, fileLink, sceneText } from "./preview.ts";
import { selectStories } from "./revision.ts";
import { output } from "./storage.ts";
import { validate, wardrobe } from "./story.ts";

function estimate(text: string) {
  const chars = Array.from(text.replace(/[^\p{L}\p{N}]/gu, "")).length;
  return Math.max(0.65, chars / 4 + (text.match(/[，。！？、,.!?]/gu)?.length ?? 0) * 0.2);
}

type Frame = Pick<Scene, "visual" | "seconds" | "people"> & {
  title: string; episode: number; shot: number; cast: string[];
  images: { src: string; name: string }[];
  lines: { who: string; text: string; length: number }[]; estimated: number;
};

// 编译后嵌入本地页面。只使用浏览器声明为本机的中文语音，无语音时按估时走字幕。
function player() {
  const el = (id: string) => document.getElementById(id)!;
  const frames: Frame[] = JSON.parse(el("script").textContent!);
  const synth = window.speechSynthesis;
  const music = el("music") as HTMLSelectElement;
  const voices = () => synth?.getVoices().filter((v) => v.localService && /^zh\b/i.test(v.lang)) ?? [];
  const people = [...new Set(frames.flatMap((s) => [...s.people, ...s.lines.map((l) => l.who)]))];
  let index = 0, run = 0, playing = false, audio: AudioContext | undefined, pulse = 0;
  const progress = el("progress") as HTMLProgressElement;
  function sound() {
    clearInterval(pulse);
    void audio?.close();
    audio = undefined;
    if (!playing || music.value === "off" || !window.AudioContext) return;
    const ctx = audio = new AudioContext();
    const notes = music.value === "suspense" ? [110, 116.54, 110, 98] : [196, 246.94, 293.66, 220];
    let beat = 0;
    function chord() {
      const t = ctx.currentTime;
      const note = notes[beat++ % notes.length];
      for (const ratio of [1, 1.5, 2]) {
        const tone = ctx.createOscillator(), gain = ctx.createGain();
        tone.frequency.value = note * ratio;
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(0.014 / ratio, t + 0.3);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 2.8);
        tone.connect(gain).connect(ctx.destination);
        tone.start(t);
        tone.stop(t + 3);
      }
    }
    chord();
    pulse = window.setInterval(chord, 1750);
  }
  function stop() {
    run++;
    playing = false;
    synth?.cancel();
    sound();
    el("play").textContent = "从本镜播放";
  }
  // 无图片时按景别和出场顺序画站位草图，避免把示意图当成定妆结果。
  function blocking(frame: Frame) {
    const figure = document.createElement("figure"), canvas = document.createElement("canvas");
    canvas.width = 360;
    canvas.height = 640;
    const ctx = canvas.getContext("2d")!;
    const shade = ctx.createLinearGradient(0, 0, 0, 640);
    shade.addColorStop(0, "#526367");
    shade.addColorStop(1, "#1b272b");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, 360, 640);
    ctx.strokeStyle = "#afc8bc55";
    for (const fraction of [1 / 3, 2 / 3]) {
      ctx.beginPath();
      ctx.moveTo(360 * fraction, 0);
      ctx.lineTo(360 * fraction, 640);
      ctx.moveTo(0, 640 * fraction);
      ctx.lineTo(360, 640 * fraction);
      ctx.stroke();
    }
    const size = /特写|近景|半身/.test(frame.visual) ? 120 : /远景|全景/.test(frame.visual) ? 30 : 58;
    const count = frame.people.length;
    frame.people.forEach((who, n) => {
      const x = 360 * (n + 0.5) / count, y = 175 + 40 * (n % 2);
      const w = Math.min(140 / count, size);
      ctx.fillStyle = ["#b0d9bf", "#f2c891", "#9bc4dc"][people.indexOf(who) % 3];
      ctx.beginPath();
      ctx.ellipse(x, y, w * 0.72, w, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(x - w, y + w, 2 * w, 7 * w, w * 0.7);
      ctx.fill();
      ctx.font = "bold 24px sans-serif";
      ctx.fillStyle = "#101f24";
      ctx.textAlign = "center";
      ctx.fillText(who, x, y + w + 48, w * 1.8);
    });
    const caption = document.createElement("figcaption");
    caption.textContent = "站位示意";
    figure.append(canvas, caption);
    return figure;
  }
  function show(i: number) {
    index = i;
    const s = frames[i];
    progress.max = s.seconds;
    progress.value = 0;
    el("time").textContent = "0.0 / " + s.seconds + " 秒";
    el("scene").textContent = "第 " + s.episode + " 集　" + s.title + "　/　第 " + s.shot + " 镜";
    el("visual").textContent = s.visual;
    el("cast").textContent = s.cast.join("　·　");
    el("caption").textContent = s.lines.length ? s.lines.map((l) => l.who + "　" + l.text).join("\n") : "无对白";
    el("estimate").textContent = "对白估时 " + s.estimated + " 秒" + (s.estimated > s.seconds ? " · 建议拆镜或缩短对白" : "");
    el("estimate").className = s.estimated > s.seconds ? "warn" : "";
    el("pictures").replaceChildren(...s.images.map((img) => {
      const figure = document.createElement("figure"), photo = new Image(), label = document.createElement("figcaption");
      photo.src = img.src;
      photo.alt = label.textContent = img.name;
      figure.append(photo, label);
      return figure;
    }));
    if (!s.images.length && s.people.length) el("pictures").append(blocking(s));
    const active = el("list").children[i];
    el("list").querySelector("[aria-current]")?.removeAttribute("aria-current");
    active.setAttribute("aria-current", "step");
    active.scrollIntoView({ block: "nearest" });
    el("voice").textContent = voices().length ? "本机中文试读 · 非演员原声" : "无本机中文语音 · 计时字幕";
  }
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  function speak(line: Frame["lines"][number], session: number) {
    const pool = voices(), actor = people.indexOf(line.who);
    if (!pool.length) return Promise.resolve(0);
    return new Promise<number>((resolve) => {
      const u = new SpeechSynthesisUtterance(line.text);
      u.voice = pool[actor % pool.length];
      u.lang = u.voice.lang;
      u.pitch = [1, 0.86, 1.13][actor % 3];
      let start = 0, expired = false;
      const timeout = window.setTimeout(() => {
        expired = true;
        if (session === run) synth.cancel();
        resolve(0);
      }, Math.max(8000, line.length * 3000));
      u.onstart = () => { start = performance.now(); };
      u.onerror = () => { clearTimeout(timeout); resolve(0); };
      u.onend = () => { clearTimeout(timeout); resolve(start && !expired ? performance.now() - start : 0); };
      synth.speak(u);
    });
  }
  async function play() {
    stop();
    playing = true;
    sound();
    el("play").textContent = "停止";
    const session = run;
    for (let i = index; i < frames.length; i++) {
      show(i);
      const s = frames[i], start = performance.now();
      let read = 0, fallback = false;
      function tick() {
        if (session !== run || index !== i) return;
        const seconds = (performance.now() - start) / 1000;
        progress.value = seconds;
        el("time").textContent = seconds.toFixed(1) + " / " + s.seconds + " 秒";
        requestAnimationFrame(tick);
      }
      tick();
      for (const line of s.lines) {
        el("caption").textContent = line.who + "　" + line.text;
        const ms = await speak(line, session);
        if (session !== run) return;
        if (!ms) {
          fallback = true;
          el("voice").textContent = "本镜使用计时字幕，未完整试读";
          await delay(line.length * 1000);
        }
        if (session !== run) return;
        read += ms;
        await delay(230);
        if (session !== run) return;
      }
      if (s.lines.length) {
        const result = el("read" + i);
        result.textContent = fallback ? "计时字幕" : "实读 " + (read / 1000).toFixed(1) + " 秒";
        if (performance.now() - start > s.seconds * 1000) result.textContent += " · 超时";
      }
      await delay(Math.max(0, start + s.seconds * 1000 - performance.now()));
      if (session !== run) return;
    }
    stop();
    progress.value = progress.max;
    el("time").textContent = "试演结束";
    el("play").textContent = "重播本镜";
  }
  function jump(i: number) {
    const resume = playing;
    stop();
    show(Math.min(frames.length - 1, Math.max(0, i)));
    if (resume) void play();
  }
  frames.forEach((s, i) => {
    const b = document.createElement("button"), read = document.createElement("small");
    read.id = "read" + i;
    b.textContent = s.episode + " / " + s.shot + "　" + s.seconds + " 秒　" + s.visual.slice(0, 24);
    b.append(read);
    b.onclick = () => jump(i);
    el("list").append(b);
  });
  el("play").onclick = () => playing ? stop() : void play();
  el("first").onclick = () => { stop(); show(0); void play(); };
  el("next").onclick = () => jump(index + 1);
  el("prev").onclick = () => jump(index - 1);
  music.onchange = sound;
  window.onpagehide = stop;
  if (synth) synth.onvoiceschanged = () => { if (!playing) show(index); };
  show(0);
  el("storyboard").remove();
  el("player").hidden = false;
}

export function rehearsal(input: Rehearsal) {
  if (!!input.script === !!input.planId) throw Error("试演请提供 planId 或 script，二选一");
  const saved = input.planId ? readPlan(input.planId) : undefined;
  const script = saved?.script ?? input.script!;
  validate(script);
  const refs = new Map(saved?.refs);
  const stories = selectStories(script, input.episodes).sort((a, b) => a.number - b.number);
  const stills = new Map<string, string>();
  for (const { episode, shot, image } of input.stills ?? []) {
    const key = episode + "/" + shot;
    if (!stories.find((e) => e.number === episode)?.shots[shot - 1] || stills.has(key))
      throw Error("分镜图镜号重复或未选中 " + key);
    validatePath(image, true);
    if (!lstatSync(image).isFile()) throw Error("分镜图必须是普通文件");
    stills.set(key, image);
  }
  const frames: Frame[] = stories.flatMap((e) => e.shots.map((s, i) => {
    const images: Frame["images"] = [];
    const still = stills.get(e.number + "/" + (i + 1));
    const add = (name: string, file: string) => images.push({ name, src: pathToFileURL(file).href });
    if (still) add("分镜图", still);
    const cast = [...s.people, ...s.objects].map((name) => {
      const outfit = wardrobe(script, s, name);
      const ref = refs.get(name);
      const image = ref?.outfits?.find((o) => o.name === outfit?.name && o.look === outfit.look)?.image ?? ref?.picture;
      if (!still && image) add(name, asset(image, "image").file);
      return outfit ? name + " / " + outfit.name : name;
    });
    const lines = s.lines.map((l) => ({ ...l, length: estimate(l.text) }));
    const estimated = Math.round(lines.reduce((total, l) => total + l.length + 0.23, 0) * 10) / 10;
    return { episode: e.number, title: e.title, shot: i + 1, visual: s.visual, seconds: s.seconds, people: s.people, cast, lines, images, estimated };
  }));
  const page = join(output, "rehearsal-" + hash([script.title, frames, input.music]).slice(0, 24) + ".html");
  const seconds = frames.reduce((sum, s) => sum + s.seconds, 0);
  const overrun = frames.filter((s) => s.estimated > s.seconds).map(({ episode, shot, seconds, estimated }) =>
    ({ episode, shot, seconds, estimated }));
  const storyboard = stories.flatMap((e) => e.shots.map((s, i) =>
    `<details open><summary>第 ${e.number} 集 · 第 ${i + 1} 镜 · ${s.seconds} 秒</summary>${sceneText(s)}</details>`));
  writeAtomic(page, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; img-src file:; style-src 'unsafe-inline'; base-uri 'none'">
<title>剧本试演 · ${escape(script.title)}</title>
<style>
*{box-sizing:border-box}body{background:#111716;color:#f6f2e7;margin:auto;padding:3vw;max-width:1440px;font:16px/1.55 system-ui,sans-serif}
header,footer{display:flex;gap:.7rem;flex-wrap:wrap;align-items:center}h1{font-size:1.55rem;margin:0 auto 0 0}
details{border-top:1px solid #3e514b;padding:1em 0;overflow-wrap:anywhere}summary{cursor:pointer;color:#a1d9c6}blockquote{margin:1em 0 0}
main{display:grid;grid-template-columns:minmax(0,1fr) minmax(240px,27%);gap:1.2rem;margin:1.4rem 0}
section{display:flex;flex-direction:column;justify-content:center;min-height:52vh;overflow-wrap:anywhere;padding:clamp(18px,3vw,48px);background:linear-gradient(140deg,#273b37,#1c242b);border-radius:18px}
#scene,#voice,#cast,small{color:#a1d9c6}#visual{font:600 clamp(21px,2.2vw,34px)/1.5 serif;margin:.6rem 0}
#pictures{display:flex;flex-wrap:wrap;gap:.8rem}figure{margin:0;flex:1 1 112px}img,canvas{display:block;margin:auto;max-width:100%;height:28vh;object-fit:contain}figcaption{text-align:center;font-size:13px}
#caption{white-space:pre-line;font-size:clamp(18px,1.6vw,26px);border-left:3px solid #f5c275;padding-left:1rem;margin-top:1.4rem}
button,select{color:inherit;background:#25322f;border:1px solid #3e514b;padding:.7rem 1rem;font:inherit;cursor:pointer;border-radius:9px}
button:hover,button:focus-visible{border-color:#88ddc4}#list{overflow-y:auto;max-height:63vh}#list button{width:100%;text-align:left;margin-bottom:.4rem}
small{display:block}#list [aria-current],#play{color:#10221f;background:#a6e1cc}#list [aria-current] small{color:#22332f}
progress{accent-color:#a6e1cc;width:100%;height:7px}#time{margin-left:auto}.warn{color:#ffbb7c}
@media(max-width:740px){main{display:flex;flex-direction:column}#list{max-height:18vh}button,select{font-size:14px}section{min-height:32vh}}
</style><header><h1>${escape(script.title)} · 剧本试演</h1>${frames.length} 镜　${seconds} 秒　估计超时 ${overrun.length} 镜</header>
<div id="storyboard"><p>点击镜号可展开或收起分镜。使用系统浏览器打开此文件可播放试演。</p>${storyboard.join("")}</div>
<div id="player" hidden>
<main><section><div id="scene"></div><div id="pictures"></div><div id="visual"></div><div id="cast"></div><div id="caption"></div></section>
<nav aria-label="分镜" id="list"></nav></main>
<header><span id="estimate"></span><span id="time"></span></header><progress id="progress"></progress>
<footer><button id="first">全剧播放</button><button id="prev">上一镜</button><button id="play">播放</button><button id="next">下一镜</button>
<select id="music" aria-label="配乐">${[["calm","舒缓"],["suspense","悬疑"],["off","关闭配乐"]].map(([v,label]) =>
    `<option value="${v}"${v === input.music ? " selected" : ""}>${label}</option>`).join("")}</select></footer>
<p id="voice"></p><small>估时按每秒约 4 字及标点停顿计算。实际试读超时会延长本镜。配乐仅用于试演。</small></div>
<script type="application/json" id="script">${JSON.stringify(frames).replaceAll("<", "\\u003c")}</script>
<script>(${player.toString()})()</script></html>`);
  return { page, pageLink: fileLink("打开分镜试演", page), planId: input.planId, shots: frames.length, seconds, overrun, music: input.music,
    illustrated: frames.filter((s) => s.images.length).length,
    blocking: frames.filter((s) => !s.images.length && s.people.length).length, submitted: false, maxVideoRequests: 0 };
}
