# Furina 开发约定

本文件只保留当前有效的仓库约定；产品说明见 `README.md`，架构见 `docs/ARCHITECTURE.md`。

## 目标

- Windows 10/11 x64。
- 单活动对话运行。
- 历史与记忆本地明文；仅 API 类密钥使用 Windows `safeStorage`。
- 不再内置或启动本地 Python TTS/STT sidecar（详见 `docs/adr/0007-optional-http-speech-and-single-audio-host.md`）。
- 不做遥测、云同步、自动更新或远端 Git 推送。

## 核心边界

- renderer 只能调用 `send`、`cancel`、`switchSession` 等命令并消费 revisioned snapshot。
- Pi `AgentSession` / `SessionManager` 拥有模型、工具循环、压缩与原生 JSONL；`ConversationRuntime` 只托管单活动会话、取消、授权和 revision 事件。
- 每轮固定供应商、模型、密钥与 `focusMode` 快照；根取消信号传入 Pi、工具及回合准备逻辑。切换会话等待旧运行停止和持久化。
- 文件工具只访问用户选择且真实路径校验通过的工作区；每条 PowerShell 命令与 `mcp__*` 工具调用必须单次确认（MCP 永不纳入会话信任）。工作目录不是操作系统沙箱。
- 保持 Pi `DefaultResourceLoader` 禁用自动发现（`noExtensions/noSkills/noPromptTemplates/noThemes/noContextFiles: true`）；工作区上下文（`AGENTS.md`/`.furina.md`/`CLAUDE.md`）、本地 Skills（`<userData>/ai-companion/skills`）和 stdio MCP 均通过宿主显式、受控注入，且 MCP 子进程必须在运行 `finally` 中无条件释放。
- 所有 Pi 会话均为统一的芙宁娜对话（不再区分 `agent` / `companion` 模式），通过轻量 `focusMode` 切换简洁助手语气；Live2D 桌面精灵按需创建，启动保持单窗口。旧 JSON 历史只读，通过显式导入已完成文本继续。
- 长期记忆提取与角色状态演进在助手回复终态发布后于后台串行异步执行，不得阻塞主对话输入解锁；仅在 `runtime.shutdown()` 时取消。
- provider 原始错误不得发送到 renderer。
- 主/桌宠 preload 分离；所有敏感 IPC 都要校验当前主窗口 sender。
- `fetch_webpage` 必须通过 `safeFetchText`，不能直接使用全局 `fetch`。

修改会话或工具时先读 `docs/ARCHITECTURE.md`；修改密钥或迁移时先读 `docs/PRIVACY_AND_MIGRATION.md`。

## 工作流

```powershell
npm ci
npm run check
npm run build
npm run package
```

新行为先在 `tests/` 通过公开 seam 写失败测试，再实现最小修复。不要让测试直接依赖真实 Electron userData 或真实 API。

## 不应提交

- `node_modules/`、`out/`、`dist/`、缓存；
- `.env`、明文密钥或用户数据。
