# Glama listing — Consent Register MCP

## Listing description (exact text, 324 characters)

```
Record consent events on Tally, the append-only, hash-chained register no one can quietly rewrite. Record an event and get a Notch, fetch a service's public counts-only report, and verify any Notch against the chain. Subjects are SHA-256 hashes only — no raw identifiers, no PII. A Two Dollar Shelf micro-tool for AI agents.
```

Character count: **324** (limit 400).

## Remaining UI steps to list on Glama (requires the Glama web UI — not done)

1. Sign in to https://glama.ai as CatfishOteil.
2. Go to https://glama.ai/mcp/servers/new (Add Server) and submit the public
   repository URL: https://github.com/CatfishOteil/consent-register-mcp
   Glama reads `glama.json` (maintainers: CatfishOteil) and the README from
   the repo.
3. When prompted for the server description, paste the exact 324-character
   text above.
4. Claim/verify maintainer ownership if Glama asks (it keys off the
   `glama.json` maintainers entry and the GitHub account).
5. After Glama ingests the repo, open the new server page and start a
   release build: Servers → consent-register-mcp → Releases → Build
   release (Glama builds the server from the repo so its Inspector can
   run it). Use the stdio command from the README
   (`python3 consent_register_mcp.py`).
6. Wait for Glama's inspection to finish, then check the listing page
   shows all three tools (record_consent_event, get_consent_report,
   verify_consent_receipt) and note the Discovery / TDQS scores on the
   page — scores are assigned by Glama, never by us.

## Hosted endpoint to enter if Glama asks for a remote URL

`https://consent-register-mcp.antoinetx.workers.dev/mcp`
