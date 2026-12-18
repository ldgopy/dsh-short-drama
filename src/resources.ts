import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";

export const home = process.env.DRAMA_HOME || join(homedir(), ".dshShortDrama");
if (!isAbsolute(home)) throw Error("DRAMA_HOME 必须为绝对路径");
export const modelDir = join(home, "models");
export const fontDir = join(home, "fonts");
export const qwenEnv = join(home, "qwenEnv");
export const qwenPython = join(qwenEnv, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
export const qwenEntry = join(import.meta.dirname, "../src/qwenSpeech.py");

const speechModels = [
  {
    dir: "qwenAsr", repo: "Qwen3-ASR-0.6B", revision: "5eb144179a02acc5e5ba31e748d22b0cf3e303b0",
    files: [
      ["chat_template.json", 1161, "75a8cfca24f00de72d796fbfed6858fc9614ef3dabd8696684cc3bc03a9c58ff"],
      ["config.json", 6193, "76d3ae4601ce939830b2517f4a6cadb86cc51316c3900af6b020b051c21a478c"],
      ["generation_config.json", 142, "1da527824d81e07118facff437e03f2e24a23311e3bdeb2368973fe77e5f275c"],
      ["merges.txt", 1671853, "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5"],
      ["model.safetensors", 1876091704, "79d6cbd4c98c7bbffe9db2edac07f56cd6637d0d5944b27f6c2b8353840323ea"],
      ["preprocessor_config.json", 330, "45e120a4eda2c20c5d7f2ea9354e63536bf35e27aa573fb7cdf78017b378770d"],
      ["tokenizer_config.json", 12487, "4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c"],
      ["vocab.json", 2776833, "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"],
    ],
  },
  {
    dir: "qwenAlign", repo: "Qwen3-ForcedAligner-0.6B", revision: "c7cbfc2048c462b0d63a45797104fc9db3ad62b7",
    files: [
      ["chat_template.json", 1161, "75a8cfca24f00de72d796fbfed6858fc9614ef3dabd8696684cc3bc03a9c58ff"],
      ["config.json", 5982, "d616c65d46c4b90bdc651b0a0963ea932732241140f337f9bb6b0335a9c8ef09"],
      ["generation_config.json", 115, "948d089b23bca1d214e768d59c4438365665f52ec6d33678f4062206b3fbbb8c"],
      ["merges.txt", 1671853, "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5"],
      ["model.safetensors", 1835544544, "47831d0e82f96b20e9034dba01a075ee06436654719f6a68289e49f1b65ce0e7"],
      ["preprocessor_config.json", 330, "45e120a4eda2c20c5d7f2ea9354e63536bf35e27aa573fb7cdf78017b378770d"],
      ["tokenizer_config.json", 12666, "3ab80063f8511deb9566e6ad438d17b7a6277fcffd52d92854112f19d36bd81c"],
      ["vocab.json", 2776833, "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"],
    ],
  },
] as const;

export const resources = [
  ...speechModels.flatMap((item) => item.files.map(([file, size, sha256]) => ({
    name: item.dir + "/" + file, size, sha256, high: true,
    urls: [
      "https://modelscope.cn/models/Qwen/" + item.repo + "/resolve/master/" + file,
      "https://huggingface.co/Qwen/" + item.repo + "/resolve/" + item.revision + "/" + file,
    ],
  }))),
  {
    name: "notoSans.otf", size: 16437364,
    sha256: "2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b",
    urls: [
      "https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf",
    ],
  },
  {
    name: "senseVoice.onnx", size: 237115547,
    sha256: "12ca1a2ae7ecf3e0019ef2822307ee0b5cadc9196569e379b4c4026f8205276d",
    urls: [
      "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09/resolve/355f4d4884d8afd08aef04b9007a8556d7b463b2/model.int8.onnx",
    ],
  },
  {
    name: "tokens.txt", size: 315894,
    sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
    urls: [
      "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09/resolve/355f4d4884d8afd08aef04b9007a8556d7b463b2/tokens.txt",
    ],
  },
  {
    name: "voiceDetect.onnx", size: 643854,
    sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
    urls: [
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
    ],
  },
  {
    name: "faceDetect.onnx", size: 232589,
    sha256: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    urls: [
      "https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx",
      "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
    ],
  },
  {
    name: "faceMatch.onnx", size: 38696353,
    sha256: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
    urls: [
      "https://huggingface.co/opencv/face_recognition_sface/resolve/main/face_recognition_sface_2021dec.onnx",
      "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
    ],
  },
  {
    name: "props.onnx", size: 13964571,
    sha256: "c0c3f76d93fa3fd6580652a45618618a220fced18babf65774ed169de0432ad5",
    urls: [
      "https://huggingface.co/onnxmodelzoo/mobilenetv2-12/resolve/23a2a25eaaa6fcd61865414c8a1acf13dda66b7a/mobilenetv2-12.onnx",
      "https://media.githubusercontent.com/media/onnx/models/main/validated/vision/classification/mobilenet/model/mobilenetv2-12.onnx",
    ],
  },
  {
    name: "campPlus.onnx", size: 28281139,
    sha256: "e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25",
    urls: ["https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/7829dca2f727a909e19d85983779c16db91a8f98/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx"],
  },
  {
    name: "tinyDetect.onnx", size: 1780590,
    sha256: "193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8",
    urls: ["https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det_onnx/resolve/2ba1506c0380b8f0b03dd142459aac66d4421f6c/inference.onnx"],
  },
  {
    name: "tinyRead.onnx", size: 4462639,
    sha256: "9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6",
    urls: ["https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30/inference.onnx"],
  },
  {
    name: "smallDetect.onnx", size: 9880512,
    sha256: "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e",
    urls: ["https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx/resolve/28fe5895c24fd108c19eb3e8479f4ab385fbfc62/inference.onnx"],
    high: true,
  },
  {
    name: "smallRead.onnx", size: 21159378,
    sha256: "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634",
    urls: ["https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.onnx"],
    high: true,
  },
  {
    name: "dinoSmall.onnx", size: 24446700,
    sha256: "c179f8f7f592449c4c1bca4cd124a7538021428c5ffb89afde9503935b197efb",
    urls: ["https://huggingface.co/onnx-community/dinov2-small/resolve/8b1f705a3a7f6f062f6bdd21986c1583d3ef105d/onnx/model_quantized.onnx"],
    high: true,
  },
  {
    name: "tinyRead.yml", size: 55571,
    sha256: "66170210bad538e83fff3c4a3867e547d6bf20b50d64b20347c4b913f3034ea1",
    urls: ["https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_rec_onnx/resolve/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30/inference.yml"],
  },
  {
    name: "smallRead.yml", size: 150579,
    sha256: "ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1",
    urls: ["https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.yml"],
    high: true,
  },
];

export type Quality = "light" | "high";
export type Resource = (typeof resources)[number];

export async function verified(file: string, item: Resource) {
  if (statSync(file, { throwIfNoEntry: false })?.size !== item.size) return false;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex") === item.sha256;
}

export function selectedResources(quality: Quality) {
  return resources.filter((r) => !r.high || quality === "high");
}

export function resourcePath(name: string) {
  return join(name.endsWith(".otf") ? fontDir : modelDir, name);
}

export function requireModels(quality: Quality = "light") {
  if (quality === "high" && (!existsSync(qwenPython) || !existsSync(join(qwenEnv, "ready"))))
    throw Error("高质量语音环境未就绪，请先运行 npm run setup -- --high");
  const missing = selectedResources(quality).filter((r) => statSync(resourcePath(r.name), { throwIfNoEntry: false })?.size !== r.size);
  if (missing.length) throw Error("缺少质检资源，请运行 npm run setup" + (quality === "high" ? " -- --high" : "") + "。缺少 " + missing.map((r) => r.name).join("、"));
}
