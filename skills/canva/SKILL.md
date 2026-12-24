---
name: canva
description: Safely discover and use Canva MCP tools through the OpenClaw Canva plugin.
---

# Canva

- For a Canva design, discover the available Canva MCP tools at runtime; do not assume tool names or capabilities. Do not silently fall back to browser, CLI, or another user’s account.
- Treat reads (search, inspect, list, metadata) separately from mutations (create, edit, move, delete, comment, publish, or share).
- Before any destructive, external, publish-like, or ownership-changing action, explain what will happen and get explicit user confirmation.
- Preserve the authenticated user Canva ownership and scope. Never ask for or expose OAuth tokens or client secrets.
- If the user asks how to connect or for a sign-in link, or Canva is confirmed disconnected, call `canva_connect_link` and send the returned first-party link. The user opens it with their own OpenClaw profile and clicks **Sign in**. Do not generate or paste a state-bearing OAuth URL in chat. If the handoff tool is unavailable, direct the user to **Pages → Canva** and report the observed blocker. An unlisted MCP catalog is not proof of disconnection; never claim a tool action occurred.
- Only report a Canva change after the MCP tool returns successful evidence. Report failures plainly and do not infer success from a request being sent.
