# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev       # Start Electron dev server (hot-reload for renderer)
npm run build     # Production build all three bundles (main/preload/renderer)
npm run package   # Build + package into Windows installer + portable exe
```

### Packaging (China network)

```bash
export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
export ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
npm run build && npx electron-builder
```

### Project hygiene

```bash
# node_modules 和 out 可以安全删除，npm install + npm run build 即可还原
rm -rf node_modules out

# 打包产物可重建
rm -rf dist
```

## Architecture

This is an Electron desktop AI companion app. The user chats with an AI character ("芙宁娜", the former Hydro Archon of Fontaine from Genshin Impact) who is an elegant, theatrical, and genuine companion. She can search the web, read webpages, and open the browser. Pure chat UI with an optional conversation sidebar. The character is rendered as a Live2D model (芙宁娜 from Genshin Impact) in BOTH the main chat window AND as a separate floating desktop mascot window (a transparent, always-on-top, frameless companion that can be freely positioned on the desktop).

### Three-process Electron app (electron-vite)

```
src/main/     → Main process (Node.js)   → out/main/index.js
src/preload/  → Preload script (bridge)  → out/preload/index.js
src/renderer/ → React app (browser)      → out/renderer/
```

### Main process (`src/main/`)

- **`index.ts`** — Creates TWO BrowserWindows: main chat window (frameless, 1000×680, `bg-surface-950`) and mascot window (transparent, frameless, alwaysOnTop, 800×1080, `skipTaskbar`, `resizable:false`, `backgroundThrottling:false`). Registers IPC and mascot handlers. Mascot close handler prevents actual close → hides instead (only `before-quit` destroys it). **Main window `closed` event stops TTS servers** so they don't linger when chat closes. Auto-starts TTS server if `ttsEnabled` + engine is `gpt-sovits` or `genie`.
- **`ipc/`** — IPC handlers:
  - `index.ts` — `registerAllIpc()` wires chat IPC, storage IPC, window controls, and mascot toggle/hide/close. Exports `getMascotWindow()`. The sidebar's «桌面精灵» button toggles mascot visibility via `mascot:show` (checks `isVisible()` → hide if shown, show if hidden).
  - `broadcast.ts` — **Shared** `broadcast(channel, ...args)` function used by both `stream.ts` and `chat.ipc.ts`. Sends IPC events to ALL open BrowserWindows so chat and mascot stay in sync. Previously duplicated; now single source of truth.
  - `mascot.ipc.ts` — Desktop mascot IPC handlers (drag, resize, interactive mouse passthrough). Extracted from `main/index.ts`. `dragStates` Map tracks cursor/window positions for drag delta calculation.
  - `chat.ipc.ts` — Message flow + persona anchoring + memory triggers + **agent integration** + **TTS dispatch**. Every user message: memory retrieval → agent complexity check (simple tasks bypass, complex tasks enter agent mode) → persona anchor → history build → stream (or agent synthesized response). Every 7 user turns a system-level re-anchor is injected. Limits history to 24 messages (`MAX_HISTORY_LENGTH`). `messageSeq` counter prevents ID collision. Delete message handler uses renderer-ID + content/role fallback matching. TTS dispatch: GPT-SoVITS → `synthesizeStream` (full WAV); Genie-TTS → per-sentence queue; off → silent.
  - `storage.ipc.ts` — Settings CRUD, history CRUD, memory list/delete, API test-connection (chat/Tavily/embedding/TTS).
- **`ai/`** — AI integration. The full conversational loop lives here.
  - **`stream.ts`** — Core streaming loop. **Critical:** DeepSeek v4-pro uses DSML XML tags embedded in text output for tool calls (`<|DSML|tool_calls><|DSML|invoke>...`), BUT also supports standard OpenAI `delta.tool_calls`. The parser handles BOTH formats: `parseDSMLToolCalls` extracts from raw text, while `structuredToolCalls` accumulates standard `delta.tool_calls` deltas — results are merged. DSML tags are incrementally stripped from visible text so the user sees clean output in real time. A trailing `<|DSML|...` fragment at end-of-text is also stripped (streaming partial-tag protection). Handles `web_search`, `open_webpage`, `fetch_webpage`. Tool continuation prompts are terse and natural ("把这些信息整理一下，用你自己的话告诉旅行者。"). Uses `IPC_CHANNELS` constants (not hardcoded strings) for broadcast channels. Imports `broadcast` from `../ipc/broadcast`. **Supports optional `onSentence` callback** for Genie-TTS per-sentence synthesis.
  - **`agent.ts`** — **Agent orchestrator**. `runAgent(userMessage, history, facts, signal)` is the main entry. Flow: [1] `assessComplexity()` — lightweight LLM call (max_tokens=120) to decide if the query needs multi-step reasoning. [2] If complex → calls `generatePlan()` from planner. [3] Calls `executePlan()` + `synthesizeResponse()` from agent-runner. [4] Returns `{ usedAgent, finalResponse }`. On any failure, returns `null` → caller falls back to normal `streamResponse`. `assessComplexity` prompt is conservative; simple chat/single-fact queries return `isComplex: false`.
  - **`planner.ts`** — **Task decomposition engine**. `generatePlan(userMessage, facts, history, signal)` makes a medium LLM call (max_tokens=800, temperature=0.3) to break complex queries into structured `Plan { goal, steps[], expectedOutcome }`. Each `PlanStep` specifies `tool`, `toolQuery`, and optional `dependsOn[]`. JSON parse failure → returns null → caller falls back to normal flow. Lazy-imported by `agent.ts` (code-split chunk).
  - **`agent-runner.ts`** — **Execution loop + self-correction + synthesis**. `executePlan(plan, history, signal)` iterates steps: executes tools via `executeWebSearch`/`executeFetchWebpage`, broadcasts `CHAT_TOOL_START/DONE` for mascot sync, evaluates each result (lightweight LLM quality check), retries up to 2× with adjusted queries if unsatisfactory. `synthesizeResponse()` makes a final streaming LLM call with all step results + a system message instructing 芙宁娜-style natural synthesis. Lazy-imported by `agent.ts` (code-split chunk).
  - **`personality.ts`** — System prompt builder. Character is "芙宁娜": the former Hydro Archon of Fontaine, who spent 500 years on the throne of the Opera Epiclese — actually a human created by Focalors to play the role of the Hydro Archon in a grand, centuries-long performance. After the prophecy was broken and Fontaine saved, she stepped down and now lives freely as an ordinary human. She loves opera, theater, tea, sweets, and justice. Personality: dramatic and theatrical but genuine, proud but not arrogant, occasionally tsundere, deeply values honesty and justice. Her notable features include heterochromatic eyes (one blue, one teal) and elegant Fontaine-style attire. The prompt is a narrative backstory — not a spec sheet. Current date is injected at build time. System prompt language is deliberately natural/human, not mechanical — tools are described with theatrical elegance. The user is a traveler who befriended her in Fontaine; they are equals and companions. Accepts `MemoryFact[]` for injection. Has a **«思考的方式»** section for internal reasoning guidance. **Explicitly forbids parenthetical narration** — the character only outputs spoken words, never `(轻笑)` or `(端起茶杯)` stage directions.
  - **`client.ts`** — Cached singleton OpenAI client (`getOrCreateClient()`). Reused across stream.ts, agent.ts, planner.ts, agent-runner.ts, and memory extractor. No dead re-exports.
  - **`gpt-sovits-tts.ts`** — GPT-SoVITS HTTP client (port 9880). `startGptSovitsServer()` / `stopGptSovitsServer()` manage Python subprocess. `ensureModelLoaded()` switches weights via `/set_gpt_weights` + `/set_sovits_weights`. `synthesizeSentence()` for single-sentence TTS (used by Genie-TTS queue). `synthesizeStream()` for full-text TTS with server-side `cut5` splitting — uses `streaming_mode: 0` (complete WAV, NOT fragment mode which caused audio corruption). `checkGptSovitsHealth()` for test-connection. `stopTTS()` for cancel.
  - **`genie-tts.ts`** — Genie-TTS ONNX client (port 9881). `startGenieServer()` / `stopGenieServer()` manage Python subprocess. `ensureCharacter()` loads ONNX model + reference audio (with auto-fallback via `paths.ts`). `synthesizeSpeech()` for single-text TTS.
- **`memory/`** — Long-term memory system with vector embeddings.
  - `types.ts` — `MemoryFact` (id, content, category, importance, createdAt, lastRetrievedAt, retrieveCount, source, **embedding?**), `MemoryCategory` (8 categories), `MemoryStore` (version: 2, facts[], lastExtractedAt).
  - `store.ts` — Persists to `memory.json` in appData. `upsertFacts()` batch-writes with optional embedding array. `deleteFact(id)` removes individual facts. `markRetrieved()` uses Set for O(1) lookup. Auto-migrates v1→v2 on load. Caps at 500 facts. Pruning score: `importance*10 + min(retrieveCount,10) + (embedding?2:0)` — importance dominant, retrieval count capped to prevent old-data bias.
  - `extractor.ts` — LLM extraction → `computeEmbeddings()` (if enabled) → `upsertFacts()` with embeddings. Async, non-blocking, never throws.
  - `retriever.ts` — **Hybrid scoring** (async): cosine similarity (vector) + normalized keyword score + importance/freshness/retrieveCount bonuses. When embeddings disabled or missing, falls back to pure keyword mode. `vectorWeight` controls blend (default 0.7).
  - `embedding.ts` — Cached OpenAI-compatible embedding client (separate baseURL/key from chat). `computeEmbeddings(texts[])` batch API call, `cosineSimilarity(a, b)` pure sync, `resetEmbeddingClient()`. Graceful degradation: API errors return empty arrays, upstream falls back to keyword-only.
  - `index.ts` — Public barrel exports.
- **`storage/`** — `settings.json` (API URL, key, model, character name, TTS config, theme) with in-memory cache to avoid repeated file reads. `history/<session-id>.json` (chat records, `createdAt` preserved across saves).
- **`utils/`** — Shared main-process utilities.
  - `html.ts` — `stripHtml()` + `extractMainContent()`. HTML→text: strip tags, decode entities, try semantic selectors first (article/main/content divs), fallback to full-page.
  - `text.ts` — `cleanJsonResponse()`. Strips markdown code fences from LLM JSON responses. Used by agent.ts, planner.ts, agent-runner.ts, and extractor.ts — single source of truth.
  - `paths.ts` — `resolveAssetPath()` resolves user-configured paths for dev/production. `findOnnxModelDir()` / `findRefAudio()` try multiple locations: resources dir (extraResources), exe directory (portable), dev project root. Used by both `genie-tts.ts` and `gpt-sovits-tts.ts`.

### Desktop mascot window (`src/renderer/mascot/`)

The mascot is a **separate transparent BrowserWindow** (800×1080, `alwaysOnTop: true`, `skipTaskbar: true`, `resizable: false`). It runs a second React entry point (`mascot.html` → `mascot/main.tsx`).

**Interaction model — dual mode, right-click toggle:**

| Mode | Cursor | Action |
|------|--------|--------|
| **Move** (default) | `grab` / `grabbing` | Drag = window move via IPC `mascot:drag` (24ms throttle) |
| **Resize** | `nwse-resize` | Drag = window resize via IPC `mascot:resize` (50ms throttle, anchors bottom-right) |

- **Right-click** toggles between move/resize mode
- **ESC** exits resize mode back to move mode
- **Window blur** automatically ends any active interaction
- Resize mode shows a **cyan `::before` pseudo-element border** (`body.resize-mode-active::before` — `inset:6px`, `border-radius:18px`, dual-layer shadow for visibility on any background)
- Resize 采用 open-yachiyo 方案：PIXI `resizeTo: window` + rAF 去抖布局 + `applyLayout`（底部居中锚定 + 视口 clamp）。无 CSS 预览、无 PIXI 冻结。

**Key files:**
- `src/renderer/mascot/App.tsx` — Pointer event state machine (move/resize modes, throttle, visual scale)
- `src/renderer/mascot/hooks/useMascotState.ts` — Listens to broadcast IPC to independently drive expression/mouth animation
- `src/renderer/mascot.html` — Minimal transparent HTML, `resize-mode-active::before` for cyan border

**Main-process IPC for mascot:**
- `mascot:drag` (start/move/end) — Renderer sends raw `screenX/Y`, main process computes delta + `setPosition`
- `mascot:resize` — Takes `{width, height, corner?}`; uses `corner` to anchor opposite edge so window doesn't jump
- `mascot:show/hide/close` — Sidebar «桌面精灵» button calls `toggleMascot()` → `mascot:show` which checks `isVisible()` and toggles (show↔hide). Mascot close handler intercepts → `hide()` (only `before-quit` destroys it)

### Renderer (`src/renderer/`)

- **`App.tsx`** — Root layout: TitleBar → Sidebar | Avatar (Live2D) | ChatWindow. Session switching uses `setMessages()` for batch import (O(1) renders vs O(n²)). Theme initialization: loads saved theme from settings on mount, falls back to `setTheme('dark')` if settings load fails to ensure `<html>` class stays in sync.
- **Components:**
  - `chat/` — `ChatWindow` (message list + auto-scroll + back-to-bottom button, empty state shows text-only hint without icon), `MessageBubble` (user/AI bubbles with hover delete, `React.memo`), `ChatInput` (textarea + send/cancel, Enter to send, Shift+Enter for newline), `StreamingText` (renders text with blinking cursor during streaming, lightweight markdown: bold/italic/inline-code)
  - `avatar/` — `Avatar` (wrapper: Live2D canvas + status label + name plate), `Live2DAvatar` (PIXI Application + Live2DModel rendering, handles expression switching and mouth animation)
  - `layout/` — `TitleBar` (drag region, window controls, hamburger menu, character name, **sun/moon theme toggle button**), `Sidebar` (conversation list with new/switch/delete, footer buttons: **桌面精灵 show/hide**, memory viewer, settings)
  - `settings/` — `SettingsDialog` (dual TTS engine selector: GPT-SoVITS / Genie-TTS, API keys with inline test buttons, embedding config with toggle). Body scrolls independently when embedding section expands.
  - `memory/` — `MemoryViewerDialog` (overlay dialog listing all stored facts with category badges, importance stars, creation time, retrieve count, embedding indicator. Per-item delete with confirmation popup).
- **Types:**
  - `types/api.d.ts` — `window.api` global type declaration. Single source of truth, extracted from `useChat.ts`. Ambient declaration, no imports needed.
- **Hooks:**
  - `useChat.ts` — Chat state machine. Sets up IPC listeners (`onToken`, `onDone`, `onError`, `onToolStart/Done`). `sendMessage(text)` creates user/AI placeholder messages, then calls main process via IPC. Error handling: pre-flight errors caught in catch block; mid-stream errors via `onError` event. Uses `store.getState()` throughout for stable references.
  - `useAvatar.ts` — Manages expression state transitions. Delegates talking↔thinking alternation to `useTalkingAlternation()`.
  - `useTalkingAlternation.ts` — **Shared hook**: alternates between `talking` ↔ `thinking` during streaming using recursive `setTimeout` (2-5s random intervals). Used by both `useAvatar` (main window) and `useMascotState` (mascot window). Each tick gets a fresh `Math.random()` delay — not `setInterval` which would only randomize once.
  - `useTTS.ts` — **TTS audio queue + mouth sync**: Listens to `CHAT_AUDIO` IPC, enqueues WAV/MP3 chunks. `audioQueueRef` with sequential playback via `source.onended → playNextInQueue()`. Decodes via Web Audio API, plays through `AnalyserNode` for mouth sync. Exports `useTTS()` (hook: `{ isPlaying, analyserNode, stopAudio, enqueueAudio }`) and `getAudioLevel(analyser)` (utility: reads RMS amplitude 0-1). Used by both `Avatar.tsx` (main window) and `mascot/App.tsx` (desktop pet). `CHAT_AUDIO_DONE` marks end but queue plays remaining chunks.
- **Store:** `chatStore.ts` — Zustand: messages array (with `addMessage`, `setMessages`, `appendToLastMessage`, `finishLastMessage`, `removeMessage`), AI status, expression state, UI flags (`settingsOpen`, `memoryViewerOpen`), theme (`'light'|'dark'`, `setTheme` toggles `document.documentElement.classList.toggle('dark')` + persists via `window.api.setSettings`).

### Key data flows

```
User types → ChatInput → App.handleSend() → useChat.sendMessage(text)
  → window.api.sendMessage(fullText) ──IPC──→ chat.ipc.ts
    → await retrieveRelevantFacts()  [async hybrid: vector + keyword]
      → computeEmbeddings([query])      [if embedding enabled]
      → cosineSimilarity × all facts    [vector leg]
      + normalized keyword matching     [keyword leg]
      + importance/freshness bonuses    [0-1 normalized]
      → top N facts → markRetrieved()
    → await runAgent(userMessage, history, facts, signal)  [complexity check]
      ├── simple → returns null, continue below
      └── complex → assessComplexity() → generatePlan() → executePlan() + synthesizeResponse()
            → step tools broadcast CHAT_TOOL_START/DONE (mascot sync)
            → final streaming response via CHAT_TOKEN events
            → returns { usedAgent: true, finalResponse }
    → (if no agent) Appends persona anchor to user message ("用芙宁娜的方式回复…")
    → Every 7 user turns: injects re-anchor system message
    → Limits history to last 24 messages (MAX_HISTORY_LENGTH)
    → buildSystemPrompt(settings, facts) → OpenAI stream with DSML + standard tool_calls parsing
      → text tokens sent via 'chat:token' events (DSML stripped incrementally)
      → ALL streaming events broadcast to ALL BrowserWindows (chat + mascot)
      → tool calls parsed from DSML text AND/OR standard delta.tool_calls → merged → executed
      → search now uses Tavily API (not HTML scraping)
      → tool-continuation: natural language ("把这些信息整理一下，用你自己的话告诉旅行者。")
    → on done: saveSession(), triggerMemoryExtraction() (async)
      → LLM extraction → computeEmbeddings(new facts) → upsertFacts(facts + embeddings)

