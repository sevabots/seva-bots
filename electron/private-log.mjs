import { createWriteStream } from "node:fs";

export function createPrivateLogStream(file) {
  return createWriteStream(file, { flags: "a", mode: 0o600 });
}
