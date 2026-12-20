#!/usr/bin/env python3
"""Consent Register client core — standard library only.

Wraps the live JV Consent Register service
(https://jv-consent-register.antoinetx.workers.dev):

  POST /events                    (per-service Bearer key) append one event
  GET  /service/<id>/report       public, counts only
  GET  /service/<id>/head         public chain head
  POST /verify                    public receipt verification
  GET  /verify/<id>/<i>/<hash>    public receipt verification

Subject references are SHA-256 hashes only. Callers may pass a raw
subject reference (`subject_ref`); it is hashed here, before anything
leaves this process, and the raw value is never sent or stored. A
pre-hashed `subject_hash` must be 64 lowercase hex or it is refused —
exactly as the register refuses it.

Append pacing contract (register spec v0.1 §6): confirm the chain head
before each append and retry on 409 (a concurrent append landed first).
"""
import hashlib
import json
import os
import re
import time
import urllib.error
import urllib.request

REGISTER_BASE = os.environ.get(
    "CONSENT_REGISTER_BASE",
    "https://jv-consent-register.antoinetx.workers.dev").rstrip("/")
HASH_RE = re.compile(r"^[0-9a-f]{64}$")
EVENT_TYPES = [
    "genesis", "pending_issued", "step1_setting_verified",
    "step2_message_sent", "step3_message_sent", "conversion",
    "no_conversion", "expired_unanswered", "auto_renew_granted",
    "lapsed", "revoked",
]


def hash_subject(subject_ref):
    """SHA-256 hex of a raw subject reference. The raw value never leaves."""
    if not isinstance(subject_ref, str) or not subject_ref:
        raise ValueError("subject_ref must be a non-empty string")
    return hashlib.sha256(subject_ref.encode("utf-8")).hexdigest()


def resolve_subject_hash(arguments):
    subject_hash = arguments.get("subject_hash")
    subject_ref = arguments.get("subject_ref")
    if subject_hash is not None and subject_ref is not None:
        raise ValueError("pass only one of subject_hash or subject_ref")
    if subject_ref is not None:
        return hash_subject(subject_ref)
    if isinstance(subject_hash, str) and HASH_RE.match(subject_hash):
        return subject_hash
    raise ValueError(
        "subject_hash must be a SHA-256 hash (64 lowercase hex); raw "
        "identifiers are never accepted as subject_hash — pass them as "
        "subject_ref and they will be hashed before anything is sent")


def service_key(service_id):
    """Per-service register key, held server-side / in env only."""
    keys_json = os.environ.get("CONSENT_REGISTER_KEYS_JSON")
    if keys_json:
        try:
            keys = json.loads(keys_json)
        except json.JSONDecodeError:
            keys = {}
        if isinstance(keys, dict) and keys.get(service_id):
            return keys[service_id]
    single = os.environ.get("CONSENT_REGISTER_SERVICE_KEY")
    if single and service_id == os.environ.get(
            "CONSENT_REGISTER_SERVICE_ID", "jerryverse"):
        return single
    per = os.environ.get(
        "CONSENT_REGISTER_KEY_" + re.sub(r"[^A-Za-z0-9]", "_", service_id).upper())
    if per:
        return per
    return None


def _request(method, path, body=None, key=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    if key:
        headers["Authorization"] = "Bearer " + key
    req = urllib.request.Request(REGISTER_BASE + path, data=data,
                                 headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            payload = {"error": raw}
        return exc.code, payload


def get_head(service_id):
    status, payload = _request("GET", f"/service/{service_id}/head")
    if status != 200:
        raise ValueError(f"register head lookup failed ({status}): {payload}")
    return payload


def get_report(service_id):
    status, payload = _request("GET", f"/service/{service_id}/report")
    if status != 200:
        raise ValueError(f"register report failed ({status}): {payload}")
    return payload


def verify_receipt(arguments):
    service_id = arguments.get("service_id")
    if arguments.get("receipt"):
        receipt = arguments["receipt"]
        status, payload = _request("POST", "/verify", body=receipt)
    else:
        index = arguments.get("index")
        leaf_hash = arguments.get("leaf_hash")
        if not isinstance(service_id, str) or not service_id:
            raise ValueError("service_id is required")
        if not isinstance(index, int) or index < 0:
            raise ValueError("index must be a non-negative integer")
        if not (isinstance(leaf_hash, str) and HASH_RE.match(leaf_hash)):
            raise ValueError("leaf_hash must be a SHA-256 hash (64 lowercase hex)")
        status, payload = _request(
            "GET", f"/verify/{service_id}/{index}/{leaf_hash}")
    if status != 200:
        raise ValueError(f"register verify failed ({status}): {payload}")
    return payload


def record_event(arguments):
    service_id = arguments.get("service_id") or "jerryverse"
    event_type = arguments.get("event_type")
    if event_type not in EVENT_TYPES:
        raise ValueError(f"event_type must be one of {EVENT_TYPES}")
    subject_hash = resolve_subject_hash(arguments)
    terms_version = arguments.get("terms_version")
    if not isinstance(terms_version, str) or not terms_version:
        raise ValueError("terms_version is required")
    body = {
        "service_id": service_id,
        "event_type": event_type,
        "subject_hash": subject_hash,
        "terms_version": terms_version,
    }
    for field in ("offer_hash", "step", "context"):
        if arguments.get(field) is not None:
            body[field] = arguments[field]
    if body.get("offer_hash") is not None and not (
            isinstance(body["offer_hash"], str)
            and HASH_RE.match(body["offer_hash"])):
        raise ValueError("offer_hash must be a SHA-256 hash (64 lowercase hex)")
    if event_type == "conversion" and body.get("step") not in (1, 2, 3):
        raise ValueError("conversion events must carry step (1, 2 or 3)")
    key = service_key(service_id)
    if not key:
        raise ValueError(
            f"no register service key configured for service {service_id!r} "
            "(set CONSENT_REGISTER_KEYS_JSON or CONSENT_REGISTER_SERVICE_KEY "
            "server-side; keys are never tool inputs)")
    # Pacing contract: confirm head before append; retry on 409.
    last = None
    for attempt in range(4):
        head_before = get_head(service_id)
        status, payload = _request("POST", "/events", body=body, key=key)
        if status == 201:
            receipt = payload.get("receipt") or {}
            reg = receipt.get("register") or {}
            head_after = get_head(service_id)
            return {
                "recorded": True,
                "receipt": receipt,
                "head_before_count": head_before.get("count"),
                "head_after_count": head_after.get("count"),
                "index_confirmed_in_head": (
                    isinstance(reg.get("index"), int)
                    and head_after.get("count", 0) > reg["index"]
                    and head_after.get("head_hash") == reg.get("leaf_hash")
                    if head_after.get("count", 0) == reg.get("index", -1) + 1
                    else isinstance(reg.get("index"), int)
                    and head_after.get("count", 0) > reg["index"]),
            }
        last = (status, payload)
        if status == 409:
            time.sleep(1.5 * (attempt + 1))
            continue
        break
    status, payload = last
    raise ValueError(f"register append failed ({status}): {payload}")
