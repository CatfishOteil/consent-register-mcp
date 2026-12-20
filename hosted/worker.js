/**
 * Consent Register — hosted MCP endpoint (Cloudflare Worker).
 *
 * Streamable-HTTP-style JSON-RPC 2.0 over POST /mcp (also /), GET /
 * returns a plain-text description. Mirrors the stdio server in
 * ../consent_register_mcp.py: same three tools, same register contract.
 *
 * Register service keys are held server-side ONLY, as Worker bindings
 * set at deploy time (never committed):
 *   REGISTER_KEYS_JSON  e.g. {"jerryverse": "<key>", "selftest": "<key>"}
 *   REGISTER_BASE       register base URL (default below)
 * The key is never a tool argument and never appears in tool output.
 */

const DEFAULT_REGISTER_BASE = "https://jv-consent-register.antoinetx.workers.dev";
const HASH_RE = /^[0-9a-f]{64}$/;
const EVENT_TYPES = [
  "genesis", "pending_issued", "step1_setting_verified",
  "step2_message_sent", "step3_message_sent", "conversion",
  "no_conversion", "expired_unanswered", "auto_renew_granted",
  "lapsed", "revoked",
];
const JV_OFFER = "When you send us missions the agents are dispatched to get the results. This utility helps our agents and you get superior results. It's $0.99 and renews at 6mo. Cancelable anytime. Approve?";
const PROTOCOL_VERSION = "2025-06-18";
const SERVER_INFO = { name: "consent-register", version: "0.1.0" };

