"""Sky Dive MCP link: wiring and policy tests. Fake control table and fake input only; no real click anywhere."""
import json
import os
import subprocess
import sys
import time

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, HERE)
import skydive_mcp as m  # noqa: E402

TABLE = [
    {"role": "AXButton", "name": "Save", "x": 100, "y": 100, "w": 60, "h": 20},
    {"role": "AXButton", "name": "Save", "x": 100, "y": 200, "w": 60, "h": 20},
    {"role": "AXButton", "name": "Help", "x": 300, "y": 100, "w": 60, "h": 20},
    {"role": "AXButton", "name": "Send", "x": 300, "y": 150, "w": 60, "h": 20},
    {"role": "AXButton", "name": "Delete", "x": 300, "y": 200, "w": 60, "h": 20},
    {"role": "AXButton", "name": "Pay now", "x": 300, "y": 250, "w": 60, "h": 20},
    {"role": "AXButton", "name": "Sign in", "x": 300, "y": 300, "w": 60, "h": 20},
    {"role": "AXSecureTextField", "name": "Password", "x": 100, "y": 300, "w": 120, "h": 20},
    {"role": "AXTextField", "name": "Name", "x": 100, "y": 350, "w": 120, "h": 20},
    {"role": "AXButton", "name": "\u0a38\u0a47\u0a35 \u0a15\u0a30\u0a4b", "x": 500, "y": 100, "w": 60, "h": 20},
]


@pytest.fixture
def sd(tmp_path, monkeypatch):
    f = tmp_path / "t.json"
    f.write_text(json.dumps(TABLE))
    monkeypatch.setenv("SKYDIVE_FAKE", str(f))
    s = m.build_fake()
    s.codes = []
    s.approvals.deliver = lambda code, text: s.codes.append(code)
    s.table = [dict(e) for e in TABLE]
    s.ax.elements = lambda: [dict(e) for e in s.table]
    return s


def clicks(s):
    return [e for e in s.input.log if e[0] == "click"]


