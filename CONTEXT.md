# Furina Companion

Furina is a persistent desktop character that notices stimuli, takes character turns, and maintains a continuing relationship with the user.

## Language

**Utterance**:
A contiguous segment of user speech that is finalized for transcription.
_Avoid_: Recording, audio request

**Stimulus**:
An input that Furina may notice, such as an utterance, a typed message, startup, or prolonged silence.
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
