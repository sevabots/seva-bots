// GET /api/doctor: the setup check of the whole server, for Settings' Check setup button. It is the same check a bot runs
// from chat (server/self-doctor.ts), so there is one doctor, not two. Only looks; the owner or an admin session only.
import type { RequestAuth } from "../request-auth.ts";
import { ownerOrAdmin } from "../request-auth.ts";
import type { SelfReport } from "../self-doctor.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface DoctorRouteDeps {
  report(): Promise<SelfReport>;
  allowed?(auth: RequestAuth): boolean;
}

export function createDoctorRoute(deps: DoctorRouteDeps): RouteHandler {
  return async ({ path, method, auth, res, json }) => {
    if (path !== "/api/doctor" || method !== "GET") return PASS;
    if (!(deps.allowed ?? ownerOrAdmin)(auth)) return json(res, 403, { error: "Only the owner can check this setup." });
    try { return json(res, 200, await deps.report()); }
    catch { return json(res, 500, { error: "The setup check could not run." }); }
  };
}
