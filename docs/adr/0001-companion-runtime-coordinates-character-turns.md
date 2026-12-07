# Companion runtime coordinates character turns

The application keeps `ConversationRuntime` as the reliable executor for one cancellable character turn and places `CompanionRuntime` above it to coordinate text, speech, proactive stimuli, and character state. We rejected turning the Electron application into a realtime WebSocket relay because history ownership, tool authorization, memory, and stale-result isolation must remain local and deterministic.
