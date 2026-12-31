# Sky Dive MCP link

A thin stdio MCP server over the existing Sky Dive Python code (`live7/`, copied from `~/agent7` main, see
`SOURCE_COMMIT.txt`: bb17483b5ca0, screen code last changed in f20dd91). Nothing was rewritten. `ax7`, `screen7`, `do7`,
`gate7`, `kill7`, `tap7`, `privacy7`, `instant7`, `lines7`, `clock7`, `hands7`, `livescreen7`, `quick_tools` are the originals.

## Settings entry (Settings -> MCP servers -> Run a command, or paste this block)
```json
{"mcpServers": {"skydive": {"command": "python3", "args": ["<repo>/skydive/skydive_mcp.py"], "env": {"SEVEN_GLIDE_MS": "0"}}}}
```
The app keeps the command running between tasks (one long-lived process). To let the owner's words reach the policy,
the app must add `"_meta": {"skydive/owner_request": "<the owner's own request>"}` to each `tools/call`.

## Needs
- Python 3.9+ (system `python3` is enough). No package for the server itself.
- Vision and `sky_do` model tiers: `pip install google-genai` and the key variable `GOOGLE_API_KEY` (env, or the
  `GOOGLE_API_KEY=` line in `~/.hermes/.env`). Without them those tiers return a clear error; instant and controls work.
- macOS asks Accessibility (and Screen Recording for the vision frames) for the app that starts the server: the Seva Bots
  app (the process that launches `python3`). Same single permission the app already asks for.

## Tools
sky_parse, sky_quick, sky_controls, sky_find, sky_click, sky_type, sky_key, sky_do, sky_approve, sky_cancel, sky_stop, sky_resume.
Tiers: instant (no model) -> controls by name (no screenshot) -> vision. An ambiguous name returns candidates, never a guess.
Before a click the control is re-read: same name, role and place (3 pt), else nothing is clicked ("moved"). After a click the
controls are read back; if nothing changed the reply says "not confirmed".

## When the owner is asked (link layer, policy.py; gate7 unedited)
Money: always. Password field: always. Send or delete: only when the owner's own request does not name that action.
Shell deny list: refused. Esc twice: stops. Everything else runs.

## Approvals
`needs_approval` gives the bot an `approval_id` and a reason, never the 4-digit code. The code goes to the owner as a macOS
notification. `sky_approve` needs it, so a bot learns it only if the owner tells it in chat. Single use, expires in 120 s,
3 wrong codes cancel it, it runs only the stored action. Limit: a bot that can read the owner's screen could read the
notification; the server cannot stop that. `sky_resume` after a stop needs the code too.

## Tests
    cd skydive && python3 -m pytest -p no:cacheprovider -q tests/link
    python3 -m pytest -p no:cacheprovider -q tests/live7 --deselect <6 wiring/google tests, listed in the commit message>
    python3 bench_link.py 200

## Thought box (second commit)
A small box follows the cursor: "1/3 ਦਬਾ ਰਿਹਾ ਹਾਂ: Send", "ਤੁਹਾਡੀ ਹਾਂ ਦੀ ਉਡੀਕ: ...", "ਹੋ ਗਿਆ" or the stop reason. `thought.py` builds the text from
lines Sky Dive already has (plan lines, gate/policy reason, kill state): no model call. Punjabi by default; English with
`SKYDIVE_BOX_LANG=en` or tool `sky_box {lang:"en"}`. Off: `SKYDIVE_BOX=off` or `sky_box {on:false}`. Typed text, password
names and 4+ digit runs (the approval code) are never sent. The helper `overlay/overlay.py` is a separate process
(click-through, no focus, excluded from screenshots); a missing, dead or full helper is ignored, never an error.
The server default is now `SEVEN_GLIDE_MS=0`: the click is not delayed and the overlay draws the movement.
Pictures of the overlay page over a fixture: docs/thought-box-run.png, docs/thought-box-wait.png.
Overhead: `python3 bench_box.py 200`.

## When macOS allows chosen apps only
With "Choose Apps" (System & App Protection Override) macOS drops posted mouse and key events, so `press.py` presses named
buttons directly. Typing, keys, scrolling, x/y clicks and `sky_do` return `limited: true` instead of a false ok. The Esc-twice
stop and the pause on owner input also need the full override; `sky_stop` works in both.