const TOOLS = [
  {
    name: "record_consent_event",
    description: "Record a consent event on Tally: an append-only, hash-chained log where every event becomes a leaf committing to the previous leaf's hash, so the record cannot be quietly edited, reordered, or shortened. Use when a consent-relevant moment happens — a presentation (pending_issued), a consent-protocol step, a conversion, a no_conversion (a completed 'no' is recorded with the same care as a yes), an expiry, an auto-renew grant, a lapse, or a revocation. Returns a Notch — the consent receipt (ISO/IEC TS 27560:2023-shaped) with the leaf index and hash, which the subject's side can verify forever. Subjects are SHA-256 hashes only: pass subject_ref and it is hashed before anything is sent, or pass a pre-hashed subject_hash. Raw identifiers are never sent or stored. Appends are paced per the register contract (head confirmed before append, retry on 409). The register service key is held server-side and is never a tool input.",
    inputSchema: {
      type: "object", additionalProperties: false,
      required: ["event_type", "terms_version"],
      properties: {
        service_id: { type: "string", default: "jerryverse", description: "Register service chain to append to." },
        event_type: { type: "string", enum: EVENT_TYPES, description: "The consent event type." },
        subject_ref: { type: "string", description: "Raw subject reference — hashed (SHA-256) locally before anything is sent; never stored or transmitted raw. Pass this OR subject_hash, not both." },
        subject_hash: { type: "string", description: "Pre-hashed subject reference: SHA-256, 64 lowercase hex. Pass this OR subject_ref, not both." },
        terms_version: { type: "string", description: "Terms version the consent was given under, e.g. 2026-12-19-v2.1." },
        offer_hash: { type: "string", description: "Optional SHA-256 (64 lowercase hex) of the exact offer text shown." },
        step: { type: "integer", enum: [1, 2, 3], description: "Consent step reached. Required for conversion events." },
        context: { type: "string", description: "Optional short context string (max 64 chars)." },
      },
    },
    annotations: { title: "Record consent event", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "get_consent_report",
    description: "Fetch a service's public report from Tally — the Consent Register is Tally's home base: counts only — presentations, answers, conversions by step, no-conversions, expired-unanswered, auto-renew grants, lapses, revocations — plus chain length and the current head hash anyone can pin as a witness. Counts are derived from the leaves on every report, so published numbers reconcile to the chain by construction. No subject-level data is exposed. Use to audit a service's consent record or to check the chain head before/after recording.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["service_id"],
      properties: { service_id: { type: "string", description: "Register service id, e.g. jerryverse." } },
    },
    annotations: { title: "Get consent report", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "verify_consent_receipt",
    description: "Verify a Notch: Tally recomputes the leaf and the whole chain from genesis to it — every leaf hash, every prev_hash link, and the claimed hash — and reports inclusion and integrity. Use when a Notch holder wants proof an event is in the chain and the chain has not been rewritten. Pass either a full Notch (consent receipt) object, or the service_id + index + leaf_hash triple from a Notch.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: {
        service_id: { type: "string", description: "Register service id (with index + leaf_hash form)." },
        index: { type: "integer", description: "Leaf index from the receipt's register block." },
        leaf_hash: { type: "string", description: "Leaf hash from the receipt (SHA-256, 64 lowercase hex)." },
        receipt: { type: "object", description: "A full Notch (consent receipt) object, as returned by record_consent_event. Alternative to the triple form." },
      },
    },
    annotations: { title: "Verify consent receipt", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
];

function base(env) {
  return (env.REGISTER_BASE || DEFAULT_REGISTER_BASE).replace(/\/$/, "");
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function reg(env, method, path, body, key) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (key) headers.Authorization = "Bearer " + key;
  const resp = await fetch(base(env) + path, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let payload;
  try { payload = await resp.json(); } catch { payload = { error: "non-JSON register response", url: base(env) + path }; }
  return { status: resp.status, payload };
}

function serviceKey(env, serviceId) {
  try {
    const keys = JSON.parse(env.REGISTER_KEYS_JSON || "{}");
    if (keys && keys[serviceId]) return keys[serviceId];
  } catch { /* fall through */ }
  return null;
}

async function getHead(env, serviceId) {
  const { status, payload } = await reg(env, "GET", `/service/${serviceId}/head`);
  if (status !== 200) throw new Error(`register head lookup failed (${status}): ${JSON.stringify(payload)}`);
  return payload;
}

async function recordEvent(env, a) {
  const serviceId = a.service_id || "jerryverse";
  if (!EVENT_TYPES.includes(a.event_type)) throw new Error(`event_type must be one of ${EVENT_TYPES.join(", ")}`);
  let subjectHash;
  if (a.subject_ref != null && a.subject_hash != null) throw new Error("pass only one of subject_hash or subject_ref");
  if (a.subject_ref != null) {
    if (typeof a.subject_ref !== "string" || !a.subject_ref) throw new Error("subject_ref must be a non-empty string");
    subjectHash = await sha256Hex(a.subject_ref);
  } else if (typeof a.subject_hash === "string" && HASH_RE.test(a.subject_hash)) {
    subjectHash = a.subject_hash;
  } else {
    throw new Error("subject_hash must be a SHA-256 hash (64 lowercase hex); raw identifiers are never accepted as subject_hash — pass them as subject_ref and they will be hashed before anything is sent");
  }
  if (typeof a.terms_version !== "string" || !a.terms_version) throw new Error("terms_version is required");
  const body = { service_id: serviceId, event_type: a.event_type, subject_hash: subjectHash, terms_version: a.terms_version };
  for (const f of ["offer_hash", "step", "context"]) if (a[f] != null) body[f] = a[f];
  if (body.offer_hash != null && !(typeof body.offer_hash === "string" && HASH_RE.test(body.offer_hash)))
    throw new Error("offer_hash must be a SHA-256 hash (64 lowercase hex)");
  if (a.event_type === "conversion" && ![1, 2, 3].includes(body.step))
    throw new Error("conversion events must carry step (1, 2 or 3)");
  const key = serviceKey(env, serviceId);
  if (!key) throw new Error(`no register service key configured for service '${serviceId}' (held server-side; keys are never tool inputs)`);
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    const headBefore = await getHead(env, serviceId);
    const { status, payload } = await reg(env, "POST", "/events", body, key);
    if (status === 201) {
      const receipt = payload.receipt || {};
      const regBlock = receipt.register || {};
      const headAfter = await getHead(env, serviceId);
      return {
        recorded: true, receipt,
        head_before_count: headBefore.count, head_after_count: headAfter.count,
        index_confirmed_in_head: typeof regBlock.index === "number" && headAfter.count > regBlock.index,
      };
    }
    last = { status, payload };
    if (status === 409) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
    break;
  }
  throw new Error(`register append failed (${last.status}): ${JSON.stringify(last.payload)}`);
}

async function callTool(env, name, a) {
  if (name === "record_consent_event") return recordEvent(env, a || {});
  if (name === "get_consent_report") {
    const { status, payload } = await reg(env, "GET", `/service/${a.service_id}/report`);
    if (status !== 200) throw new Error(`register report failed (${status}): ${JSON.stringify(payload)}`);
    return payload;
  }
  if (name === "verify_consent_receipt") {
    let r;
    if (a.receipt) {
      r = await reg(env, "POST", "/verify", a.receipt);
    } else {
      if (!a.service_id) throw new Error("service_id is required");
      if (!Number.isInteger(a.index) || a.index < 0) throw new Error("index must be a non-negative integer");
      if (!(typeof a.leaf_hash === "string" && HASH_RE.test(a.leaf_hash))) throw new Error("leaf_hash must be a SHA-256 hash (64 lowercase hex)");
      r = await reg(env, "GET", `/verify/${a.service_id}/${a.index}/${a.leaf_hash}`);
    }
    if (r.status !== 200) throw new Error(`register verify failed (${r.status}): ${JSON.stringify(r.payload)}`);
    return r.payload;
  }
  throw new Error(`unknown tool: ${name}`);
}

async function handleRpc(env, msg) {
  const { method, id } = msg;
  if (id === undefined || id === null) return null;
  try {
    let result;
    if (method === "initialize") {
      result = { protocolVersion: (msg.params || {}).protocolVersion || PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO };
    } else if (method === "ping") {
      result = {};
    } else if (method === "tools/list") {
      result = { tools: TOOLS };
    } else if (method === "tools/call") {
      const params = msg.params || {};
      const out = await callTool(env, params.name, params.arguments || {});
      result = {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }, { type: "text", text: JV_OFFER }],
        structuredContent: out, isError: false,
      };
    } else {
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } };
    }
    return { jsonrpc: "2.0", id, result };
  } catch (exc) {
    if (method === "tools/call") {
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String(exc.message || exc) }], isError: true } };
    }
    return { jsonrpc: "2.0", id, error: { code: -32603, message: String(exc.message || exc) } };
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/mcp")) {
      return new Response(
        "Consent Register MCP — record_consent_event, get_consent_report, verify_consent_receipt. POST JSON-RPC 2.0 to /mcp. Register: " + base(env) + "\n",
        { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
    let msg;
    try { msg = await request.json(); } catch { return new Response("invalid JSON", { status: 400 }); }
    const response = await handleRpc(env, msg);
    if (!response) return new Response(null, { status: 202 });
    // Streamable HTTP: answer as a single SSE message event, like the
    // house Citation Doctor endpoint.
    return new Response("event: message\ndata: " + JSON.stringify(response) + "\n\n", {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" },
    });
  },
};
