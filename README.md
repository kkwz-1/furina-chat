# Furina 1.2.0

Furina 是面向 Windows 10/11 x64 的桌面伙伴与 Pi 驱动 Agent。每个会话都是与芙宁娜的统一对话，可按需绑定工作区执行本地任务，并支持一键切换“专注模式”；Live2D 桌面精灵按需开启，启动默认轻量单窗口。关闭主窗口后程序驻留托盘。

## 核心能力

- **统一芙宁娜会话与专注模式**：不再拆分 Agent / 陪伴模式；所有会话共用统一对话与分层系统提示词。标题栏和设置提供一键“专注模式”开关，在不离开当前会话的前提下切为简洁高效的助手语气并暂停主动打扰。
- Pi 原生 AgentSession 负责模型调用、工具循环和上下文压缩，SessionManager 保存 JSONL；Furina 托管单活动运行、取消与界面事件。
- 支持 OpenAI、Anthropic、Gemini 和自定义 OpenAI 兼容端点。各供应商配置与密钥独立，当前运行使用固定快照。
- 选择目录后可使用 Pi 的 read / write / edit / ls / find / grep / PowerShell；没有工作区时仅开放聊天和网页工具。
- 文件路径经过真实路径检查，拒绝越界、junction / symlink 逃逸及解析失败。PowerShell 每次显示完整命令与工作目录并单独确认；工作目录不是系统沙箱。
- 工具活动折叠展示参数、输出、diff、退出码；切换会话会取消旧运行，过期确认不能执行工具。
- 保留 Tavily 搜索、受限网页读取和单次确认后的浏览器打开。
- 支持可选的**工作区上下文**（纯文本读取工作区根目录 `AGENTS.md` / `.furina.md` / `CLAUDE.md`）、**显式勾选的本地 Skills**（`<userData>/ai-companion/skills/<id>/SKILL.md` 纯文本指令）以及**显式启用的本地 stdio MCP 工具**（逐次确认、不自动发现未知 Pi 扩展）。
- 旧 JSON 历史只读；“导入并继续”仅复制已完成的用户/助手文本到新 Pi 会话。
- 长期记忆与角色状态在回复结束后于后台异步更新，不阻塞下一轮输入；Live2D 桌面精灵可从侧边栏或托盘按需显示/隐藏（本地 Python TTS/STT sidecar 已按 ADR 0007 退役）。

## 环境

- Windows 10/11 x64
- Node.js 22.23 或更高版本
- npm 10 或更高版本

```powershell
npm ci
npm run dev
```

质量与发布命令：

```powershell
npm run check
npm run build
npm run package
```

`prepare:tools` 在开发或构建时下载并校验固定版本的 rg/fd，安装包内置这些程序，运行时离线使用。构建后运行 `npm run smoke:electron`，用隔离配置及本地模拟模型测试完整 Electron 流程，不使用真实 API 密钥。打包后运行 `npm run smoke:electron -- --packaged`，进一步验证实际 ASAR 归档与随包搜索工具。

`check` 依次执行类型感知 ESLint、Node/Web TypeScript 检查和 Node 内置测试。`package` 只构建 Windows x64 的未签名 NSIS 安装包与 portable 包，并根据当前版本为两个产物生成 `dist/SHA256SUMS.txt`。

## 首次使用

1. 打开“设置”，选择供应商、模型和 API Key；自定义供应商额外填写 API 地址。
2. 需要搜索时另行填写 Tavily API Key。
3. 直接在主窗口与芙宁娜对话，或点击“选择工作区”绑定目录执行本地任务；需要简洁助手语气时点击标题栏一键开启“专注模式”。需要桌面精灵时在侧边栏或托盘中按需开启。
4. 关闭主窗口只会隐藏到托盘；请用托盘“退出”完整结束程序。

模型与 Embedding `baseURL` 可显式配置为 localhost；网页抓取工具不会因此放宽 SSRF 限制。网页抓取坚持 HTML-only 策略，仅接受 `text/html`，包括 `application/xhtml+xml` 在内的其他媒体类型会被拒绝。

## 数据位置与隐私

应用数据位于 Electron `userData` 目录下的 `ai-companion` 子目录：

- `settings.json`：非敏感设置与密钥配置状态。
- `secrets.dat`：由 Windows `safeStorage` 加密的供应商、搜索和嵌入密钥。
- `pi/sessions/*.jsonl`：Pi 原生会话、工具结果与压缩记录，本地明文。
- `skills/<id>/SKILL.md`：可选本地技能目录（仅加载用户在设置中显式勾选的纯文本指令）。
- `history/*.json`：旧聊天历史，只读保留。
- `memory.json`：长期记忆，本地明文。

详见 [迁移与隐私说明](docs/PRIVACY_AND_MIGRATION.md)。

## 发布说明

本项目生成的 Windows 包未进行公开代码签名，Windows SmartScreen 可能显示未知发布者提示。请仅从可信渠道分发并核对 `SHA256SUMS.txt`。

当前头像与 Live2D 模型按私人、非商业、小范围分发假设保留；公开发布前必须重新确认授权。详见 [第三方与素材声明](THIRD_PARTY_NOTICES.md)。

## 架构

核心设计与安全边界见 [架构说明](docs/ARCHITECTURE.md)。
