import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import sharp, { type Sharp } from "sharp";

import { asset, ffmpeg, cachedProbe } from "./media.ts";
import { modelDir } from "./resources.ts";
import { visionModel, visionRuntime } from "./visionModels.ts";
import { corrupted } from "./content.ts";
import type { Shot } from "./spec.ts";

const { Tensor } = visionRuntime();
const dictionaries = new Map<string, string[]>();
const mean = [0.485, 0.456, 0.406];
const scale = [0.229, 0.224, 0.225];
const normalized = mean.map((m, c) => Float32Array.from({ length: 256 }, (_, v) => (v / 255 - m) / scale[c]));
const readValues = Float32Array.from({ length: 256 }, (_, v) => v / 127.5 - 1);
type Frame = { pixels: Buffer; width: number; height: number };
function image(frame: Frame) {
  return sharp(frame.pixels, { raw: { width: frame.width, height: frame.height, channels: 3 } });
}
async function resize(
  src: Sharp,
  width: number,
  height: number,
  fit: "fill" | "contain" = "fill",
): Promise<Frame> {
  const pixels = await src.resize(width, height, { fit }).removeAlpha().toColourspace("srgb").raw().toBuffer();
  return { pixels, width, height };
}
async function infer(name: string, { pixels, width, height }: Frame) {
  const model = await visionModel(name);
  const n = width * height;
  const tensor = new Float32Array(n * 3);
  const bgr = name === "faceDetect" || name.startsWith("tiny") || name.startsWith("small");
  for (let c = 0; c < 3; c++) {
    const offset = bgr ? 2 - c : c;
    const values = name.startsWith("face") ? undefined : name.endsWith("Read") ? readValues : normalized[c];
    for (let i = 0; i < n; i++) {
      const value = pixels[3 * i + offset];
      tensor[c * n + i] = values ? values[value] : value;
    }
  }
  const output = await model.run({ [model.inputNames[0]]: new Tensor("float32", tensor, [1, 3, height, width]) });
  return { first: output[model.outputNames[0]], vector: (key: string) => output[key].data as Float32Array };
}
export function cosine(a: Float32Array, b: Float32Array) {
  let aa = 0,
    ab = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    aa += a[i] * a[i];
    ab += a[i] * b[i];
    bb += b[i] * b[i];
  }
  return +(ab / Math.sqrt(aa * bb || 1)).toFixed(3);
}
const canonical = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];
// 以五个关键点求从 112 像素标准脸到源图的相似变换。
function align(frame: Frame, points: number[][]) {
  const center = (xy: number[][], axis: number) => xy.reduce((sum, p) => sum + p[axis], 0) / xy.length;
  const cx = center(canonical, 0),
    cy = center(canonical, 1),
    mx = center(points, 0),
    my = center(points, 1);
  let dot = 0,
    cross = 0,
    norm = 0;
  for (let i = 0; i < 5; i++) {
    const x = canonical[i][0] - cx,
      y = canonical[i][1] - cy;
    dot += x * (points[i][0] - mx) + y * (points[i][1] - my);
    cross += x * (points[i][1] - my) - y * (points[i][0] - mx);
    norm += x * x + y * y;
  }
  const pixels = Buffer.alloc(112 * 112 * 3);
  for (let y = 0; y < 112; y++)
    for (let x = 0; x < 112; x++) {
      const u = Math.round(mx + (dot * (x - cx) - cross * (y - cy)) / norm);
      const v = Math.round(my + (cross * (x - cx) + dot * (y - cy)) / norm);
      if (u < 0 || u >= frame.width || v < 0 || v >= frame.height) continue;
      const pos = (v * frame.width + u) * 3;
      for (let c = 0; c < 3; c++) pixels[(y * 112 + x) * 3 + c] = frame.pixels[pos + c];
    }
  return { pixels, width: 112, height: 112 };
}
async function faces(frame: Frame, compare = true) {
  const small = await resize(image(frame), 640, 640, "contain");
  const { vector } = await infer("faceDetect", small);
  const ratio = Math.max(frame.width, frame.height) / 640;
  const candidates: { score: number; points: number[][] }[] = [];
  for (const stride of [8, 16, 32]) {
    const cls = vector("cls_" + stride),
      obj = vector("obj_" + stride),
      kps = vector("kps_" + stride);
    const side = 640 / stride;
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(cls[i] * obj[i]);
      if (score < 0.65) continue;
      const points = Array.from({ length: 5 }, (_, j) => [
        (((i % side) + kps[i * 10 + j * 2]) * stride - 320) * ratio + frame.width / 2,
        ((Math.floor(i / side) + kps[i * 10 + j * 2 + 1]) * stride - 320) * ratio + frame.height / 2,
      ]);
      candidates.push({ score, points });
    }
  }
  const seen: number[][] = [];
  const result: { vector: Float32Array; angle: "front" | "left" | "right"; x: number; y: number; eyeWidth: number; confidence: number; mouth:number }[] = [];
  for (const { points, score } of candidates.sort((a, b) => b.score - a.score)) {
    const [x, y] = points[2];
    if (Math.hypot(points[0][0] - points[1][0], points[0][1] - points[1][1]) < 13) continue;
    if (seen.some(([u, v]) => Math.hypot(u - x, v - y) < 20 * ratio)) continue;
    seen.push([x, y]);
    const dx = points[1][0] - points[0][0], dy = points[1][1] - points[0][1];
    const yaw = ((x - points[0][0]) * dx + (y - points[0][1]) * dy) / (dx * dx + dy * dy) - 0.5;
    const angle = yaw < -0.18 ? "left" : yaw > 0.18 ? "right" : "front";
    const vector = compare ? (await infer("faceMatch", align(frame, points))).first.data as Float32Array : new Float32Array(0);
    // Coarse fallback for installations without FaceMesh. Compare dark oral cavity
    // pixels to nearby skin at the two detected mouth corners, never to a fixed RGB value.
    const [lx,ly]=points[3], [rx,ry]=points[4];
    const width=Math.max(10,rx-lx), cx=(lx+rx)/2, cy=(ly+ry)/2;
    const oral:number[]=[], skin:number[]=[];
    for (let v=-.4;v<=.4;v+=.04) for(let u=-.25;u<=.25;u+=.04) {
      const i=Math.round(cy+v*width+u*(ry-ly)), j=Math.round(cx+u*width);
      if (i<0 || j<0 || i>=frame.height || j>=frame.width) continue;
      (Math.abs(v)<.19?oral:skin).push(frame.pixels[(i*frame.width+j)*3]);
    }
    const threshold=skin.reduce((a,b)=>a+b,0)/Math.max(1,skin.length)*.55;
    const mouth=oral.filter(v=>v<threshold).length/Math.max(1,oral.length);
    result.push({ vector, angle, x, y, eyeWidth: Math.hypot(dx, dy), confidence: score, mouth });
    if (result.length >= 5) break;
  }
  return result;
}
async function feature(input: Sharp, high: boolean) {
  const { first } = await infer(high ? "dinoSmall" : "props", await resize(input, 224, 224));
  const output = first.data as Float32Array;
  // DINOv2 的首个 token 是整图特征，后面为局部块。
  return high ? output.slice(0, first.dims[2]) : output;
}
async function readLine(crop: Sharp, w: number, h: number, variant: string) {
  const width = Math.max(8, Math.min(960, Math.round((w * 48) / h)));
  const frame = await resize(crop, width, 48);
  const name = variant + "Read";
  const { first } = await infer(name, frame);
  const [, steps, size] = first.dims;
  if (!dictionaries.has(name)) {
    const spec = parse(readFileSync(join(modelDir, name + ".yml"), "utf8"));
    const table = ["", ...spec.PostProcess.character_dict, " "];
    if (table.length !== size) throw Error("OCR 字典与模型不匹配 " + name);
    dictionaries.set(name, table);
  }
  const chars = dictionaries.get(name)!;
  const values = first.data as Float32Array;
  let prev = 0,
    total = 0,
    text = "";
  for (let t = 0; t < steps; t++) {
    const base = t * size;
    let idx = 0;
    for (let i = 1; i < size; i++) if (values[base + i] > values[base + idx]) idx = i;
    if (idx && idx !== prev) {
      text += chars[idx] ?? "�";
      total += values[base + idx];
    }
    prev = idx;
  }
  return { text: text.trim(), confidence: +(total / (text.length || 1)).toFixed(2) };
}
async function subtitles(frame: Frame, dialogue: string, variant: string) {
  const { width, height } = frame;
  const top = Math.floor(height / 64) * 32;
  const area = { pixels: frame.pixels.subarray(top * width * 3), width, height: height - top };
  const mask = (await infer(variant + "Detect", area)).first.data as Float32Array;
  // ACT: 下半画面按水平方向分行，仅筛查字幕，不尝试抹掉画面中的字。
  const rows: { x: number; y: number; right: number; bottom: number }[] = [];
  for (let y = 0; y < area.height; y++) {
    let left = width,
      right = 0,
      count = 0;
    for (let x = 0; x < width; x++)
      if (mask[y * width + x] > 0.32) {
        left = Math.min(left, x);
        right = x;
        count++;
      }
    if (count < 6) continue;
    const last = rows.at(-1);
    if (!last || y - last.bottom > 3) rows.push({ x: left, y, right, bottom: y });
    else {
      last.x = Math.min(last.x, left);
      last.right = Math.max(last.right, right);
      last.bottom = y;
    }
  }
  const result = [];
  for (const row of rows) {
    const h = row.bottom - row.y + 1;
    if (h < 5 || h > 80 || row.right - row.x < 24) continue;
    const margin = Math.ceil(h * 0.6);
    const left = Math.max(0, row.x - margin),
      y = Math.max(0, row.y - margin);
    const w = Math.min(width, row.right + margin) - left;
    const size = Math.min(area.height, row.bottom + margin) - y;
    const line = await readLine(image(area).extract({ left, top: y, width: w, height: size }), w, size, variant);
    if (line.text.length < 2 || line.confidence < 0.6) continue;
    const content = line.text.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
    const expected = content.length > 1 && dialogue.includes(content);
    const unexpectedLatin = /[a-z]{4,}/i.test(line.text) && !/[a-z]{3,}/i.test(dialogue);
    const reason =
      corrupted(line.text) || unexpectedLatin || line.confidence < 0.68
        ? "疑似乱码或外文"
        : expected
          ? "原片内嵌字幕"
          : "文字与台词不符";
    result.push({ ...line, reason, topRatio: (top + y) / height, center: (left + w / 2) / width });
  }
  return result;
}
type Face = Awaited<ReturnType<typeof faces>>[number];

