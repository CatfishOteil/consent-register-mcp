#!/usr/bin/env python3
"""Tests for the Consent Register MCP server.

Protocol tests run against the stdio server with the register HTTP
layer mocked (no network, no keys, no live appends). Hashing/refusal
tests run against the client core directly.

Run: python3 tests/test_mcp.py
"""
import hashlib
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import consent_register as cr  # noqa: E402
import consent_register_mcp as mcp  # noqa: E402

FAILURES = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        FAILURES.append(name)


# --- subject hashing / refusal -------------------------------------------
check("subject_ref is hashed",
      cr.resolve_subject_hash({"subject_ref": "operator-123"})
      == hashlib.sha256(b"operator-123").hexdigest())
check("valid subject_hash passes through",
      cr.resolve_subject_hash({"subject_hash": "a" * 64}) == "a" * 64)
for bad in ("Operator 123", "A" * 64, "a" * 63, ""):
    try:
        cr.resolve_subject_hash({"subject_hash": bad})
        check(f"raw/short/upper subject_hash refused: {bad!r}", False)
    except ValueError:
        check(f"raw/short/upper subject_hash refused: {bad!r}", True)
try:
    cr.resolve_subject_hash({"subject_hash": "a" * 64, "subject_ref": "x"})
    check("both subject forms refused", False)
except ValueError:
    check("both subject forms refused", True)

# --- mocked register ------------------------------------------------------
HEAD = {"count": 1, "head_hash": "b" * 64, "updated_at": "2026-12-20T00:00:00Z"}
REPORT = {"service_id": "selftest", "chain_length": 16, "counts": {"total_events": 16}}
VERIFY = {"verified": True, "service_id": "jerryverse", "index": 0}
RECEIPT = {"receipt": {"register": {"index": 1, "leaf_hash": "c" * 64},
                       "service_id": "selftest"}}


def fake_request(method, path, body=None, key=None):
    if path.endswith("/head"):
        return 200, dict(HEAD)
    if path.endswith("/report"):
        return 200, dict(REPORT)
    if path.startswith("/verify/"):
        return 200, dict(VERIFY)
    if path == "/events":
        assert key == "test-key", "record must present the server-side key"
        return 201, dict(RECEIPT)
    raise AssertionError(path)


cr._request = fake_request
os.environ["CONSENT_REGISTER_KEYS_JSON"] = json.dumps({"selftest": "test-key"})

# --- protocol -------------------------------------------------------------
r = mcp.handle({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                "params": {"protocolVersion": "2025-06-18"}})
check("initialize", r["result"]["serverInfo"]["name"] == "consent-register")
r = mcp.handle({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
names = [t["name"] for t in r["result"]["tools"]]
check("tools/list has the 3 tools",
      names == ["record_consent_event", "get_consent_report",
                "verify_consent_receipt"])

r = mcp.handle({"jsonrpc": "2.0", "id": 3, "method": "tools/call",
                "params": {"name": "get_consent_report",
                           "arguments": {"service_id": "selftest"}}})
check("report call (mocked register)",
      not r["result"]["isError"]
      and r["result"]["structuredContent"]["chain_length"] == 16)

r = mcp.handle({"jsonrpc": "2.0", "id": 4, "method": "tools/call",
                "params": {"name": "verify_consent_receipt",
                           "arguments": {"service_id": "jerryverse", "index": 0,
                                         "leaf_hash": "b" * 64}}})
check("verify call (mocked register)",
      not r["result"]["isError"]
      and r["result"]["structuredContent"]["verified"] is True)

r = mcp.handle({"jsonrpc": "2.0", "id": 5, "method": "tools/call",
                "params": {"name": "record_consent_event",
                           "arguments": {"service_id": "selftest",
                                         "event_type": "pending_issued",
                                         "subject_ref": "smoke-subject",
                                         "terms_version": "2026-12-19-v2.1"}}})
check("record call (mocked register)",
      not r["result"]["isError"]
      and r["result"]["structuredContent"]["recorded"] is True)

r = mcp.handle({"jsonrpc": "2.0", "id": 6, "method": "tools/call",
                "params": {"name": "record_consent_event",
                           "arguments": {"service_id": "selftest",
                                         "event_type": "conversion",
                                         "subject_hash": "not-a-hash",
                                         "terms_version": "2026-12-19-v2.1"}}})
check("record with raw identifier as subject_hash is a tool error",
      r["result"]["isError"] is True)

print("\n%d failure(s)" % len(FAILURES))
sys.exit(1 if FAILURES else 0)
