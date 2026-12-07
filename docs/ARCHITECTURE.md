# 架构说明

Furina 是 Pi SDK 的桌面宿主。Electron 主进程使用 ESM；两个 sandbox preload 各自编译为独立 CommonJS 文件。React 通过经过 sender 校验的 IPC 命令访问宿主。

```mermaid
flowchart LR
  UI[统一芙宁娜对话与专注模式] -->|命令| HOST[ConversationRuntime]
  HOST --> HOOKS[回合准备: 分层提示词 / 记忆检索]
  HOST --> EXT[受控扩展: 工作区上下文 / Opt-in Skills / stdio MCP]
  HOST --> PI[Pi AgentSession]
  PI --> MODEL[Pi ModelRuntime]
  PI --> TOOLS[Pi 内置工具、网页工具与 MCP 工具]
  PI --> STORE[Pi SessionManager JSONL]
  STORE -->|消息投影| HOST
  PI -->|流式事件| HOST
  HOST -->|revision 快照| UI
  HOST -.终态后异步后台.-> BG[记忆提取与角色状态演进]
  HOST -.按需创建.-> MASCOT[Live2D 桌面精灵]
```

## 会话与运行

`src/main/agent/` 负责配置 SDK、工作区校验和只读消息投影。`ConversationRuntime` 保留单活动运行、命令串行化、取消和临时授权，不实现第二套模型或工具循环。

所有活跃 Pi 会话都是统一的芙宁娜伙伴会话（见 ADR 0002），不再拆分 `agent` 与 `companion` 模式。每轮从安全设置读取不可变配置（包含 `focusMode` 与扩展设置），通过回合准备钩子注入分层系统提示词与相关个人记忆，并通过宿主受控扩展钩子（`prepareExtensions`）按开关注入工作区根目录纯文本说明（`AGENTS.md` / `.furina.md` / `CLAUDE.md`）、用户在设置中显式勾选的本地 Skills（`<userData>/ai-companion/skills/<id>/SKILL.md`）与显式启用的本地 stdio MCP 工具（运行结束、出错或中止时在 `finally` 中无条件 `dispose()` 清理子进程）。`DefaultResourceLoader` 始终保持 `noExtensions/noSkills/noPromptTemplates/noThemes/noContextFiles: true`，不自动发现未知 Pi 扩展、技能或任意上下文脚本。默认使用内置模型目录，不刷新网络目录，不读取用户 Pi 凭据。

JSONL 中仅附加少量 `furina-session`、`furina-turn`、`furina-run-end` 自定义元数据，用于工作区、输入来源和终态。无另一个 transcript 或索引文件。空白会话遵循 Pi 的首次助手消息前延迟写入行为。

切换、新建或关闭时先中止根信号、结清待确认操作、等待 Pi abort 和本轮收尾，再切换 SessionManager。卸载事件监听并追加终态后立即将 `state.run` 置为 `null` 并发布 terminal，从而立刻解锁用户输入。

回合结束后的记忆提取与角色状态演进（见 ADR 0004）不在主运行路径中阻塞，而是作为独立追踪、串行排队的后台异步任务执行，持有专用的 shutdown `AbortController`：下一轮用户发送不会中断它，仅在 `runtime.shutdown()` 时中止并等待安全收尾。恢复会话只读取上下文，不主动恢复工具执行。

## 工具与权限

- 没有工作区：web_search、fetch_webpage、open_webpage，以及用户在设置中显式启用的本地 stdio MCP 工具（`mcp__*`）。
- 选择工作区：另开放 Pi read、write、edit、ls、find、grep、powershell。
- 所有 `mcp__*` 工具调用始终归类为 `per_call`，每次均需人工确认并展示完整 `argsSummary`，永不加入会话级信任作用域；stdio 子进程仅在当轮存活并在终态无条件销毁。
- 工作区由可信主窗口的原生目录选择器授权。更换工作区创建新会话。
- 文件工具先校验规范路径，再在实际文件操作处检查 realpath。创建文件逐级解析已存在祖先，拒绝越界、失效链接和无法解析路径；恢复时不接受根目录被重定向到另一位置。
- 搜索复用 rg/fd，不跟随目录链接。固定版本二进制经 SHA-256 校验后随包附带，Pi 运行时设置离线模式。Pi 搜索子进程仅补充 Windows windowsHide 参数。
- PowerShell 复用 Pi 的取消、子进程清理和输出截断，每次展示完整命令与 cwd 单独确认。默认超时 120 秒，上限 600 秒。成功和失败结果都保存退出码与耗时。cwd 不是操作系统沙箱，命令可访问其他路径与网络。
- 打开浏览器使用一次性请求 ID；拒绝、超时或取消后清除请求。迟到回复不能授权新的调用。
- fetch_webpage 继续经 safeFetchText：验证全部 DNS 地址、固定公网地址连接、逐跳重验，只接受 text/html，并限制时间和解压后体积。

## 界面

Pi 原生消息投影为显示快照，思考内容和 provider 原始错误不会发往 renderer。工具调用使用原始 ID 关联结果，展示完整参数、截断输出、文件变更和退出码。连续工具消息在界面聚合为可展开的活动组，不改写模型历史。renderer 通过 revision 与退休 run 检查拒绝旧更新。

## 专注模式、桌面精灵与迁移

`focusMode` 是轻量设置开关（默认关闭），可在不离开当前会话的情况下切换为简洁助手语气并暂停主动对话。Live2D 桌面精灵窗口启动时默认不创建以保持轻量单窗口，用户从侧边栏或系统托盘切换时再按需创建并反映会话状态与表情动画。本地 Python TTS/STT sidecar 已按 ADR 0007 退役。

主对话、角色状态与长期记忆提取都使用 Pi 模型接口；OpenAI SDK 仅保留独立的向量嵌入能力。

旧 `history/*.json` 保留只读；显式导入只复制已完成的 user/assistant 文本到新 Pi 会话，旧工具卡不转成可执行调用。密钥和数据位置说明见 [迁移与隐私](PRIVACY_AND_MIGRATION.md)。

## 验证

`npm run check` 覆盖原生 JSONL、文件越界与 junction、工具循环、逐次授权、取消、设置加密和网络/内存测试。模型测试使用可控流，不访问真实 API。

`npm run smoke:electron` 在构建后启动隐藏的真实 Electron 窗口，使用隔离配置和本地 HTTP 模型 fixture 验证 preload、IPC、Pi 工具循环、授权界面、Windows safeStorage 与截图。测试不会读取用户设置。

打包后可追加 `-- --packaged`，使用相同 Electron 版本加载 `dist/win-unpacked/resources/app.asar`，验证归档内的依赖、preload 和 renderer，并实际执行随包 rg/fd。测试进程模拟打包资源路径，仍使用独立临时配置；不运行安装器。
