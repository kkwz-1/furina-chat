# 架构说明

## 对话运行时

`ConversationRuntime` 是主进程内唯一对话入口。renderer 不创建消息 ID、不拼接 token，也不维护另一份可写历史。

```mermaid
flowchart LR
  UI["Main renderer\nsend/cancel/switch"] -->|validated IPC command| RT["ConversationRuntime\nserial command queue"]
  RT --> AI["AI adapter\nagent or direct stream"]
  RT --> TOOL["Tool adapters\nTavily / safe HTTP / open URL"]
  RT --> MEM["Memory adapter\nretrieval / extraction"]
  RT --> TTS["TTS adapter\nserial sentences"]
  RT --> STORE["History adapter\natomic JSON"]
  RT -->|revisioned snapshot update| UI
  TTS -->|run-aware audio| PET["Mascot renderer"]
```

每轮固定一个不可变 `RunContext`：

- `runId`、原始 `sessionId`、主进程消息 ID；
- 设置快照；
- 根 `AbortSignal`；
- token、工具、句子和网页授权 seam。

新建或切换会话时，当前运行会立即进入 finalized 状态，保存部分回复为 `finishReason: "cancelled"`，并最多等待 2 秒让 adapter 清理。即使 adapter 忽略取消，`activeRun` 身份、finalized 状态和根 `AbortSignal` 也会共同阻止后续 token、工具状态和终态写入新会话。

终态顺序固定为：

1. 完成 assistant 消息；
2. 保存到该运行的原始 session；
3. 发布终态 update。

## Renderer 同步

主窗口通过 `ConversationSnapshot` 和 `ConversationUpdate` 渲染。更新包含全局递增 `revision`、`runId` 和累计消息快照，token 更新约每 33 ms 合并一次。

renderer reducer 拒绝：

- 小于或等于当前 revision 的 invoke/event 回包；
- 已退休 run 的迟到更新；
- session/update 元数据不一致的更新。

## 进程与窗口边界

- 主窗口 preload：对话、设置、历史/记忆只读管理与主窗口控制。
- 桌宠 preload：拖动、缩放、交互穿透、表情事件和音频事件。
- 两个窗口均启用 `sandbox`、`contextIsolation`，关闭 Node integration，并开启 `webSecurity`。
- Live2D/Pixi 及 `unsafe-eval` 只存在于桌宠页面。
- IPC handler 使用动态 window registry 校验当前 `webContents`，窗口重建后不会信任旧 sender。

Sandboxed preload 必须构建为自包含单文件。`npm run build` 会拒绝任何指向本地 chunk 的 `require` 或 `import`，避免 preload 静默失效后 renderer 空白。

## Adapter 边界

- AI：固定设置快照与根取消信号，Agent 可恢复错误可退回直接生成；取消错误不可降级。模型流与工具执行位于可注入的内部 seam，测试使用确定性 fake adapter。
- 工具 transcript：结构化调用保留 provider 原始 ID，并按 `assistant.tool_calls` 后逐条 `tool` 结果组装；DSML-only 模型走文本兼容路径，混合调用去重后优先结构化结果。
- 网页：DNS 全结果验证、固定公网地址连接、每跳重验。
- 设置：`safeStorage` crypto seam 与原子文件 seam。
- 记忆：store/retriever/extractor seam，可用确定性 fake 测试。
- TTS：Agent 和直接生成共用 token/sentence sink；audio 带 `runId`，reset 使异步 decode 失效。

持久化消息中的 `toolCalls` 是 renderer 展示元数据。模型历史只重放已完成的 user/assistant 文本，因此旧工具卡可以继续显示，却不会在下一轮生成缺少结果的 `assistant.tool_calls`。

网页抓取保持 HTML-only 策略，只接受 `text/html`；`application/xhtml+xml` 会被明确拒绝。

接口测试集中在 `tests/`，不依赖真实用户目录或真实 API。
