# Furina 1.2.0

Furina 是面向 Windows 10/11 x64 的简约桌面 Agent，以 Pi SDK 为底。主窗口只保留任务列表和对话；角色、Live2D、记忆与语音作为可选陪伴模式，默认关闭。关闭主窗口后程序驻留托盘。

## Pi 版本改造

- Pi 原生 AgentSession 负责模型调用、工具循环和上下文压缩，SessionManager 保存 JSONL；Furina 托管单活动运行、取消与界面事件。
- 支持 OpenAI、Anthropic、Gemini 和自定义 OpenAI 兼容端点。各供应商配置与密钥独立，当前运行使用固定快照。
- 选择目录后可使用 Pi 的 read / write / edit / ls / find / grep / PowerShell；没有工作区时仅开放聊天和网页工具。
- 文件路径经过真实路径检查，拒绝越界、junction / symlink 逃逸及解析失败。PowerShell 每次显示完整命令与工作目录并单独确认；工作目录不是系统沙箱。
- 工具活动折叠展示参数、输出、diff、退出码；切换会话会取消旧运行，过期确认不能执行工具。
- 保留 Tavily 搜索、受限网页读取和单次确认后的浏览器打开。
- 旧 JSON 历史只读；“导入并继续”仅复制已完成的用户/助手文本到新 Pi 会话。
- 可选陪伴模式保留本地语音、环境探测、sidecar 单次恢复、延迟诊断、长期记忆和 TTS。主动问候不开放任何工具。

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
3. 新建任务并按需选择工作区。需要角色和语音时，在设置中启用陪伴模式，然后新建陪伴会话。
4. 关闭主窗口只会隐藏到托盘；请用托盘“退出”完整结束程序和 TTS 子进程。

模型与 Embedding `baseURL` 可显式配置为 localhost；网页抓取工具不会因此放宽 SSRF 限制。网页抓取坚持 HTML-only 策略，仅接受 `text/html`，包括 `application/xhtml+xml` 在内的其他媒体类型会被拒绝。

## 数据位置与隐私

应用数据位于 Electron `userData` 目录下的 `ai-companion` 子目录：

- `settings.json`：非敏感设置与密钥配置状态。
- `secrets.dat`：由 Windows `safeStorage` 加密的供应商、搜索和嵌入密钥。
- `pi/sessions/*.jsonl`：Pi 原生会话、工具结果与压缩记录，本地明文。
- `history/*.json`：旧聊天历史，只读保留。
- `memory.json`：长期记忆，本地明文。

详见 [迁移与隐私说明](docs/PRIVACY_AND_MIGRATION.md)。

## 实时语音

语音仅在已启用的陪伴会话中可用，每次应用启动保持关闭。启用后，renderer
通过 AudioWorklet 持续产生 16 kHz PCM，主进程将其转发给本地
Silero VAD + faster-whisper sidecar；开口会立即打断旧回复。Python
和 Whisper 模型需要外置配置，详见 [本地实时语音指南](docs/VOICE.md)。
本地语音不可用时，文字聊天仍可继续，且不会自动切换到云端 STT。
推荐先安装 Python 3.11，再运行 `scripts/setup-voice.ps1`；应用会自动发现
生成的运行时清单，也允许手工设置覆盖。

## TTS

安装包只额外携带参考音频和 TTS 配置指南，不携带 Python 环境、ONNX 模型、GPT/SoVITS 权重或自动下载器。使用者需要自行准备外置运行环境和模型；配置方式见 [TTS 配置指南](docs/TTS.md)，打包后也可在应用 `resources/docs/TTS.md` 找到同一份指南。

## 发布说明

本项目生成的 Windows 包未进行公开代码签名，Windows SmartScreen 可能显示未知发布者提示。请仅从可信渠道分发并核对 `SHA256SUMS.txt`。

当前头像、Live2D、参考音频及声音权重按私人、非商业、小范围分发假设保留；公开发布前必须重新确认授权。详见 [第三方与素材声明](THIRD_PARTY_NOTICES.md)。

## 架构

核心设计与安全边界见 [架构说明](docs/ARCHITECTURE.md)。
