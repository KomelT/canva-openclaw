# Canva OpenClaw plugin

Display name: **Canva**. Uses the real Canva MCP server at https://api.canva.com/connect/v1/mcp and OAuth authorization-code + PKCE S256. The integration follows Canva protected-resource metadata (https://api.canva.com/.well-known/oauth-protected-resource/connect/v1/mcp) and authorization-server metadata (https://www.canva.com/.well-known/oauth-authorization-server).

## Setup
Register https://claw.podjetni.si/oauth/mcp/canva/callback as the exact Canva redirect URL. The callback route is exactly /oauth/mcp/canva/callback and is registered through the auth plugin; nginx/auth proxy must allow this exact callback path through. An already-authenticated browser currently passes this route, but proxy behavior must be verified in each deployment. No prefix route is used.

Start connection from the authenticated Gateway browser: https://claw.podjetni.si/oauth/mcp/canva/connect. This clickable URL requires an authenticated Gateway browser and redirects to Canva; it does not accept a requester parameter.

Connect and sign-out require host authority with an individually authenticated personProfileId; shared owner/device-only callers fail closed. For authenticated WebChat, OpenClaw core intentionally maps profileId to resolver requesterSenderId, so current profile UUID values align by host contract. Tokens are keyed by that verified profile UUID. Missing or unlinked IDs from other channels fail closed; there is never a global fallback or silent identity sharing. The package root intentionally exports index.js while the OpenClaw manifest id remains canva: package identity and host plugin identity are separate by design.

OAuth state is high-entropy, one-time, expiring, and consumed atomically before external token exchange. PKCE S256 is required. Tokens use only host plugin-owned retained keyed state, survive Gateway restarts, and refreshes are serialized per requester with compare-and-apply protection against stale rotation. Both credential fields are masked/sensitive; required is declared only by the config schema.