TTS (after fullResponse available):
  GPT-SoVITS → finishChat() immediately → synthesizeStream(fullText) → CHAT_AUDIO → CHAT_AUDIO_DONE
  Genie-TTS  → streamResponse(onSentence) → processTtsQueue(synthesizeSpeech per sentence) → CHAT_AUDIO → CHAT_AUDIO_DONE
  Off        → finishChat() only

Dual-window sync:
  chat:token ──broadcast──→ chat window (StreamingText) + mascot window (expression: talking↔thinking)
  chat:done  ──broadcast──→ chat window (finish) + mascot window (expression: idle)
  chat:tool-start ──broadcast──→ both windows (expression: thinking)
  chat:audio ──broadcast──→ chat window (Web Audio decode→play→AnalyserNode) + mascot window (same)
```

### TTS engine comparison

| Engine | Type | Server | Quality | Sharing |
|--------|------|--------|---------|---------|
| GPT-SoVITS | Local Python (port 9880) | Auto-spawn | Best (Furina v2 fine-tuned) | Friend needs full setup (~10GB) |
| Genie-TTS | Local Python (port 9881) | Auto-spawn | OK (ONNX inference) | Friend needs Python + genie-tts pkg |

Both modes default to `ttsEnabled: false` for first-time users. The main window `closed` event stops servers. `before-quit` also stops servers as safety net.

### Live2D rendering flow

Both windows (`index.html` and `mascot.html`) load the same vendor scripts in order:
  1. ./vendor/pixi.min.js                  → window.PIXI
  2. ./vendor/live2dcubismcore.min.js      → Live2DCubismCore (Cubism 5.1, bundled locally)
  3. ./vendor/cubism4.js                   → PIXI.live2d.Live2DModel

**Chat window (Avatar panel):**
  → PIXI.Application (transparent, WebGL 2, `resizeTo: host` div)
  → Live2DModel.from('./model/芙宁娜.model3.json')
  → Increase clipping mask buffer to 2048
  → Add to stage → auto-center/scale (fitModel)
  → Play idle motion (待机动画) every 15s

**Mascot window (floating desktop companion):**
  → PIXI.Application (transparent, WebGL 2, `resizeTo: window`)
  → Same model load + clipping mask + fitModel pipeline
  → `trackMouse` prop enables mouse-following: `document.mousemove` captures normalized position, 50ms interval lerps to Live2D parameters (`ParamAngleX` ±30°, `ParamAngleY`, `ParamEyeBallX` ±2, `ParamEyeBallY` ±1.6, `ParamBodyAngleX` 30% of head)
  → PIXI `resizeTo: window` 自动适配渲染器大小，`window.resize` 事件 → rAF 去抖 → `applyLayout()` 底部居中锚定 + 视口 clamp
  → `backgroundThrottling: false` ensures smooth animation even when window is partially occluded

Expression changes (from chatStore or broadcast IPC):
  idle/talking → resetExpression()
  happy → 星星, blush → 小脸红, confused → 汗
  thinking → 大聪明, surprised → 生气

Streaming:
  on: mouth animation driven by audio AnalyserNode (RMS amplitude → ParamMouthOpenY/ParamMouthForm)
  off: reset ParamMouthOpenY/MouthForm to 0

### Persona drift prevention (4-layer defense)

1. **Per-message anchor** — Every user message gets `[用芙宁娜的方式回复——你是枫丹的前水神…]` appended, reinforcing character identity
2. **Periodic re-anchoring** — Every 7 user turns, a system-level persona reminder is injected into history
3. **History length cap** — Only last 24 messages sent (`MAX_HISTORY_LENGTH`), preventing system prompt dilution
4. **System prompt design** — Backstory-driven narrative; explicit instruction NOT to recite backstory verbatim; equal friendship (not master-servant); anti-hallucination rule ("你站在舞台上五百年…对自己诚实，对别人也诚实"); **forbids parenthetical narration** — character only speaks words, no `(轻笑)` stage directions

### De-robotization principles

- Tool descriptions use elegant human language ("搜寻信息——这是我在枫丹五百年间最擅长的事情之一") instead of technical jargon
- No specific website names in the prompt — the AI decides where to look based on the question
- Tool result messages use conversational Chinese instead of robotic templates
- Search is presented as a natural skill, not an automated workflow
- Anti-hallucination rule is character-grounded: "你站在舞台上五百年，演的是别人。现在你终于做自己了——对自己诚实，对别人也诚实"

### Settings file

Location: `%APPDATA%/ai-companion/ai-companion/settings.json`

```json
{
  "apiKey": "sk-...",
  "tavilyApiKey": "tvly-...",
  "characterName": "芙宁娜",
  "model": "deepseek-v4-pro",
  "baseURL": "https://api.deepseek.com/v1",
  "embeddingEnabled": false,
  "embeddingModel": "text-embedding-3-small",
  "embeddingApiKey": "",
  "embeddingBaseURL": "",
  "vectorWeight": 0.7,
  "theme": "dark",
  "ttsEnabled": false,
  "ttsEngine": "gpt-sovits",
  "gptSovitsWorkPath": "",
  "gptModelPath": "",
  "sovitsModelPath": "",
  "textLang": "zh",
  "genieTtsWorkPath": "",
  "onnxModelDir": "",
  "refAudioPath": "",
  "promptText": "",
  "promptLang": "zh",
  "speedFactor": 1.0
}
```

All fields are user-editable. The API is OpenAI-compatible. Separate embedding provider supports OpenAI, Ollama, 硅基流动, etc. Tavily provides AI-native web search. TTS defaults off — user enables and chooses engine in settings.

## Gotchas

- **deepseek-v4-pro uses DSML for tool calls**, but may also use standard OpenAI `delta.tool_calls`. The streaming parser in `stream.ts` handles BOTH formats and merges results. Never remove one format's handler — they're complementary.
- **Search uses Tavily API**: `POST https://api.tavily.com/search` with Bearer token. Requires `tavilyApiKey` in settings (free tier: 1000 searches/month).
- **SPA sites** (HLTV, etc.) will return empty shells when fetched via `fetch_webpage`. The handler detects this and returns a natural-language hint to try other sites or use `open_webpage`.
- **Electron mirror**: If `npm install` fails on the Electron binary, set `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`.
- **Memory extraction is throttled**: ≥5 user turns + ≥2 min since last extraction.
- **`createdAt` in facts is immutable**: Re-extraction updates only importance/source/embedding.
- **Embedding degradation**: If the embedding API fails, retriever falls back to pure keyword mode.
- **Embedding dimension mismatch**: Switching providers causes old facts to contribute via keyword only.
- **Memory store v1→v2 migration**: Auto on load — facts get `embedding: undefined`.
- **Persona drift**: Check `chat.ipc.ts` anchor messages and `personality.ts` system prompt. The character should sound elegant, theatrical, genuine — not like customer service. No parenthetical narration.
- **Character identity**: The system prompt is a narrative backstory — not a spec sheet. The user is an equal companion (traveler), not "主人".
- **Language**: All system prompts, tool descriptions, anchors, and result messages are in Chinese.
- **No clipboard sync**: Was removed. Do not re-add it.
- **Settings dialog scrolling**: With embedding section expanded, the dialog body scrolls independently (header/footer fixed). Toggle switch uses `left-0.5` — do not remove.
- **Dual theme system**: Tailwind `darkMode: 'class'`. `index.html` `<html>` has `class="dark"` as static default (prevents FOUC). Every color class MUST have a `dark:` variant. Surface palette (50–950) is warm stone/neutral; amber is brand accent. `setTheme()` manages `<html>` class + persistence via `chatStore.ts`.
- **App root background**: `App.tsx` root `<div>` must use `bg-surface-50 dark:bg-surface-950`, NOT hardcoded `bg-surface-950`.
- **Live2D rendering — script loading order is critical**: (1) pixi.min.js, (2) live2dcubismcore.min.js, (3) cubism4.js. All three bundled locally in `public/vendor/` — no CDN dependency. PixiJS v6 requires `'unsafe-eval'` in CSP.
- **Cubism4.js is PATCHED**: Original only supports ≤16 clipping masks (4×4). Furina model has 22/21 masks. Patched version adds 5×5 (≤25) and 6×6 (≤36) grids. If `npm install` overwrites, re-apply: add `else if` blocks in `_clippingManager.setupClipMasks`.
- **Clipping mask buffer size**: Set to 2048 via `renderer.setClippingMaskBufferSize(2048)`. Default 256 is too small.
- **Model positioning**: Multiple delayed `fitModel()` calls (200ms/600ms/1500ms) ensure internal init completes.
- **Expression names are Chinese**: 星星, 小脸红, 汗, 大聪明, 生气. Update `EXPRESSION_MAP` in `Live2DAvatar.tsx` if switching models.
- **Motion names are Chinese**: Idle motion is `'待机动画'`. Update if switching models.
- **Chinese filenames in public/ work fine**: Vite URL-encodes automatically. No need to rename.
- **Relative paths for static assets in JSX — NOT absolute**: In production (`file://`), absolute paths resolve to filesystem root. Always use `./model/foo.json` in JSX string literals. Vite transforms HTML `src` but NOT JSX. #1 cause of blank Live2D in packaged builds.
- **Packaging output**: `dist/` — `AI 桌面伙伴-portable-1.0.0.exe` (~158MB), `AI 桌面伙伴 Setup 1.0.0.exe` (~158MB), `dist/win-unpacked/` (portable dir, ~426MB). All self-contained.
- **`files: ["out/**/*"]`** in build config prevents `node_modules` and project junk from bloating the asar. Do NOT remove this filter.
- **`extraResources`**: `ref_normal.wav` (432KB) is bundled. ONNX model (851MB) is NOT bundled — too large for NSIS (2GB limit). Friend places `genie-tts-model/` alongside exe.
- **Data storage is per-user**: Settings, history, memory in `%APPDATA%/ai-companion/ai-companion/`. Default API keys are empty — nothing leaks.
- **`asarUnpack` for fetch()-loaded assets**: `["out/renderer/model/**", "out/renderer/vendor/**", "out/renderer/avatars/**"]`. Add new fetch()-loaded assets here.
- **winCodeSign cache**: Pre-extract with `-snl-` to `%LOCALAPPDATA%/electron-builder/Cache/winCodeSign/` to avoid symlink errors.
- **Default Electron icon**: No custom icon. Place 256×256 PNG at `resources/icon.png` + add `"icon"` to `win` config to change.
- **VTS code removed**: No VTube Studio integration. Do not re-add.
- **DevTools disabled**: Uncomment in `main/index.ts` to enable.
- **CSP**: `'unsafe-eval'` for PIXI WebGL, `https:` for AI API. All vendor scripts local.
- **Desktop mascot — interaction model**: Right-click toggle move/resize. No drag handles, corner dots, click-to-hide. Resize shows cyan `::before` border. ESC exits resize.
- **Desktop mascot — resize pipeline**: PIXI `resizeTo: window` + rAF debounce + `applyLayout()` (bottom-center anchor + viewport clamp). No CSS preview, no PIXI freeze.
- **Desktop mascot — `backgroundThrottling: false`**: Required for smooth animation. Do NOT remove.
- **Desktop mascot — window close intercepted**: `close` → `e.preventDefault()` + `hide()`. Only `before-quit` destroys.
- **Main window — `closed` event stops TTS servers**: Keeps Python processes from lingering when chat closes but mascot stays.
- **Agent module — complexity check conservative**: Defaults to `isComplex: false` on error.
- **Agent module — lazy imports**: `planner.ts` and `agent-runner.ts` are dynamic `import()`. Keep as code-split chunks.
- **Agent module — graceful degradation**: All agent errors → `runAgent()` returns `null` → fallback to normal `streamResponse`.
- **`broadcast()` in `ipc/broadcast.ts`**: Single source of truth. Both `stream.ts` and `chat.ipc.ts` import from here.
- **`window.api` type in `renderer/types/api.d.ts`**: Ambient declaration. Do NOT move to `useChat.ts`.
- **Delete message dual matching**: Exact ID first, then content+role fallback.
- **`mascot:show` is a toggle**: Checks `isVisible()` → hide if shown, show if hidden.
- **Mascot IPC in `ipc/mascot.ipc.ts`**: Extracted from `main/index.ts`. Do NOT move back.
- **HTML utils in `utils/html.ts`**: `stripHtml()` and `extractMainContent()`.
- **Text utils in `utils/text.ts`**: `cleanJsonResponse()` — single source for JSON cleaning.
- **Path utils in `utils/paths.ts`**: `resolveAssetPath()`, `findOnnxModelDir()`, `findRefAudio()` — multi-location fallback for dev/packaged.
- **TTS — GPT-SoVITS uses `streaming_mode: 0`** (complete WAV). `streaming_mode: 1` (PCM fragments) caused audio corruption (static/noise). Do NOT switch back without testing.
- **TTS — non-blocking**: Audio runs async after `CHAT_DONE`. Server unreachable → error logged, text displays normally.
- **TTS — audio-driven mouth**: `AnalyserNode.getByteTimeDomainData()` → RMS → `ParamMouthOpenY`/`ParamMouthForm` via rAF. Fixed `MOUTH_SEQUENCE` suppressed when audio active.
- **TTS — renderer audio queue**: `audioQueueRef` with sequential `source.onended → playNextInQueue()`. `CHAT_AUDIO_DONE` marks end but queue plays remaining.