// 在五官附近测量拉普拉斯方差，避免背景纹理主导清晰度。置信度和边界余量只作为遮挡的近似指标。
function portraitQuality(frame: Frame, face: Face) {
  const { width, height, pixels } = frame;
  const { x, y, eyeWidth: w } = face;
  const gray = (i: number) => (pixels[i] + 2 * pixels[i + 1] + pixels[i + 2]) / 4;
  let sum = 0, squared = 0, count = 0, exposed = 0;
  for (let v = Math.max(1, Math.floor(y - w)); v < Math.min(height - 1, y + w); v++) {
    for (let u = Math.max(1, Math.floor(x - w)); u < Math.min(width - 1, x + w); u++) {
      const i = (v * width + u) * 3;
      const light = gray(i);
      if (light > 24 && light < 236) exposed++;
      const lap = 4 * light - gray(i - 3) - gray(i + 3) - gray(i - 3 * width) - gray(i + 3 * width);
      sum += lap;
      squared += lap * lap;
      count++;
    }
  }
  if (!count) return 0;
  const sharpness = Math.sqrt(Math.max(0, squared / count - (sum / count) ** 2));
  const border = Math.max(0, Math.min(1, Math.min(x, width - x, y, height - y) / (w * 1.6)));
  return 25 * Math.min(1, sharpness / 18) + (face.angle === "front" ? 15 : 0) +
    15 * Math.min(1, w / 70) + 10 * border * face.confidence + 10 * exposed / count;
}

