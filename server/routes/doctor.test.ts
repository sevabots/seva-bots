import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { SelfReport } from "../self-doctor.ts";
import { createDoctorRoute } from "./doctor.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done)))); });

const report: SelfReport = { checks: [{ id: "voice", title: "Local voice", status: "problem", lines: ["Local voice does not answer."] }], skipped: [] };

async function serve(auth: RequestAuth, run: () => Promise<SelfReport>): Promise<string> {
  const routes = [createDoctorRoute({ report: run })];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
    if (!handled) json(res, 404, { from: "other routes" });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

it("gives the owner the setup report", async () => {
  const base = await serve({ kind: "loopback", scopes: ["admin"] }, async () => report);
  const answer = await fetch(`${base}/api/doctor`);
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual(report);
});

it("refuses a session that is not the owner's or an admin's, and never runs the check for it", async () => {
  let ran = 0;
  const base = await serve({ kind: "loopback", scopes: [], trust: "service" } as RequestAuth, async () => { ran += 1; return report; });
  expect((await fetch(`${base}/api/doctor`)).status).toBe(403);
  expect(ran).toBe(0);
});

it("says plainly when the check itself fails, without the reason", async () => {
  const base = await serve({ kind: "loopback", scopes: ["admin"] }, async () => { throw new Error("secret path /Users/x"); });
  const answer = await fetch(`${base}/api/doctor`);
  expect(answer.status).toBe(500);
  expect(JSON.stringify(await answer.json())).not.toContain("/Users");
});

it("leaves other paths and methods to the next route", async () => {
  const base = await serve({ kind: "loopback", scopes: ["admin"] }, async () => report);
  expect((await fetch(`${base}/api/doctor`, { method: "POST" })).status).toBe(404);
  expect((await fetch(`${base}/api/other`)).status).toBe(404);
});
