import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { asset, ffmpeg, cachedProbe, modelWorker, writeAtomic } from "./media.ts";
import { root } from "./storage.ts";
import { modelDir, qwenPython, qwenEntry } from "./resources.ts";
import type { Shot } from "./spec.ts";
import { getJob } from "./jobStore.ts";
import { cachedSpeech, leadIn, transcriptPath, normalize, type Segment, type WordTime } from "./dialogue.ts";

const model = (name: string) => join(root, "models", name);
const sampleRate = 16000;
const { OfflineRecognizer, Vad, SpeakerEmbeddingExtractor } = createRequire(import.meta.url)("sherpa-onnx-node");
function createRecognizer() {
  return new OfflineRecognizer({
    featConfig: { sampleRate, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: model("senseVoice.onnx"), language: "zh", useInverseTextNormalization: 0 },
      tokens: model("tokens.txt"),
      numThreads: 3,
      provider: "cpu",
    },
  });
}
function createVad() {
  return new Vad(
    {
      sampleRate,
      numThreads: 1,
      provider: "cpu",
      sileroVad: {
        model: model("voiceDetect.onnx"),
        threshold: 0.42,
        minSpeechDuration: 0.16,
        minSilenceDuration: 0.24,
        windowSize: 512,
        maxSpeechDuration: 15,
      },
    },
    60,
  );
}
let recognizer: InstanceType<typeof OfflineRecognizer>;
let vad: InstanceType<typeof Vad>;
let speaker: InstanceType<typeof SpeakerEmbeddingExtractor>;
let qwen: ReturnType<typeof modelWorker> | undefined;
const voiceReferences = new Map<string, Float32Array>();
type Transcription = { text: string; words: WordTime[] };

async function decode(samples: Float32Array): Promise<Transcription> {
  recognizer ??= createRecognizer();
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate, samples });
  const decoded = await recognizer.decodeAsync(stream);
  const text = decoded.text.replace(/<\|.*?\|>/g, "").trim();
  const words: WordTime[] = [];
  for (const [i, token] of decoded.tokens.entries()) {
    const at = decoded.timestamps[i];
    if (Number.isFinite(at)) words.push({ text: token, start: at });
  }
  return { text, words };
}

function embedding(samples: Float32Array): Float32Array | undefined {
  if (samples.length < sampleRate * 1.2) return;
  speaker ??= new SpeakerEmbeddingExtractor({ model: model("campPlus.onnx"), numThreads: 2, provider: "cpu" });
  const stream = speaker.createStream();
  stream.acceptWaveform({ sampleRate, samples });
  stream.inputFinished();
  if (speaker.isReady(stream)) return speaker.compute(stream, false);
}

async function samplesOf(file: string) {
  const pcm = await ffmpeg(["-i", file, "-vn", "-ar", String(sampleRate), "-ac", "1", "-f", "f32le", "pipe:1"]);
  return new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
}

function similarity(a: Float32Array, b: Float32Array) {
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return +(dot / (Math.sqrt(aa * bb) || 1)).toFixed(3);
}

async function transcribeHigh(samples: Float32Array, ranges: number[][]) {
  qwen ??= modelWorker(qwenPython, ["-I", qwenEntry, modelDir], 1500000);
  const pcm = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const result = await qwen.request<Transcription[]>([pcm.length, ranges], pcm);
  if (!Array.isArray(result) || result.length !== ranges.length) throw Error("Qwen 语音分段数量不匹配");
  return result;
}

