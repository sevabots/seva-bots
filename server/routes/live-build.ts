import type { LiveBuild } from "../live-build.ts";
import type { IosLive } from "../live-build-ios.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface LiveBuildRouteDeps {
  liveBuild: LiveBuild;
  ios?: IosLive;
}

const ROOT = "/api/live-build";
const ONE = /^\/api\/live-build\/([0-9a-f]{12})(?:\/(promote|reject|rebuild|restore|ios\/frame|ios\/input))?$/;

/** Owner-only: Live Build reads project folders and runs their build commands on this computer. */
export function createLiveBuildRoutes(deps: LiveBuildRouteDeps): RouteHandler {
  return async ({ path, method, auth, res, json, readBody, req }) => {
    if (path !== ROOT && !path.startsWith(`${ROOT}/`)) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Live Build is for the owner of this computer." });

    if (path === ROOT) {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      return json(res, 200, { projects: deps.liveBuild.list() });
    }
    if (path === `${ROOT}/projects`) {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req).catch(() => null) as { root?: unknown } | null;
      if (typeof body?.root !== "string" || !body.root.trim()) return json(res, 400, { error: "Send { root }: the project's full folder path." });
      try {
        return json(res, 200, { project: await deps.liveBuild.open(body.root.trim()) });
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }

    const match = ONE.exec(path);
    if (!match) return json(res, 404, { error: "not found" });
    const [, id, action] = match as unknown as [string, string, string | undefined];
    if (!action) {
      if (method === "GET") {
        const state = deps.liveBuild.state(id);
        return state ? json(res, 200, { project: state }) : json(res, 404, { error: "No open Live Build project has that id." });
      }
      if (method === "DELETE") return json(res, deps.liveBuild.close(id) ? 200 : 404, {});
      return json(res, 405, { error: "method not allowed" });
    }
    if (action === "ios/frame") {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      const frame = deps.ios ? await deps.ios.frame(id) : null;
      if (!frame) return json(res, 404, { error: "No simulator frame yet." });
      res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store" });
      res.end(frame);
      return;
    }
    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    const body = (await readBody(req).catch(() => null) ?? {}) as Record<string, unknown>;
    if (action === "ios/input") {
      if (!deps.ios) return json(res, 409, { error: "No simulator bridge on this computer." });
      const result = await deps.ios.input(id, body);
      return json(res, result.ok ? 200 : 409, result);
    }
    const revision = typeof body.revision === "string" ? body.revision : "";
    if (!/^[0-9a-f]{7,40}$/.test(revision)) return json(res, 400, { error: "Send { revision }." });
    if (action === "promote") return json(res, 200, { promoted: deps.liveBuild.promote(id, revision) });
    if (action === "reject") return json(res, 200, { rejected: deps.liveBuild.reject(id, revision, typeof body.message === "string" ? body.message.slice(0, 500) : "the page reported an error") });
    if (action === "restore") {
      const restored = await deps.liveBuild.restore(id, revision);
      if (!restored.ok) return json(res, restored.status, { error: restored.error });
      return json(res, 200, { restored: true, revision: restored.revision, project: restored.project });
    }
    return json(res, 200, { rebuilding: deps.liveBuild.rebuild(id, revision) });
  };
}
