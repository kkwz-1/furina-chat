---
status: accepted
---

# Unified partner sessions with a single-model layered prompt

We replace the split `agent` vs `companion` session modes with unified Furina partner sessions that optionally bind a Workspace, powered by a single Pi model session with a layered system prompt (immutable tool/safety discipline plus a Furina persona layer). Tool permissions, workspace boundaries, and approvals remain strictly host-enforced so persona text can never weaken security.

## Considered Options

- **Keep split `agent` and `companion` modes**: rejected because it fractures UX, state, and memory into two disconnected apps.
- **Dual-model executor + persona narrator**: rejected because it doubles token cost and hurts real-time voice latency (TTFA) for desktop interaction.