// 身份向量只存在于内存，质检记录仅保存分数。选支持帧最多的身份，防止清晰的单帧换脸胜出。
export function rankPortraits(samples: { vector: Float32Array; quality: number }[]) {
  const ranks = samples.map(({ vector, quality }) => {
    const support = samples.filter((s) => cosine(vector, s.vector) >= 0.36).length;
    return { support, score: +(quality + 25 * support / samples.length).toFixed(2) };
  });
  const best = ranks.reduce((index, r, i) => r.support > ranks[index].support ||
    (r.support === ranks[index].support && r.score > ranks[index].score) ? i : index, 0);
  return ranks.map((r, i) => cosine(samples[best].vector, samples[i].vector) >= 0.36 ? r.score : 0);
}

// 仅在整张脸位于字幕上方时允许裁头像，坐标映射回原片，再复检导出的图。
function headCrop(frame: Frame, face: Face, topRatio: number) {
  const { x, y, eyeWidth: w } = face;
  const left = Math.max(0, x - w * 2.1), right = Math.min(frame.width, x + w * 2.1);
  const top = Math.max(0, y - w * 2.8);
  const bottom = Math.min(frame.height * topRatio - 6, y + w * 2);
  if (bottom < y + 1.2 * w || y - top < w || right - left < 2.4 * w) return;
  return [left / frame.width, top / frame.height, (right - left) / frame.width,
    (bottom - top) / frame.height] as const;
}

