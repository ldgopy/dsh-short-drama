import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync, statSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { after, test } from "node:test";
import sharp from "sharp";
import { execFileSync } from "node:child_process";

const base = resolve(tmpdir());
const root = mkdtempSync(join(base, "drama-casting-"));
process.env.DRAMA_HOME = root;
process.env.DRAMA_INSTANCE = "drama0123456789abcdef";
process.env.DRAMA_VIDEO_URL = "http://127.0.0.1:1";
process.env.DRAMA_VIDEO_MODEL = "MiniMax-H3";
const { plan, produce } = await import("../lib/contract.js");
const { makeShot, shootOrder, validate } = await import("../lib/story.js");
const { readPlan, save, playback, writePlan } = await import("../lib/plans.js");
const { prepareCasting, selectedCasting } = await import("../lib/casting.js");
const { listActors } = await import("../lib/video.js");
const { db } = await import("../lib/storage.js");
const { rankPortraits } = await import("../lib/vision.js");
const { summary } = await import("../lib/status.js");
const { parameters } = await import("../lib/h3.js");
const { closeReading, compare, restoreCaptions } = await import("../lib/dialogue.js");
const { independentShots, prepareShot } = await import("../lib/shoot.js");
const { checklist } = await import("../lib/preflight.js");
const { trimTake } = await import("../lib/revision.js");
const { hash } = await import("../lib/content.js");
const { importAsset } = await import("../lib/imports.js");
after(() => {
  db.close();
  assert.equal(dirname(resolve(root)), base);
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

const people = ["周岚", "陈功"];
const cast = people.map((name) => ({ name, look: "短发", voice: "沉稳" }));
const roleA = { ...cast[0], outfits: [{ name: "春装", look: "绿色" }, { name: "冬装", look: "红色" }] };
const shot = (names, visual = "面对镜头", rest = {}) => ({ people: names, seconds: 4, visual, ...rest });
const story = (shots, extra = {}) => plan.parse({ title: "测试", style: "写实", cast, retakes: 0,
  episodes: [{ number: 1, title: "试拍", shots }], ...extra });
const scenes = [shot(people), shot(["周岚"], "正面近景"), shot(["陈功"], "正面近景"), shot(people, "两人握手", { followPrevious: true })];

test("local trim counts only frames left after automatic repairs", () => {
  const keep = [[0.5, 2], [2.25, 4], [5, 6]];
  assert.deepEqual(trimTake(keep, 1.75, 1), [[2.5, 4]]);
  assert.deepEqual(trimTake(keep, 0.5, 1.25), [[1, 2], [2.25, 3.75]]);
  assert.throws(() => trimTake(keep, 3, 1.25), /至少保留一帧/);
});

test("a close Mandarin reading can avoid a retake, without ignoring omissions, negations or prices", () => {
  assert(closeReading("壬戌之秋，七月既望。苏子与客，泛舟游于赤壁之下。", "人蓄之秋七月寄望苏子与客泛舟由于赤壁之下"));
  assert(closeReading("其声呜呜然，如怨如慕，如泣如诉。", "其声污污染如愿如目如气如诉"));
  assert(!closeReading("清风徐来水波不兴", "清风徐来"));
  assert(!closeReading("清风徐来水波不兴", "清风徐来水波步兴"));
  assert(!closeReading("本来是四十块今天只要三十元", "本来是四十块今天只要四十元"));
  assert(!closeReading("请到三楼办事", "请到伞楼办事"));
  assert(!closeReading("清风徐来水波不兴", "镜头开始从右向左清风徐来水波不兴"));
});

test("rendering restores exact phonetic segments from the script while retaining review evidence", () => {
  const s = story([shot([], "江面", { lines: [{ who: "周岚", text: "其声呜呜然，如怨如慕，如泣如诉。" }] })]);
  const { request } = makeShot(s, s.episodes[0], 0, 0, new Map());
  const lines = ["其声污污染", "如愿如目", "如气如诉"].map((text, i) => ({ text, start: i, end: i + 1 }));
  const review = compare(request, lines);
  const edit = structuredClone(review.speech);
  restoreCaptions(request, edit);
  assert.deepEqual(edit.map((s) => s.caption), ["其声呜呜然", "如怨如慕", "如泣如诉"]);
  assert(review.unmatched.length > 0);
  assert.equal(review.speech[0].caption, undefined);
  restoreCaptions({ ...request, quality: "high" }, review.speech);
  assert.equal(review.speech[0].caption, undefined);
});

test("lookahead skips dependencies even when it passes over a blocked shot", () => {
  const speaker = { lines: [{ who: "陈功", text: "走吧" }] };
  const s = story([shot(["周岚"]), shot(people, "同框", speaker), shot([], "江面", speaker),
    shot([], "空镜", { objects: ["小舟"] }), shot([], "船上", { objects: ["小舟"] }),
    shot([], "接戏", { followPrevious: true }), shot([], "星空")],
  { objects: [{ name: "小舟", look: "木船" }] });
  const e = s.episodes[0], order = e.shots.map((_, i) => i);
  assert.deepEqual(independentShots(e, order, 0, new Map()), [3, 6]);
  const refs = new Map([["陈功", { voice: "voice" }], ["小舟", { picture: "boat" }]]);
  assert.deepEqual(independentShots(e, order, 0, refs), [2, 3, 4, 6]);
  assert.deepEqual(independentShots(e, order, 1, refs), [2, 3, 4, 6]);
});

test("continuous approval binds the script, selected episode, attempt, cache and pending jobs", async () => {
  const { planId } = await save(story([shot(["周岚"], "初见"), shot(["周岚"], "挥手"), shot([], "孤岛")], { retakes: 1 }));
  const series = readPlan(planId), e = series.script.episodes[0];
  const auto = await checklist(series, { planId });
  const review = await checklist(series, { planId, referencePolicy: "review" });
  assert.notEqual(auto.report.confirmation, review.report.confirmation);
  const photo = join(root, "auto.png");
  await sharp({ create: { width: 80, height: 80, channels: 3, background: "red" } }).png().toFile(photo);
  const { id: picture } = await importAsset(photo);
  const refs = new Map([["周岚", { picture }]]);
  assert.deepEqual(auto.prepare(1, 1, 0, refs).shot.generate.images, [picture]);
  assert.equal(review.prepare(1, 1, 0, refs), undefined);
  assert.equal(auto.prepare(1, 1, 1, refs).reuseOnly, false);
  assert.throws(() => auto.prepare(2, 1, 0, refs), /超出本轮清单/);
  assert.throws(() => auto.prepare(1, 1, 2, refs), /超出本轮清单/);
  const shot2 = prepareShot(planId, series, e, 1, 0, new Map());
  db.prepare("insert into shots(key,state) values (?, 'polling')").run(hash([process.env.DRAMA_VIDEO_URL, parameters(shot2)]));
  series.episodes[1] = { order: [0, 1, 2], takes: [], attempts: [], current: 52, pendingJobs: { 3: 53 } };
  const resumed = await checklist(series, { planId });
  assert.equal(resumed.report.maxVideoRequests, 3);
  assert.deepEqual(resumed.rows.map((r) => r.jobId), [52, undefined, 53]);
  assert.equal(resumed.prepare(1, 1, 0, new Map()).reuseOnly, true);
  assert.equal(resumed.prepare(1, 1, 0, refs), undefined);
  assert.equal(resumed.prepare(1, 2, 0, refs), undefined);
  assert.equal(resumed.prepare(1, 2, 1, refs).reuseOnly, false);
});

test("shoot independent portraits first, preserve playback, anchors and original seeds", async () => {
  const script = story(scenes);
  const e = script.episodes[0];
  const order = shootOrder(script, e, new Map());
  assert.deepEqual(order, [1, 2, 0, 3]);
  const { episodes, maxVideoRequests, notes } = await save(script);
  assert.deepEqual(episodes[0].shootOrder, [2, 3, 1, 4]);
  assert.equal(maxVideoRequests, 4);
  assert.deepEqual(notes, []);
  const refs = new Map([["周岚", { picture: "zhou" }]]);
  assert.deepEqual(shootOrder(script, e, refs), [2, 0, 1, 3]);
  const p = { order, takes: order.map((i) => ({ jobId: i + 1 })) };
  assert.deepEqual(playback(p).map((t) => t.take.jobId), [1, 2, 3, 4]);
  assert.deepEqual(playback({ takes: p.takes }).map((t) => t.take.jobId), [2, 3, 1, 4]);
  assert.equal(makeShot(script, e, 1, 0, refs).request.generate.seed, makeShot(script, e, 1, 0, new Map()).request.generate.seed);
});

test("do not detach a continuation, borrow a different outfit, expose a hidden face or skip a prop dependency", () => {
  const s = story([shot(people), shot(["周岚"], "正脸", { followPrevious: true }),
    shot(["周岚"], "正脸", { outfits: [{ who: "周岚", name: "冬装" }] }),
    shot(["陈功"], "背影"), shot(["周岚"], "正脸", { objects: ["门卡"] }),
    shot(["陈功"], "特写", { portrait: false })], { cast: [roleA, cast[1]], objects: [{ name: "门卡", look: "白色" }] });
  validate(s);
  assert.deepEqual(shootOrder(s, s.episodes[0], new Map()), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(shootOrder(s, s.episodes[0], new Map([["门卡", { picture: "card" }]])), [4, 0, 1, 2, 3, 5]);
  s.episodes[0].shots[2].outfits[0].name = "未定义";
  assert.throws(() => validate(s), /服装/);
});

test("misplaced portrait hints are corrected before scheduling, hashing or building requests", async () => {
  const shots = [shot([], "江面", { portrait: true }), shot(people, "同舟", { portrait: true }),
    shot(["周岚"], "转身", { portrait: true, followPrevious: true, lines: [{ who: "周岚", text: "等我" }] }),
    shot(["陈功"], "正脸", { portrait: true }), shot(["周岚"], "正脸", { portrait: true })];
  const saved = await save(story(shots));
  assert.equal(saved.maxVideoRequests, 5);
  assert.deepEqual(saved.episodes[0].shootOrder, [1, 5, 4, 2, 3]);
  assert.deepEqual(saved.notes.map((n) => n.split(" ")[0]), ["第1集第1镜", "第1集第2镜", "第1集第3镜"]);
  const corrected = shots.map((s, i) => i < 3 ? { ...s, portrait: false } : s);
  assert.equal(saved.planId, (await save(story(corrected))).planId);
  const { script } = readPlan(saved.planId);
  const episode = script.episodes[0];
  assert.deepEqual(episode.shots, story(corrected).episodes[0].shots);
  const { request } = makeShot(script, episode, 2, 0, new Map(), "anchor");
  assert.equal(request.portrait, undefined);
  assert.equal(request.anchor, "anchor");
  assert.deepEqual(request.dialogue, ["等我"]);
  assert.throws(() => validate(story([shots[2]])), /首镜不能接上镜/);
  assert.throws(() => validate(story([shot(["陌生人"], "近景", { portrait: true })])), /未声明角色/);
});

test("H3 receives angle and outfit images with room reserved for every actor, prop and anchor", () => {
  const objects = Array.from({ length: 4 }, (_, i) => ({ name: "道具" + i, look: "金色" }));
  const s = story([shot([]), shot(people, "右侧近景", { objects: objects.map((v) => v.name), followPrevious: true,
    outfits: [{ who: "周岚", name: "冬装" }], lines: [{ who: "陈功", text: "知道了" }] })],
    { cast: [roleA, cast[1]], objects });
  const refs = new Map([["周岚", { picture: "frontA", angles: { front: "frontA", left: "leftA", right: "rightA" },
    outfits: [{ name: "冬装", look: "红色", image: "winter" }, { name: "春装", look: "绿色", image: "spring" }] }],
    ["陈功", { picture: "frontB", angles: { left: "leftB", right: "rightB" }, voice: "voiceB" }],
    ...objects.map((o, i) => [o.name, { picture: "prop" + i }])]);
  const { request } = makeShot(s, s.episodes[0], 1, 0, refs, "end");
  assert.deepEqual(request.generate.images, ["frontA", "winter", "frontB", "rightB", "prop0", "prop1", "prop2", "prop3", "end"]);
  assert.deepEqual(request.generate.voices, ["voiceB"]);
  assert.equal(request.costumes.frontA, "winter");
  assert.match(request.prompt, /<Picture 4>仅参考陈功的右侧脸/);
  assert.match(request.prompt, /<Picture 9>是上镜/);
  assert.doesNotMatch(request.prompt, /绿色/);
  s.episodes[0].shots[1].objects = [];
  assert.deepEqual(makeShot(s, s.episodes[0], 1, 0, refs).request.generate.images,
    ["frontA", "winter", "rightA", "leftA", "frontB", "rightB", "leftB"]);
});

test("a sharp single-frame identity outlier cannot become the anchor", () => {
  const frame = (x, y, quality) => ({ vector: Float32Array.of(x, y), quality });
  assert.deepEqual(rankPortraits([]), []);
  const ranks = rankPortraits([frame(1, 0, 35), frame(1, 0.02, 55), frame(0, 1, 75)]);
  assert.equal(ranks[2], 0);
  assert(ranks[1] > ranks[0]);
});

test("studio budget includes visible roles only, pauses until current preview is accepted", async () => {
  const s = story([shot(["周岚"])], { casting: "studio", retakes: 2 });
  const saved = await save(s);
  assert.deepEqual(saved.casting.studio, ["周岚"]);
  assert.equal(saved.maxVideoRequests, 4);
  assert.equal(saved.casting.seconds, 6);
  const series = readPlan(saved.planId);
  const items = selectedCasting(series, s.episodes);
  const key = "p" + "a".repeat(24);
  const photo = join(root, "试镜.jpg");
  await sharp({ create: { width: 128, height: 128, channels: 3, background: "#995f4a" } }).jpeg().toFile(photo);
  const { id: picture } = await importAsset(photo);
  Object.assign(items[0], { previewId: key, candidate: { picture, locked: true } });
  const run = (opts) => prepareCasting(saved.planId, series, items, produce.parse({ planId: saved.planId, ...opts }), assert.fail);
  assert.deepEqual((await run({})).pending, ["周岚"]);
  assert.equal(series.refs.length, 0);
  assert(existsSync(series.gallery));
  await assert.rejects(run({ approveCasting: ["p" + "b".repeat(24)] }), /失效/);
  assert.equal(series.refs.length, 0);
  assert.deepEqual((await run({ approveCasting: [key], stage: "casting" })).pending, []);
  assert.equal(series.refs[0][1].picture, picture);
  await assert.rejects(run({ redoCasting: { previewId: key } }), /重拍/);
  assert.equal(await run({}), undefined);
  await assert.rejects(save(story([shot(people)], { casting: "reuse" })), /缺少人像/);
});

test("plans freeze local media by content, validate paths and expose only approved actors across scripts", async () => {
  const photo = join(root, "示例.png");
  const color = (background) => sharp({ create: { width: 128, height: 128, channels: 3, background } }).png().toFile(photo);
  const project = (source) => story([shot(["周岚"])], { casting: "reuse", cast: [{ ...roleA, source }] });
  await assert.rejects(save(project("../x.jpg")), /绝对路径/);
  await assert.rejects(save(project("https://example.com/avatar.png")), /绝对路径/);
  await color("red");
  const saved = await save(project(photo));
  const series = readPlan(saved.planId);
  const ctx = { fs: { lstat: (p) => existsSync(p) ? { type: statSync(p).isFile() ? "file" : "directory" } : undefined,
    resolve: (p) => p, listDir: (p) => readdirSync(p).map((name) => ({ type: "directory", name })) } };
  assert(!(await listActors(ctx)).some((actor) => actor.planId === saved.planId));
  await color("blue");
  assert.notEqual((await save(project(photo))).planId, saved.planId);
  const picture = series.casting[0].source.id;
  series.refs = [["周岚", { picture, locked: true }]];
  writePlan(saved.planId, series);
  const actors = (await listActors(ctx)).filter((actor) => actor.planId === saved.planId);
  assert.equal(actors.length, 1);
  assert.equal(actors[0].actorId, summary(saved.planId).cast[0].actorId);
  const second = story([shot(["阿霞"])], { casting: "studio", cast: [{ ...roleA, actorId: actors[0].actorId, name: "阿霞" }] });
  const reuse = await save(second);
  assert.equal(reuse.casting.maxVideoRequests, 0);
  const { refs } = readPlan(reuse.planId);
  assert.equal(refs[0][0], "阿霞");
  const payload = parameters(makeShot(second, second.episodes[0], 0, 0, new Map(refs)).request, true);
  assert.equal(payload.task, "ref2va");
  assert.match(payload.conditions[0].uri, /^data:image\/jpeg;base64,/);
  assert(!JSON.stringify(payload).includes(root));
});

test("preflight lists only effective image and voice references in wire order, including a frozen set", async () => {
  const { preview } = await import("../lib/preflight.js");
  const { rehearsal } = await import("../lib/rehearsal.js");
  const { register } = await import("../lib/media.js");
  const { ffmpegPath } = await import("../lib/runtime.js");
  const picture = join(root, "场景.png");
  await sharp({ create: { width: 60, height: 60, channels: 3, background: "#0e55ee" } }).png().toFile(picture);
  const source = join(root, "voice.wav");
  execFileSync(ffmpegPath, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=330", "-t", "1", source], { windowsHide: true });
  const sample = await register(undefined, source);
  const scripts = story([shot(["周岚"], "走到窗前", { lines: [{ who: "周岚", text: "雨停了" }], objects: ["客厅"] })],
    { objects: [{ name: "客厅", look: "落地窗", image: picture }], retakes: 2 });
  const saved = await save(scripts);
  const { planId } = saved;
  const series = readPlan(planId);
  const original = summary(planId).objects[0].picture;
  series.refs.push(["周岚", { voice: sample.name }]);
  writePlan(planId, series);
  const info = await preview({ planId });
  assert.equal(info.maxVideoRequests, 3);
  assert.equal(info.maxVideoSeconds, 12);
  assert.deepEqual(info.shots[0].references.map((v) => v.file), [original, sample.file]);
  const sheet = readFileSync(info.sheet, "utf8");
  assert.match(sheet, /<audio src="data:audio\/wav;base64,/);
  assert.match(sheet, /<img [^>]*src="data:image\/jpeg;base64,/);
  assert.doesNotMatch(JSON.stringify(info), /;base64,/);
  assert.equal(rehearsal({ planId, music: "off" }).illustrated, 1);
  const board = rehearsal({ planId, music: "calm", stills: [{ image: picture, episode: 1, shot: 1 }] });
  assert(!readFileSync(board.page, "utf8").includes("media" + series.refs[0][1].picture.slice(6)));
  assert.deepEqual(await preview({ planId }), info);
  const sequel = await save(story(scripts.episodes[0].shots, { continueFrom: planId, objects: [{ name: "客厅", look: "落地窗" }] }));
  assert.equal(summary(sequel.planId).objects[0].picture, original);
  assert.deepEqual((await preview({ planId: sequel.planId })).shots[0].references, info.shots[0].references);
  const narrator = summary(planId).cast[0].actorId;
  const voiceOnly = await save(story([shot([], "下雨", { lines: [{ who: "旁白", text: "再等一会" }] })],
    { cast: [{ ...cast[0], name: "旁白", actorId: narrator }] }));
  assert.equal((await preview({ planId: voiceOnly.planId })).shots[0].references[0].file, sample.file);
  await assert.rejects(save(story([shot(["周岚"])], { cast: [{ ...roleA, actorId: narrator }] })), /找不到/);
  const prepared = makeShot(series.script, series.script.episodes[0], 0, 0, new Map(series.refs)).request;
  assert.deepEqual(parameters(prepared).conditions.map((c) => c.uri), [original, sample.file]);
  writeFileSync(sample.file, "changed");
  assert.throws(() => parameters(prepared, true), /已停止上传/);
  rmSync(original);
  await assert.rejects(preview({ planId }), /素材缺失/);
});

test("the full sheet previews retained clips in playback order within a bounded inline size", async () => {
  const { preview } = await import("../lib/preflight.js");
  const { planId } = await save(story([shot([], "江面"), shot([], "月亮"), shot([], "天空")]));
  const series = readPlan(planId);
  const videos = [join(root, "月夜 1.mp4"), join(root, "月夜 2.mp4")];
  writeFileSync(videos[0], "small");
  writeFileSync(videos[1], Buffer.alloc(12 * 1024 * 1024));
  const takes = [2, 1, 3].map((n) => {
    const key = "take-" + n;
    db.prepare("insert into shots(key, file, state) values(?, ?, 'ready')").run(key, videos[n - 1] ?? join(root, "missing.mp4"));
    const result = db.prepare("insert into jobs(plan, keys) values(?, ?)").run(
      JSON.stringify({ shots: [{ id: "shot" + n }] }), JSON.stringify([key]));
    return { jobId: result.lastInsertRowid, cost: n === 2 ? 20 : 0, retake: n === 2,
      problems: n === 2 ? ["对白镜头无声"] : [], edits: n === 1 ? ["修剪片尾冻结"] : [], keep: [[0, 4]] };
  });
  series.episodes[1] = { order: [1, 0, 2], takes, attempts: [] };
  writePlan(planId, series);
  const info = await preview({ planId });
  const html = readFileSync(info.sheet, "utf8");
  assert.equal(info.maxVideoRequests, 0);
  assert.deepEqual(info.shots.map((s) => s.video), [...videos, undefined]);
  assert.match(info.shots[0].videoLink, /第 1 集第 1 镜原片/);
  assert.match(html, /<video [^>]*src="data:video\/mp4;base64,c21hbGw="/);
  assert.match(html, /<video [^>]*src="file:\/\/\/[^"]+2.mp4"/);
  assert.match(html, /原片缺失或未就绪/);
  assert(html.length < 20000);
  const { episodes: [episode] } = summary(planId);
  assert.deepEqual(episode.priorityShots, [2]);
  assert.equal(episode.shotReviews[0].state, "待剪修");
  assert.equal(episode.shotReviews[1].state, "重点复核");
  assert.equal(episode.shotReviews[2].state, "原片缺失");
  assert.deepEqual(episode.shotReviews.map((s) => s.video), [...videos, undefined]);
  assert.equal(episode.reviewPage, info.reviews[0].reviewPage);
});
