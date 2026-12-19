import { randomUUID } from "node:crypto";
import { lstatSync, openSync, readSync, closeSync, rmSync } from "node:fs";
import { join } from "node:path";
import { validatePath } from "./content.ts";
import { register } from "./media.ts";
import { data } from "./storage.ts";

// 规划时固定素材内容，避免用户在确认前覆盖原文件导致计划静默换人。
export async function importAsset(path: string, imageOnly = false) {
  validatePath(path, imageOnly);
  const stat = lstatSync(path);
  if (!stat.isFile() || !stat.size) throw Error("素材必须为非空的本地普通文件");
  if (/\.mp4$/i.test(path)) {
    const fd = openSync(path, "r");
    try {
      const header = Buffer.alloc(12);
      if (readSync(fd, header) !== header.length || header.toString("ascii", 4, 8) !== "ftyp")
        throw Error("请提供有效的 MP4 文件");
    } finally {
      closeSync(fd);
    }
    const video = await register(undefined, path);
    return { kind: "video" as const, id: video.name };
  }
  const { default: sharp } = await import("sharp");
  const input = sharp(path);
  const meta = await input.metadata();
  if (!["jpeg", "png", "webp"].includes(meta.format) || (meta.pages ?? 1) > 1)
    throw Error("仅支持静态 JPG、PNG、WebP 图片");
  const temp = join(data, "photo" + randomUUID() + ".jpg");
  try {
    await input.rotate().resize(2048, 2048, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "white" }).jpeg({ quality: 95 }).toFile(temp);
    const image = await register(undefined, temp);
    return { kind: "image" as const, id: image.name };
  } finally {
    rmSync(temp, { force: true });
  }
}
