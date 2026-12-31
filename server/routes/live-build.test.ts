import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LiveBuildProjectState } from "../../shared/live-build.ts";
import { createLiveBuild, toolWriteFrom, type LiveBuild } from "../live-build.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createLiveBuildRoutes } from "./live-build.ts";
import { PASS, type RouteContext } from "./pass.ts";

const running: LiveBuild[] = [];
afterEach(() => { for (const one of running.splice(0)) one.stop(); });

const owner: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };
const member: RequestAuth = { kind: "loopback", scopes: ["client"] };

function setup() {
  const frames: LiveBuildProjectState[] = [];
  const liveBuild = createLiveBuild({
    dataDir: mkdtempSync(join(tmpdir(), "lb-route-data-")), settleMs: 100, onState: (project) => frames.push(project),
    runCommand: async (command, cwd) => {
      if (command !== "build") return { ok: true, output: "" };
      const html = readFileSync(join(cwd, "src", "index.html"), "utf8");
      if (html.includes("BROKEN")) return { ok: false, output: "SyntaxError: Unexpected token" };
      mkdirSync(join(cwd, "dist"), { recursive: true });
      writeFileSync(join(cwd, "dist", "index.html"), html);
      return { ok: true, output: "" };
    },
  });
  running.push(liveBuild);
  const route = createLiveBuildRoutes({ liveBuild });
  const call = async (path: string, method = "GET", auth: RequestAuth = owner, body?: unknown) => {
    const json = vi.fn();
    const out = await route({ path, method, auth, res: {} as never, req: {} as never, json, readBody: async () => body } as unknown as RouteContext);
    return { out, json };
  };
  return { liveBuild, frames, call };
}

