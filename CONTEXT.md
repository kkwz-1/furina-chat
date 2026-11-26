# Furina

Furina is a personal Windows desktop partner and Pi-powered agent. Every session is a conversation with Furina that may optionally bind a user-selected workspace to perform local tasks. Only one run is active at a time.

## Language

**Session**:
A conversation with Furina that may optionally bind a Workspace for local tasks.
_Avoid_: Agent session, companion session, chat mode

**Workspace**:
The canonical directory authorized for a Session to read, edit, and run commands against. Changing it starts a new Session.
_Avoid_: Sandbox, project root

**Run**:
A single user or proactive turn with a frozen provider configuration and cancellation signal.
_Avoid_: Request, job

**Workspace Context**:
Project-local conventions and notes stored inside a Workspace; kept separate from Furina's global personal memory.
_Avoid_: Project memory, global fact

**Desktop Snapshot**:
A single-shot, user-authorized capture of the current screen or clipboard attached to one turn.
_Avoid_: Screen monitor, background capture

**Focus Mode**:
A lightweight toggle that mutes speech output, pauses proactivity, and shifts Furina to a concise assistant tone without leaving the current Session.
_Avoid_: Agent mode, work mode

**Quick Bar**:
A lightweight, hotkey- or mascot-triggered input bar for sending text, voice, or Desktop Snapshots while keeping high-risk approvals in the trusted main window.
_Avoid_: Mascot chat, overlay terminal

**Approval Tier**:
The host-enforced risk classification for tool calls (auto-allow, session-trustable, or per-call confirmation); voice-triggered writes and commands always require per-call confirmation.
_Avoid_: Permission rule, sandbox level

**Edit Snapshot**:
A pre-modification backup of a workspace file captured by the host before `write` or `edit` so the user can review diffs and undo session changes even outside Git.
_Avoid_: Backup folder, git stash

**Utterance**:
A single push-to-talk audio clip recorded by the user and sent to a configured speech-to-text endpoint for transcription.
_Avoid_: Always-on stream, audio request

**Stimulus**:
An input that Furina may notice, such as an utterance, a typed message, a desktop snapshot, startup, or prolonged silence.
_Avoid_: Event, prompt

**Character Turn**:
One decision and response by Furina. A character turn may answer a visible user message or may be proactive.
_Avoid_: Chat request, completion

**Character State**:
Furina's bounded, evolving mood and relationship state. Her authored identity is not part of character state.
_Avoid_: Persona, memory

**Shared Episode**:
A durable memory of something Furina and the user experienced together.
_Avoid_: User fact
