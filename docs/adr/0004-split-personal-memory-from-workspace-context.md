---
status: accepted
---

# Split global personal memory from workspace context and evolve asynchronously

Global long-term memory and Character State record only personal facts, relationship progression, and shared episodes across sessions; repository or project conventions stay inside Workspace-local files (loaded as plain text, with automatic third-party extensions kept disabled) so technical details never pollute personal recall. Memory extraction and Character State updates run asynchronously after a turn finishes, combining lightweight local rules with periodic batched LLM extraction instead of calling an LLM on every turn.