async function recognize(file: string, shot: Shot) {
  const saved = cachedSpeech(file, shot, true);
  if (saved) return saved;
  const cache = transcriptPath(file, shot);
  const info = await cachedProbe(file);
  if (!info.audio) {
    writeAtomic(cache, "[]");
    return [];
  }
  if (info.duration > 600) throw Error("单镜头超过 10 分钟，请先拆分后质检");
  const samples = await samplesOf(file);
  vad ??= createVad();
  const ranges: number[][] = [];
  vad.reset();
  for (let i = 0; i < samples.length; i += 512) {
    vad.acceptWaveform(samples.subarray(i, i + 512));
    if (i + 512 >= samples.length) vad.flush();
    while (!vad.isEmpty()) {
      const speech = vad.front(false);
      const a = speech.start, b = Math.min(samples.length, a + speech.samples.length);
      ranges.push([Math.max(0, a - 960), Math.min(samples.length, b + 960), a, b]);
      vad.pop();
    }
  }
  const high = shot.quality === "high" && ranges.length ? await transcribeHigh(samples, ranges) : undefined;
  const refs = new Map<string, Float32Array>();
  for (const id of new Set(shot.speakers.flatMap((s) => s.voices))) {
    const path = asset(id, "audio").file;
    const vector = voiceReferences.get(path) ?? embedding(await samplesOf(path));
    if (vector) {
      voiceReferences.set(path, vector);
      refs.set(id, vector);
    }
  }
  const result: Segment[] = [];
  function append(a: number, b: number, text: string, words?: WordTime[]) {
    const vector = refs.size ? embedding(samples.subarray(a, b)) : undefined;
    const similarities = vector && Object.fromEntries([...refs].map(([id, ref]) => [id, similarity(vector, ref)]));
    result.push({ start: a / sampleRate, end: b / sampleRate, text, words, similarities });
  }
  for (const [i, [from, to, a, b]] of ranges.entries()) {
    const { text, words } = high?.[i] ?? await decode(samples.subarray(from, to));
    if (!normalize(text)) continue;
    const start = a / sampleRate, end = b / sampleRate;
    const absolute = (t: number) => +Math.max(start, Math.min(end, from / sampleRate + t)).toFixed(3);
    const aligned = words.flatMap((word) => [...normalize(word.text)].map((char) => ({
      text: char, start: absolute(word.start), end: word.end == null ? undefined : absolute(word.end),
    })));
    const reliable = aligned.map((w) => w.text).join("") === normalize(text) &&
      aligned.every((w, j) => Number.isFinite(w.start) && (!j || w.start >= aligned[j - 1].start));
    const index = i === 0 && reliable ? leadIn(shot, aligned) : undefined;
    if (index) {
      // 字起点间隔也可能是拖音。核实中间有 120ms 低于 -40 dBFS 的停顿，再分开验声。
      const boundary = Math.round((aligned[index].start - 0.14) * sampleRate);
      const quiet = samples.subarray(boundary - 960, boundary + 960);
      if (quiet.length === 1920 && quiet.reduce((sum, x) => sum + x * x, 0) / quiet.length < 0.0001) {
        const prefix = aligned.slice(0, index), dialogue = aligned.slice(index);
        append(a, boundary, prefix.map((w) => w.text).join(""), prefix);
        append(boundary, b, dialogue.map((w) => w.text).join(""), dialogue);
        continue;
      }
    }
    append(a, b, text, reliable ? aligned : undefined);
  }
  writeAtomic(cache, JSON.stringify(result));
  return result;
}

// 按给定时间段复听成片混音。与整镜识别共用同一个常驻进程和已加载的模型。
async function hear(file: string, ranges: number[][]) {
  const result = [];
  for (const [at, duration] of ranges) {
    const pcm = await ffmpeg([
      "-ss",
      String(at),
      "-i",
      file,
      "-t",
      String(duration),
      "-vn",
      "-ar",
      String(sampleRate),
      "-ac",
      "1",
      "-f",
      "f32le",
      "pipe:1",
    ]);
    result.push(pcm.length ? (await decode(new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4))).text : "");
  }
  return result;
}

try {
  for await (const line of createInterface({ input: process.stdin })) {
    const request: { id?: number; indexes?: number[]; cuts?: { file: string; ranges: number[][] } } = JSON.parse(line);
    if (request.cuts) {
      console.log(JSON.stringify(await hear(request.cuts.file, request.cuts.ranges)));
      continue;
    }
    const { id, indexes } = request as { id: number; indexes: number[] };
    const { tasks, plan } = getJob(id);
    const result = [];
    for (const i of indexes) result.push(await recognize(tasks[i].file, plan.shots[i]));
    console.log(JSON.stringify(result));
  }
} finally {
  qwen?.close();
}
