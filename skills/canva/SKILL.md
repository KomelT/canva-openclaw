---
name: canva
description: Safely discover and use Canva MCP tools through the OpenClaw Canva plugin.
---

# Canva

- Discover the available Canva MCP tools at runtime; do not assume tool names or capabilities.
- Treat reads (search, inspect, list, metadata) separately from mutations (create, edit, move, delete, comment, publish, or share).
- Before any destructive, external, publish-like, or ownership-changing action, explain what will happen and get explicit user confirmation.
- Preserve the authenticated user Canva ownership and scope. Never ask for or expose OAuth tokens or client secrets.
- If Canva is not connected, tell the user to connect Canva in Control UI; do not claim a tool action occurred.
- Only report a Canva change after the MCP tool returns successful evidence. Report failures plainly and do not infer success from a request being sent.