function project() {
  const root = mkdtempSync(join(tmpdir(), "lb-route-project-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "index.html"), "<html><head></head><body>one</body></html>");
  writeFileSync(join(root, "livebuild.json"), JSON.stringify({ build: "build", out: "dist" }));
  return root;
}

async function until<T>(read: () => T | undefined, ms = 8_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((done) => setTimeout(done, 50));
  }
}

describe("Live Build routes", () => {
  it("leaves other paths alone and answers only to the owner", async () => {
    const { call } = setup();
    expect((await call("/api/bots")).out).toBe(PASS);
    const refused = await call("/api/live-build", "GET", member);
    expect(refused.json).toHaveBeenCalledWith(expect.anything(), 403, expect.objectContaining({ error: expect.stringContaining("owner") }));
    expect((await call("/api/live-build")).json).toHaveBeenCalledWith(expect.anything(), 200, { projects: [] });
  });

  it("opens a folder, streams its state as livebuild frames, names the bot that wrote a file, and closes it", async () => {
    const { liveBuild, frames, call } = setup();
    const root = project();
    const opened = await call("/api/live-build/projects", "POST", owner, { root });
    const { project: state } = opened.json.mock.calls[0]![2] as { project: LiveBuildProjectState };
    await until(() => frames.find((frame) => frame.candidate));

    const write = toolWriteFrom({ id: "m1", at: Date.now(), kind: "activity", tool: { name: "Write", input: JSON.stringify({ file_path: join(root, "src", "index.html") }) } }, "t1", () => ({ id: "b1", name: "Builder" }));
    liveBuild.noteToolWrite(write!);
    writeFileSync(join(root, "src", "index.html"), "<html><head></head><body>two</body></html>");
    const changed = await until(() => frames.find((frame) => frame.changes.some((change) => change.botName === "Builder")));
    expect(changed.changes[0]).toMatchObject({ file: "src/index.html", botName: "Builder", attributed: true });

    const got = await call(`/api/live-build/${state.id}`);
    expect(got.json).toHaveBeenCalledWith(expect.anything(), 200, { project: expect.objectContaining({ id: state.id }) });
    expect((await call(`/api/live-build/${state.id}`, "DELETE")).json).toHaveBeenCalledWith(expect.anything(), 200, {});
    expect((await call(`/api/live-build/${state.id}`)).json).toHaveBeenCalledWith(expect.anything(), 404, expect.anything());
  }, 20_000);

  it("refuses a missing folder and a malformed revision", async () => {
    const { call } = setup();
    expect((await call("/api/live-build/projects", "POST", owner, { root: "/no/such/folder" })).json).toHaveBeenCalledWith(expect.anything(), 400, expect.anything());
    expect((await call("/api/live-build/projects", "POST", owner, {})).json).toHaveBeenCalledWith(expect.anything(), 400, expect.anything());
    expect((await call("/api/live-build/abcdef012345/promote", "POST", owner, { revision: "../x" })).json).toHaveBeenCalledWith(expect.anything(), 400, expect.anything());
  });
  it("serves the simulator frame and input only to the owner, and answers plainly without a bridge", async () => {
    const { liveBuild } = setup();
    const writeHead = vi.fn(); const end = vi.fn(); const json = vi.fn();
    const ios = { frame: async (id: string) => (id === "abcdef012345" ? Buffer.from([0xff, 0xd8]) : null), input: async () => ({ ok: true }) } as never;
    const route = createLiveBuildRoutes({ liveBuild, ios });
    const ask = (path: string, method: string, auth: RequestAuth) => route({ path, method, auth, res: { writeHead, end } as never, req: {} as never, json, readBody: async () => ({ type: "tap" }) } as unknown as RouteContext);
    await ask("/api/live-build/abcdef012345/ios/frame", "GET", owner);
    expect(writeHead).toHaveBeenCalledWith(200, expect.objectContaining({ "content-type": "image/jpeg" }));
    await ask("/api/live-build/abcdef012345/ios/frame", "GET", member);
    expect(json).toHaveBeenLastCalledWith(expect.anything(), 403, expect.anything());
    await ask("/api/live-build/abcdef000000/ios/frame", "GET", owner);
    expect(json).toHaveBeenLastCalledWith(expect.anything(), 404, expect.anything());
    await ask("/api/live-build/abcdef012345/ios/input", "POST", owner);
    expect(json).toHaveBeenLastCalledWith(expect.anything(), 200, { ok: true });
    const bare = createLiveBuildRoutes({ liveBuild });
    await bare({ path: "/api/live-build/abcdef012345/ios/input", method: "POST", auth: owner, res: {} as never, req: {} as never, json, readBody: async () => ({}) } as unknown as RouteContext);
    expect(json).toHaveBeenLastCalledWith(expect.anything(), 409, expect.anything());
  });

  it("restores an earlier revision via POST /:id/restore for the owner only", async () => {
    const { frames, call } = setup();
    const root = project();
    const opened = await call("/api/live-build/projects", "POST", owner, { root });
    const { project: state } = opened.json.mock.calls[0]![2] as { project: LiveBuildProjectState };
    const first = await until(() => frames.find((frame) => frame.candidate));
    const rev1 = first.candidate!;

    writeFileSync(join(root, "src", "index.html"), "<html><head></head><body>two</body></html>");
    await until(() => frames.find((frame) => frame.revisions.length >= 2));

    expect((await call(`/api/live-build/${state.id}/restore`, "POST", member, { revision: rev1 })).json).toHaveBeenCalledWith(expect.anything(), 403, expect.anything());
    expect((await call(`/api/live-build/${state.id}/restore`, "POST", owner, { revision: "../bad" })).json).toHaveBeenCalledWith(expect.anything(), 400, expect.anything());
    expect((await call(`/api/live-build/${state.id}/restore`, "POST", owner, { revision: "0000000000" })).json).toHaveBeenCalledWith(expect.anything(), 404, expect.anything());

    const res = await call(`/api/live-build/${state.id}/restore`, "POST", owner, { revision: rev1 });
    expect(res.json).toHaveBeenCalledWith(expect.anything(), 200, expect.objectContaining({ restored: true, project: expect.objectContaining({ id: state.id }) }));
    expect(readFileSync(join(root, "src", "index.html"), "utf8")).toContain("one");
  }, 20_000);
});