function clothes(frame: Frame, face: Face) {
  const top = Math.floor(face.y + face.eyeWidth * 1.8);
  const left = Math.max(0, Math.floor(face.x - face.eyeWidth * 2.2));
  const width = Math.min(frame.width - left, Math.floor(face.eyeWidth * 4.4));
  const height = Math.min(frame.height - top, Math.floor(face.eyeWidth * 2.3));
  if (top < 0 || height < face.eyeWidth || width < 32) return;
  return feature(image(frame).extract({ left, top, width, height }), true);
}

const people = new Map<string, Face | undefined>();
const outfits = new Map<string, Float32Array | undefined>();
const props = new Map<string, Float32Array>();

export async function referenceFace(id: string, withClothes = false) {
  if (people.has(id) && (!withClothes || outfits.has(id) || !people.get(id))) return people.get(id);
  const source = await resize(sharp(asset(id, "image").file), 512, 928, "contain");
  if (!people.has(id)) {
    const matches = await faces(source);
    people.set(id, matches.length === 1 ? matches[0] : undefined);
  }
  const face = people.get(id);
  if (face && withClothes) outfits.set(id, await clothes(source, face));
  return face;
}

export async function analyzeFrames(file: string, shot: Shot) {
  const info = await cachedProbe(file);
  const width = 512,
    height = Math.min(1152, Math.max(256, Math.round((width * info.height) / info.width / 32) * 32));
  const n = width * height * 3;
  const high = shot.quality === "high";
  const count = Math.min(36, Math.max(3, Math.ceil(info.duration * (shot.portrait ? 4 : high ? 2 : shot.dialogue?.length ? 1.5 : 1))));
  const frames = await ffmpeg([
    "-i",
    file,
    "-vf",
    "fps=" + count + "/" + info.duration + ",scale=" + width + ":" + height,
    "-frames:v",
    String(count),
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    "pipe:1",
  ]);
  if (!frames.length) throw Error("无法抽取质检画面");
  const dialogue = (shot.dialogue?.join("") ?? [...shot.prompt.matchAll(/[“"]([^”"]+)[”"]/g)].map((m) => m[1]).join(""))
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();
  const results = [];
  const samples: { index: number; vector: Float32Array; quality: number }[] = [];
  for (let i = 0; i < frames.length / n; i++) {
    const frame = { pixels: frames.subarray(i * n, (i + 1) * n), width, height };
    const [matches, text] = await Promise.all([
      faces(frame, shot.portrait || shot.people.length > 0),
      subtitles(frame, dialogue, high ? "small" : "tiny"),
    ]);
    const crop = matches.length === 1 ? headCrop(frame, matches[0], Math.min(1, ...text.map((t) => t.topRatio))) : undefined;
    if (matches.length === 1 && (!text.length || crop) && matches[0].vector.length)
      samples.push({ index: i, vector: matches[0].vector, quality: portraitQuality(frame, matches[0]) });
    const characters: Record<string, number | null> = {};
    let costume: number | undefined;
    for (const key of shot.people) {
      const refs: Face[] = [];
      const outfitId = shot.costumes && Object.hasOwn(shot.costumes, key) ? shot.costumes[key] : key;
      for (const id of [key, ...(high ? shot.faceRefs[key] ?? [] : [])]) {
        const ref = await referenceFace(id, high && id === outfitId);
        if (ref) refs.push(ref);
      }
      characters[key] = refs.length && matches.length
        ? Math.max(...matches.flatMap((m) => refs.map((ref) => cosine(ref.vector, m.vector)))) : null;
      if (high && outfitId && !outfits.has(outfitId) && outfitId !== key) {
        const face = await referenceFace(outfitId, true);
        if (!face) outfits.set(outfitId, await feature(sharp(asset(outfitId, "image").file), true));
      }
      const outfit = outfitId && outfits.get(outfitId);
      if (high && outfit && shot.people.length === 1 && matches.length === 1 && (characters[key] ?? 0) >= 0.36) {
        const current = await clothes(frame, matches[0]);
        if (current) costume = cosine(outfit, current);
      }
    }
    const objects: Record<string, number> = {};
    let fullFrame: Float32Array | undefined;
    for (const p of shot.props) {
      const key = shot.quality + p.image;
      if (!props.has(key)) props.set(key, await feature(sharp(asset(p.image, "image").file), high));
      let current: Float32Array;
      if (p.region) {
        const [x, y, w, h] = p.region;
        if (x + w > info.width || y + h > info.height) throw Error(p.image + " 道具区域越界");
        current = await feature(image(frame).extract({
          left: Math.floor((x * width) / info.width),
          top: Math.floor((y * height) / info.height),
          width: Math.max(1, Math.floor((w * width) / info.width)),
          height: Math.max(1, Math.floor((h * height) / info.height)),
        }), high);
      } else current = fullFrame ??= await feature(image(frame), high);
      objects[p.image] = cosine(props.get(key)!, current);
    }
    results.push({
      headCrop: crop,
      portraitScore: undefined as number | undefined,
      at: +(((i + 0.5) * info.duration) / count).toFixed(2),
      faceCount: matches.length,
      mouths: matches.slice().sort((a,b)=>a.x-b.x).map(f=>+f.mouth.toFixed(3)),
      angle: matches.length === 1 ? matches[0].angle : undefined,
      costume,
      characters,
      objects,
      text,
    });
  }
  const ranks = rankPortraits(samples);
  for (const [i, sample] of samples.entries()) results[sample.index].portraitScore = ranks[i];
  // 白字叠在地图等复杂背景上时容易漏检。多帧确认字幕位置后，仅复读该行，且必须命中剧本。
  const bands = results.flatMap((f) => f.text.filter((t) => t.reason === "原片内嵌字幕" && t.confidence >= 0.9 &&
    t.text.length >= 4 && Math.abs(t.center - 0.5) < 0.08 && t.topRatio > 0.62).map((t) => t.topRatio)).sort((a, b) => a - b);
  const band = bands[Math.floor(bands.length / 2)];
  if (bands.filter((y) => Math.abs(y - band) < 0.025).length >= 2) {
    const top = Math.floor((band - 0.01) * height);
    const h = Math.min(height - top, Math.round(height * 0.058));
    for (const [i, frame] of results.entries()) {
      const prior = frame.text.find((t) => Math.abs(t.topRatio - band) < 0.025 && Math.abs(t.center - 0.5) < 0.1);
      if (prior?.reason === "原片内嵌字幕") continue;
      const offset = i * n + top * width * 3;
      const pixels = frames.subarray(offset, offset + h * width * 3);
      const line = await readLine(image({ pixels, width, height: h }).threshold(190), width, h, high ? "small" : "tiny");
      const words = line.text.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
      if (line.confidence < 0.85 || words.length < Math.max(4, prior?.text.length ?? 0) || !dialogue.includes(words)) continue;
      const match = { ...line, reason: "原片内嵌字幕", topRatio: band, center: 0.5 };
      if (prior) Object.assign(prior, match);
      else frame.text.push(match);
      if (frame.headCrop && frame.headCrop[1] + frame.headCrop[3] >= band - 0.01) frame.headCrop = undefined;
    }
  }
  const flags = new Set<string>();
  const clothesScores = results.map((f) => f.costume).filter((s) => s != null);
  if (clothesScores.length >= 3 && Math.max(...clothesScores) < 0.35) flags.add("服装区域相似度低");
  for (const name of shot.people) {
    const scores = results.map((f) => f.characters[name]).filter((v) => v != null);
    if (![name, ...(high ? shot.faceRefs[name] ?? [] : [])].some((id) => people.get(id))) flags.add(name + " 参考图未检出人脸");
    else if (!scores.length) flags.add(name + " 抽帧未检出人脸");
    else if (Math.max(...scores) < 0.36) flags.add(name + " 角色相似度低");
    else if (shot.people.length === 1 && scores.some((s, i) => s < 0.22 && scores[i - 1] < 0.22 && scores[i - 2] < 0.22))
      flags.add(name + " 角色外观可能变化");
  }
  for (const prop of shot.props) {
    const sample = prop.image === shot.anchor ? results.slice(0, 2) : results;
    if (Math.max(...sample.map((f) => f.objects[prop.image])) < (high ? 0.38 : 0.55)) flags.add(prop.image + " 道具或场景相似度低");
  }
  for (const frame of results) {
    if (frame.text.length > 1 && new Set(frame.text.map((line) => line.text)).size < frame.text.length)
      flags.add("疑似重复字幕");
    for (const line of frame.text) {
      flags.add(line.reason);
      if (line.text.length >= 4 && line.reason !== "原片内嵌字幕" && shot.prompt.includes(line.text))
        flags.add("画面出现提示词");
    }
  }
  return { frames: results, flags: [...flags] };
}
