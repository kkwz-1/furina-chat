---
status: accepted
---

# Keep mascot rendering isolated with a separate Quick Bar and three-tier approvals

The Live2D mascot window stays read-only (expressions, lip-sync, and status bubbles) while a separate Quick Bar handles hotkey/click-triggered input with a restricted command surface (`send`, `cancel`, voice toggle, Desktop Snapshot); all high-risk approvals return to the trusted main window. Tool execution uses three host-enforced tiers (auto-allow workspace reads/web, session-trustable workspace edits and fixed safe read-only commands, per-call confirmation for other PowerShell commands and `open_webpage`), with voice-triggered writes or commands always downgraded to per-call confirmation to guard against transcription errors.
