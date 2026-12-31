// With default settings (no address of our own in the environment) none of the downloadable files is requested:
// the bundled copy is what the app uses. An env variable naming an address of our own turns one on, and only that one.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnnouncementStore } from "./announcements/feed.ts";
import { PromptsFlagStore } from "./announcements/prompts.ts";
import { ReleaseNotesStore } from "./announcements/release-notes.ts";
import { ModelManifestStore } from "./model-manifest/manifest.ts";

const dirs: string[] = [];
const dir = () => { const d = mkdtempSync(join(tmpdir(), "omb-nofetch-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const stores = (fetchMock: typeof fetch, env: NodeJS.ProcessEnv) => {
  const common = { dataDir: dir(), env, fetch: fetchMock, log: () => {} };
  return {
    announcements: new AnnouncementStore(common),
    releases: new ReleaseNotesStore(common),
    prompts: new PromptsFlagStore(common),
    manifest: new ModelManifestStore(common),
  };
};

describe("downloadable files", () => {
  it("make no request at all by default, however often a page asks", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    const s = stores(fetchMock as never, {});
    for (let i = 0; i < 3; i++) {
      await s.announcements.ready(); await s.announcements.refresh({ force: true });
      await s.releases.ready(); await s.releases.refresh({ force: true });
      await s.prompts.ready(); await s.prompts.refresh({ force: true });
      await s.manifest.refresh({ force: true });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ask only the address of our own that the environment names", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    const s = stores(fetchMock as never, { OMB_RELEASES_URL: "https://files.example.test/r.json" });
    await s.announcements.refresh({ force: true });
    await s.prompts.refresh({ force: true });
    await s.manifest.refresh({ force: true });
    expect(fetchMock).not.toHaveBeenCalled();
    await s.releases.refresh({ force: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls as unknown as unknown[][])[0][0]).toBe("https://files.example.test/r.json");
  });
});
