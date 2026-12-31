"""Shared test setup for live7.

start_server() keeps a chat log in ~/.seven/chats unless SEVEN_CHATLOG=0. Tests that start a
server must not write fake turns ("Hello from offline 7.") into the owner's real chat history
(seen 2026-12-07). Tests that check the chat log build their own ChatLog in tmp_path.
"""
import pytest


@pytest.fixture(autouse=True)
def _no_real_chatlog(monkeypatch):
    monkeypatch.setenv("SEVEN_CHATLOG", "0")
