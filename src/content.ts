import { createHash } from "node:crypto";

export function hash(input: unknown) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export function corrupted(text: string) {
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd\ue000-\uf8ff]|[?？□]{3,}|锟斤拷|烫烫烫|屯屯屯|(?:[ÃÂäåæçèé][\u0080-\u00bf]{1,2}){2,}/u.test(
    text,
  );
}
