# Off: needs our own server

Seva Bots runs fully on the person's computer. These features need a server of our own, none is planned, and they are
**off by default**. Do not turn one on by pointing it at an upstream host.

| Feature | Where | State |
|---|---|---|
| Bug and `@devs` reports | `server/devs-report-send.ts` (`PRODUCTION_CLOUD_ORIGIN`) | off: no address, reports stay local |
| Accounts / companion sign-in | `electron/companion-account-service.mjs` (`DEFAULT_COMPANION_CONTROL_PLANE_URL`) | off: no default |
| Clock check | `server/cloud-clock.ts` (`CLOCK_HOSTS`) | off: empty list, "too-few", clock untouched |
| Phone relay (`relayN.sevabots.com`) | `src/components/PhoneDevicesSection.tsx` (`relayOffer`) | off: hidden, routes default to off |
| Work sign-in (organization admin) | `src/lib/onboarding.ts` (`organizationOffer`) | off: hidden, no default address |
| Connected-apps broker | `electron/managed-composio.mjs` | off: only an explicit `OMB_COMPOSIO_BROKER_URL` |

`server/no-upstream-requests.e2e.test.ts` fails if a default server contacts an upstream host.

| Downloaded files: announcements, release notes, upgrade-prompt switch, thread-rows switch, model list | `OMB_ANNOUNCEMENTS_URL`, `OMB_RELEASES_URL`, `OMB_PROMPTS_URL`, `OMB_THREAD_ROWS_FLAG_URL`, `OMB_MODEL_MANIFEST_URL` | off: the copy bundled with the release is used and nothing is requested until one of these names an address of our own |
| Cloud, plans, trial and sponsor offers | `src/lib/feature-flags.ts` (`promotionsEnabled`) | off: the built-in brand hides every offer (first-chat step and chip, Cloud popups, upgrade cards, ModelGo card) |

`server/no-upstream-requests.e2e.test.ts` records whole URLs and fails on any address whose path names the upstream project
(`milind-soni`, `openmausbot`), on any host; `server/no-default-fetch.test.ts` checks that the files above are not requested without an address.

## Outside hosts the app contacts

None of these is the upstream project. A default start of the server asks for exactly these and nothing else:

| Address | Why |
|---|---|
| `http://127.0.0.1:<port>/...` (Ollama 11434, LM Studio 1234, 52415, 8000, 8080, 8888) | looks for a local model server on this computer |
| `https://registry.npmjs.org/@openai/codex/latest` (and the other AI command-line tools) | update check for the AI command-line tools |
| `google.com` / `gstatic.com` favicon requests | site icons, asked by the page when a link is shown; not by the server |
| `https://github.com/vercel-labs/agent-browser/releases/...` | the browser engine, hash-pinned, downloaded only when the browser is first used |
| `https://github.com/milind-soni/OpenMausBot/releases/download/browser-engine-v0.36.0-omb.1/...exe` | Windows browser engine only, hash-pinned (`sha256` in `server/browser-engine-release.ts`), fetched only when a Windows computer first needs it. Left as it is until we publish our own build; it is the one remaining address that names the upstream project |
| `https://raw.githubusercontent.com/sevabots/seva-bots-teams/...` | the team library, only when a person opens it |

## Cloud addresses

`CLOUD_ORIGIN` and both `STAGING_CLOUD_ORIGIN` constants are reserved `.invalid` names: they never resolve, so nothing
can reach an upstream host even if code that uses them runs. `electron/no-upstream-hosts.node-test.mjs` checks this.

## Step 2 removal list

- `connector/install.sh` (installs from an upstream host).
