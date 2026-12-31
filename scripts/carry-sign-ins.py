#!/usr/bin/env python3
"""Carry the saved sign-ins from OpenMausBot to Seva Bots on the same Mac (one step of the switch).

Each app locks credentials.bin with its own key in the macOS keychain, so the file cannot simply be copied. This opens
the old file with the old app's key and locks the same content with the new app's key. macOS asks the owner before it
hands over either key. Nothing secret is printed or written unlocked; the old file is only read.

  python3 scripts/carry-sign-ins.py --dry-run     which files are there, no keychain access
  python3 scripts/carry-sign-ins.py               both apps closed; Seva Bots must have been started once
"""
import argparse, ctypes, hashlib, json, os, shutil, subprocess, sys, tempfile
from pathlib import Path

SUPPORT = Path.home() / "Library/Application Support"
OLD = (SUPPORT / "openmausbot", "openmausbot Safe Storage")
NEW = (SUPPORT / "org.sevabots.app", "SevaBots Safe Storage")
KEEP_OLD = {"mcpSignInKey"}  # the copied data folder is sealed with the old one


def _crypt(op, password, data):
    """Chromium's macOS format: PBKDF2-SHA1, 1003 rounds, AES-128-CBC, IV of 16 spaces."""
    key = hashlib.pbkdf2_hmac("sha1", password.encode(), b"saltysalt", 1003, 16)
    lib = ctypes.CDLL("/usr/lib/libSystem.dylib")
    out, n = ctypes.create_string_buffer(len(data) + 32), ctypes.c_size_t(0)
    lib.CCCrypt.argtypes = [ctypes.c_uint32] * 3 + [ctypes.c_char_p, ctypes.c_size_t, ctypes.c_char_p, ctypes.c_char_p,
                                                    ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p]
    if lib.CCCrypt(op, 0, 1, key, 16, b" " * 16, data, len(data), out, len(out), ctypes.byref(n)):
        raise ValueError("the key does not fit this file")
    return out.raw[: n.value]


def unlock(blob, password):
    if not blob.startswith(b"v10"):
        raise ValueError("unknown file format")
    try:
        doc = json.loads(_crypt(1, password, blob[3:]).decode())
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ValueError("the key does not fit this file") from None
    if not isinstance(doc, dict):
        raise ValueError("unexpected content")
    return doc


def lock(doc, password):
    return b"v10" + _crypt(0, password, json.dumps(doc).encode())


def merge(old, new):
    """What the new app already saved stays, except the key the copied data folder needs."""
    return {**old, **{k: v for k, v in new.items() if not (k in KEEP_OLD and k in old)}}


def keychain(service):
    r = subprocess.run(["security", "find-generic-password", "-w", "-s", service], capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(f"no access to '{service}' in the keychain (refused, or the app was never started)")
    return r.stdout.rstrip("\n")


def carry(old_dir, new_dir, old_key, new_key):
    src, dst = Path(old_dir) / "credentials.bin", Path(new_dir) / "credentials.bin"
    old = unlock(src.read_bytes(), old_key())
    pw = new_key()
    new = unlock(dst.read_bytes(), pw) if dst.exists() else {}
    doc = merge(old, new)
    if dst.exists():
        shutil.copy2(dst, dst.with_name("credentials.bin.before-switch"))
    fd, tmp = tempfile.mkstemp(dir=new_dir)  # 0600
    with os.fdopen(fd, "wb") as f:
        f.write(lock(doc, pw))
    if unlock(Path(tmp).read_bytes(), pw) != doc:
        os.unlink(tmp)
        raise SystemExit("check failed, nothing changed")
    os.replace(tmp, dst)
    return {"ok": True, "carried": sorted(old), "alreadyThere": sorted(set(new) - set(old))}


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--dry-run", action="store_true")
    a = a.parse_args()
    if sys.platform != "darwin":
        raise SystemExit("macOS only")
    if a.dry_run:
        print(json.dumps({"old": (OLD[0] / "credentials.bin").exists(), "new": (NEW[0] / "credentials.bin").exists()}))
        return
    for d, _ in (OLD, NEW):
        if not d.is_dir():
            raise SystemExit(f"missing folder: {d.name}")
        if os.path.islink(d / "SingletonLock"):
            raise SystemExit(f"close the app that uses {d.name} first")
    print(json.dumps(carry(OLD[0], NEW[0], lambda: keychain(OLD[1]), lambda: keychain(NEW[1])), indent=1))


if __name__ == "__main__":
    main()
