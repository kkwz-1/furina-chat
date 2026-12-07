---
status: accepted
---

# Keep Desktop Snapshots ephemeral rather than persisting raw images

User-authorized screen or clipboard captures are attached only to the current turn's model request and are never written as raw images into plaintext session JSONL or a permanent attachment store; history retains only a lightweight text placeholder. This prevents plaintext session bloat and avoids leaving sensitive screen contents on disk indefinitely.
