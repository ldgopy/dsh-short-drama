import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

export function validatePath(path: string, imageOnly = false) {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || (process.platform === "win32" && !/^[a-z]:[\\/][^:]+$/i.test(path)) ||
      (!/\.(jpe?g|png|webp)$/i.test(path) && (imageOnly || !/\.mp4$/i.test(path))))
    throw Error("请指定本机 JPG、PNG、WebP 绝对路径，人物素材也可使用单人 MP4");
}

export function validateAudio(path: string) {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || (process.platform === "win32" && !/^[a-z]:[\\/][^:]+$/i.test(path)) ||
      !/\.(wav|mp3)$/i.test(path)) throw Error("请指定本机 WAV、MP3 绝对路径");
}

export function hash(input: unknown) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export function corrupted(text: string) {
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd\ue000-\uf8ff]|[?？□]{3,}|锟斤拷|烫烫烫|屯屯屯|(?:[ÃÂäåæçèé][\u0080-\u00bf]{1,2}){2,}/u.test(
    text,
  );
}