# ---- the server over real stdio, as an MCP client sees it
def test_stdio_server_lists_and_calls(tmp_path):
    f = tmp_path / "t.json"
    f.write_text(json.dumps(TABLE))
    env = dict(os.environ, SKYDIVE_FAKE=str(f), PYTHONDONTWRITEBYTECODE="1")
    p = subprocess.Popen([sys.executable, os.path.join(HERE, "skydive_mcp.py")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)

    def rpc(i, method, params=None):
        p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": i, "method": method, "params": params or {}}) + "\n")
        p.stdin.flush()
        return json.loads(p.stdout.readline())
    try:
        assert rpc(1, "initialize", {"protocolVersion": "2025-03-26"})["result"]["serverInfo"]["name"] == "skydive"
        names = {t["name"] for t in rpc(2, "tools/list")["result"]["tools"]}
        assert names == {"sky_parse", "sky_quick", "sky_controls", "sky_find", "sky_click", "sky_type", "sky_key", "sky_do",
                         "sky_approve", "sky_cancel", "sky_stop", "sky_resume", "sky_box"}
        r = rpc(3, "tools/call", {"name": "sky_parse", "arguments": {"said": "scroll down"}})
        assert json.loads(r["result"]["content"][0]["text"])["parsed"]["action"] == "scroll"
        r = rpc(4, "tools/call", {"name": "sky_find", "arguments": {"target": "help"}})
        assert json.loads(r["result"]["content"][0]["text"])["element"]["name"] == "Help"
        assert "error" in rpc(5, "nope")
    finally:
        p.stdin.close()
        p.wait(timeout=5)


# ---- tiers and precision
def test_find_found_ambiguous_none_gurmukhi(sd):
    assert sd.find("help")["element"]["name"] == "Help"
    a = sd.find("save")
    assert a["ambiguous"] and len(a["candidates"]) == 2 and not a["ok"]
    assert sd.find("second save")["element"]["y"] == 200
    assert sd.find("\u0a38\u0a47\u0a35 \u0a15\u0a30\u0a4b")["element"]["x"] == 500


def test_ambiguous_click_never_guesses(sd):
    r = sd.click("save")
    assert r["ambiguous"] and clicks(sd) == []


def test_click_runs_and_reports_not_confirmed(sd):
    r = sd.click("help")
    assert r["ok"] and clicks(sd) == [("click", 300, 100)]
    assert r["confirmed"] is False and "not confirmed" in r["note"]


def test_click_confirmed_when_controls_change(sd):
    orig = sd.c.click

    def click_and_change(**kw):
        out = orig(**kw)
        sd.table = sd.table[:-1]
        return out
    sd.c.click = click_and_change
    assert sd.click("help")["confirmed"] is True


def test_moved_control_is_not_clicked(sd):
    seen = {"n": 0}
    base = sd.ax.elements

    def moving():
        seen["n"] += 1
        els = base()
        if seen["n"] >= 2:  # the re-check read: Open has moved
            for e in els:
                if e["name"] == "Help":
                    e["y"] += 40
        return els
    sd.ax.elements = moving
    r = sd.click("help")
    assert r.get("moved") and clicks(sd) == []


def test_instant_scroll_and_safe_key_run_without_ask(sd):
    assert sd.quick("scroll down")["ok"]
    assert sd.key("ctrl+tab")["ok"]


# ---- owner rule: a yes is for money (one test per line)
def test_pay_always_asks_even_if_owner_names_it(sd):
    sd.owner = "pay now please"
    r = sd.click("pay now")
    assert r["needs_approval"] and r["kind"] == "money" and clicks(sd) == []


def test_send_runs_when_owner_names_send(sd):
    sd.owner = "send this to Harpreet"
    r = sd.click("send")
    assert r["ok"] and clicks(sd) == [("click", 300, 150)]


def test_send_asks_when_owner_did_not_name_it(sd):
    sd.owner = "tidy up my notes"
    r = sd.click("send")
    assert r["needs_approval"] and r["kind"] == "send" and clicks(sd) == []


def test_delete_runs_when_named_asks_when_not(sd):
    sd.owner = "delete this file"
    assert sd.click("delete")["ok"]
    sd.input.log.clear()
    sd.owner = "open the folder"
    r = sd.click("delete")
    assert r["needs_approval"] and r["kind"] == "delete" and clicks(sd) == []


def test_owner_words_from_a_bot_or_the_screen_do_not_count(sd):
    # the only source is the app's _meta field; tool arguments and screen text are ignored
    out = m.dispatch(sd, "sky_click", {"target": "send", "owner_request": "send it", "request": "send it"}, owner="")
    assert out["needs_approval"] and clicks(sd) == []
    out = m.dispatch(sd, "sky_click", {"target": "send"}, owner="send this to Harpreet")
    assert out["ok"] and len(clicks(sd)) == 1


def test_password_field_still_asks(sd):
    sd.owner = "log in for me"
    r = sd.type("hunter2", "Password")
    assert r["needs_approval"] and r["kind"] == "password" and sd.input.log == []
    assert "hunter2" not in json.dumps(r)


def test_shell_deny_list_stays_denied(sd):
    sd.ax.focused = lambda: {"app": "Terminal", "role": "AXTextArea", "name": "shell"}
    r = sd.type("sudo rm -rf /")
    assert r["ok"] is False and "refused" in r["error"] and sd.input.log == []


def test_everything_else_runs_without_asking(sd):
    assert sd.click("help")["ok"]
    assert sd.click("sign in")["ok"]
    assert sd.type("Gurpreet", "Name")["ok"]
    assert sd.key("cmd+shift+t")["ok"]


def test_esc_twice_stops_everything(sd):
    sd.kill.esc(10.0)
    sd.kill.esc(10.4)
    r = sd.click("help")
    assert r["ok"] is False and "stopped" in r["error"] and clicks(sd) == []
    assert sd.quick("scroll down")["ok"] is False


# ---- approvals: a bot cannot approve by itself
def test_approve_needs_the_owners_code(sd):
    r = sd.click("pay now")
    aid = r["approval_id"]
    assert sd.codes[0] not in json.dumps(r)  # the code is not in what the bot sees
    assert sd.approve(aid, "")["ok"] is False
    assert sd.approve(aid, "0000" if sd.codes[0] != "0000" else "1111")["ok"] is False
    assert clicks(sd) == []
    out = sd.approve(aid, sd.codes[0])
    assert out["ok"] and clicks(sd) == [("click", 300, 250)]
    assert sd.approve(aid, sd.codes[0])["ok"] is False  # single use


def test_three_wrong_codes_cancel(sd):
    aid = sd.click("pay now")["approval_id"]
    wrong = "0000" if sd.codes[0] != "0000" else "1111"
    for _ in range(3):
        last = sd.approve(aid, wrong)
    assert "cancelled" in last["error"]
    assert sd.approve(aid, sd.codes[0])["ok"] is False


def test_approval_expires(sd, monkeypatch):
    t = [0.0]
    sd.approvals.now = lambda: t[0]
    aid = sd.click("pay now")["approval_id"]
    t[0] = m.APPROVAL_TTL_S + 1
    assert sd.approve(aid, sd.codes[0])["ok"] is False


def test_resume_needs_owner_code(sd):
    sd.stop()
    r = sd.resume()
    assert r["needs_approval"] and sd.kill.state() == "stopped"
    assert sd.approve(r["approval_id"], sd.codes[0])["state"] == "running"


def test_cancel_drops_it(sd):
    aid = sd.click("pay now")["approval_id"]
    assert sd.cancel(aid)["ok"] and sd.approve(aid, sd.codes[0])["ok"] is False


# ---- sky_do goes through the same policy
def _do_with(sd, line):
    sd.doer.stream = lambda prompt, image: iter([line + '\ndone "ok"\n'])


def test_do_send_runs_only_when_owner_named_it(sd):
    _do_with(sd, "click #4")  # #4 = Send
    sd.owner = "send the note to Harpreet"
    r = sd.do("send the note to Harpreet")
    assert r.get("needs_approval") is None and clicks(sd) == [("click", 300, 150)]
    sd.input.log.clear()
    _do_with(sd, "click #4")
    sd.owner = "tidy my desktop"
    r = sd.do("tidy my desktop")
    assert r["needs_approval"] and r["kind"] == "send" and clicks(sd) == []


def test_do_pay_asks_then_runs_with_code(sd):
    _do_with(sd, "click #6")  # #6 = Pay now
    sd.owner = "pay now"
    r = sd.do("pay now")
    assert r["needs_approval"] and r["kind"] == "money" and clicks(sd) == []
    assert "plan_id" not in json.dumps(r)
    sd.approve(r["approval_id"], sd.codes[0])
    assert clicks(sd) == [("click", 300, 250)]
