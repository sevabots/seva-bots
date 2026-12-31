/** What the setup check (server/self-doctor.ts) found; the app's doctor screen draws it. Types only, so the app never imports server code. */
export type SelfReport = { checks: Array<{ id: string; title: string; status: "ok" | "problem" | "failed"; lines: string[]; instruction?: string }>; skipped: string[] };
