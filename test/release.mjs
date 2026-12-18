import { mkdirSync } from "node:fs";
import { pack } from "./package.mjs";

mkdirSync("dist", { recursive: true });
console.log(pack("dist"));
