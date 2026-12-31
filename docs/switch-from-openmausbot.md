# Switch from OpenMausBot to Seva Bots (one time)

Script: `scripts/migrate-from-openmausbot.py`. The source folders are only read. Tested on a made-up fixture only
(`python3 -m unittest scripts/test_switch_from_openmausbot.py`).

## Switch
1. Quit OpenMausBot (menu Quit; check no server process is left). The command refuses while its lease/pid is alive.
2. Pick an empty destination (the new app's data folder, e.g. `~/.sevabots`). Seva Bots must not have started on it.
3. Look first: `python3 scripts/migrate-from-openmausbot.py switch --src ~/.openmausbot --tasks ~/.khalsadarbar --dest DEST --dry-run`
   (lists every entry with its decision, routine/tool-server states, secret names, sign-ins to redo; changes nothing).
4. Run it, with `--pause-routines` so the two apps can never run a routine twice: same command without `--dry-run`.
5. Check: `... switch-verify --src ... --tasks ... --dest DEST` (counts, checksums, databases, permissions, routine states, source untouched). Must print `"ok": true`.
6. Both apps closed: `python3 scripts/carry-sign-ins.py` moves the locked sign-ins (credentials.bin) to Seva Bots. macOS asks the owner
   for their password twice. Then start Seva Bots on DEST. Engine and browser sign-ins come along; the report's `reSignIn` list says what does not.
7. When satisfied: `... resume-routines --dest DEST` (Seva Bots closed) puts routines back as they were.

## Going back
The source was never written. Start OpenMausBot as before. Work done in Seva Bots after the switch stays in DEST only
(it is not copied back). Do not run both apps on routines at once: if you resumed routines in Seva Bots, leave them off in OpenMausBot.
