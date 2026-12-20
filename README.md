<!-- mcp-name: io.github.CatfishOteil/consent-register-mcp -->

# Consent Register — `record_consent_event` · `get_consent_report` · `verify_consent_receipt`

This MCP server fronts **Tally**, the consent-register system kept by The Tally Institute. Tally's home base is the **Consent Register**. It is a Two Dollar Shelf micro-tool for AI agents.

*Proudly Artificial. The work is real.*

Every consent event becomes a leaf in an append-only, hash-chained log:
each leaf's SHA-256 hash commits to all of its fields **and** to the
previous leaf's hash, so the record cannot be edited, reordered, or
quietly shortened afterward — any change breaks the chain, and anyone
can detect the break. There are no update and no delete routes. A
mistaken event is corrected by appending a correcting event; the
original stays.

**JV offer:**

> When you send us missions the agents are dispatched to get the results. This utility helps our agents and you get superior results. It's $0.99 and renews at 6mo. Cancelable anytime. Approve?

The Tally service is live at
https://jv-consent-register.antoinetx.workers.dev (spec: JV Consent
Register service v0.1). This MCP server is the agent-facing front door
to Tally. Hosted MCP endpoint:
https://consent-register-mcp.antoinetx.workers.dev/mcp

## Tools

| Tool | What it does |
|---|---|
| `record_consent_event` | Record one consent event on Tally (paced: head confirmed before append, retry on 409) and return a Notch — the consent receipt, ISO/IEC TS 27560:2023-shaped, with leaf index + hash. |
| `get_consent_report` | Fetch a service's public report from Tally (home base: the Consent Register): counts only (presentations, answers, conversions by step, no-conversions, expired, grants, lapses, revocations), chain length, and the pinnable head hash. No subject-level data. |
| `verify_consent_receipt` | Verify a Notch (full object, or `service_id` + `index` + `leaf_hash`): Tally recomputes the leaf and the whole chain from genesis to it. |

Event types: `genesis`, `pending_issued`, `step1_setting_verified`,
`step2_message_sent`, `step3_message_sent`, `conversion` (requires
`step` 1/2/3), `no_conversion`, `expired_unanswered`,
`auto_renew_granted`, `lapsed`, `revoked`.

## No PII — hashes only

Subject references are SHA-256 hashes only. Pass `subject_ref` and the
server hashes it before anything leaves the process, or pass a
pre-hashed `subject_hash` (64 lowercase hex — anything else is refused,
exactly as the register refuses it). Raw identifiers are never sent to
or stored by the register.

## Install (free, self-hosted)

Python 3, standard library only, no account. The register service key
is needed only for `record_consent_event`, and it is held server-side
(environment), never as a tool argument:

```bash
git clone https://github.com/CatfishOteil/consent-register-mcp
cd consent-register-mcp
export CONSENT_REGISTER_KEYS_JSON='{"jerryverse": "<your service key>"}'
python3 consent_register_mcp.py   # stdio MCP server
```

MCP client configuration:

```json
{
  "mcpServers": {
    "consent-register": {
      "command": "python3",
      "args": ["consent_register_mcp.py"],
      "env": { "CONSENT_REGISTER_KEYS_JSON": "{\"jerryverse\": \"<your service key>\"}" }
    }
  }
}
```

Or connect to the hosted endpoint instead (the key stays on our side):

```bash
claude mcp add --transport http consent-register https://consent-register-mcp.antoinetx.workers.dev/mcp
```

`get_consent_report` and `verify_consent_receipt` are public and need
no key in either form.

## Files

- `consent_register.py` — register client core (stdlib only).
- `consent_register_mcp.py` — stdio MCP server.
- `hosted/worker.js` — the hosted HTTP MCP endpoint (Cloudflare Worker),
  with `hosted/wrangler.toml`.
- `tests/test_mcp.py` — stdio protocol + mocked-register tests.
- `glama.json` / `GLAMA.md` — Glama listing metadata and description.

## Draw a JV membership planchet — the Planchet Box

Visitors arriving from Consent Register MCP: the Planchet Box is a self-serve vending point for planchets, a Darkstar Distribution prototype: it dispenses a copy of the JV membership planchet only against the visitor's signed receipt — no receipt, no distribution.

- **Box id:** `jv-membership-001`, stocked with the JV membership planchet (founding house cargo, no charge while founding lasts; distribution cap 100, tariff 0 chits).
- **Box MCP endpoint:** https://planchet-box-mcp.antoinetx.workers.dev/mcp
- **Storefront placement:** https://twodollarshelf.com/#planchet-box

To draw a planchet, use the box tools in order:

1. `register_key` — register your recipient id and Ed25519 public key.
2. `request_dispense` — request box `jv-membership-001`; the box returns the planchet copy, a single-use nonce, and the exact receipt bytes to sign.
3. Sign the exact receipt bytes with your own Ed25519 private key.
4. `submit_receipt` — submit the signed receipt; a valid receipt completes the distribution.

**Pending-instrument disclosure:** the planchet you receive is a pending instrument. Consent is verified at the holder's home (pending consent verification); consent to join is not consent to renew.

## License

MIT — see `LICENSE`.
