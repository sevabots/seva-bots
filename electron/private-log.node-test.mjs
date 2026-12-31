import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createPrivateLogStream } from "./private-log.mjs";

test("server logs are private at creation and append across launches", async () => {
  const directory = await mkdtemp(join(tmpdir(), "seva-private-log-"));
  try {
    const file = join(directory, "server.log");
    for (const text of ["first\n", "second\n"]) {
      const stream = createPrivateLogStream(file);
      stream.end(text);
      await once(stream, "close");
    }
    assert.equal(await readFile(file, "utf8"), "first\nsecond\n");
    if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
