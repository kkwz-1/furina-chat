# Furina 1.1.1

Furina 是面向 Windows 10/11 x64 的本地桌面 AI 伙伴。主窗口负责聊天与设置，Live2D 只运行在独立桌宠窗口；关闭聊天窗口后程序会驻留托盘。

## 1.1.1 重点

- 主进程 `ConversationRuntime` 是唯一会话真相：单活动运行、可取消、切换会话自动取消、迟到回调隔离。
- 严格遵循 OpenAI-compatible 工具调用 transcript：结构化调用保留 provider 原始 ID，并用逐条 `tool` 结果继续对话；历史中的工具卡只用于界面展示。
- 回复完成或取消后先保存到原会话，再通知界面；取消会保留部分回复并标记“已取消”。
- API、Tavily 与 Embedding 密钥使用 Windows Electron `safeStorage` 加密；renderer 只能读取“是否已配置”。
- `fetch_webpage` 阻止私网、loopback、link-local、保留地址与云元数据地址，并限制重定向、时间、类型和解压后大小。
- AI 每次请求 `open_webpage` 都必须显示完整 URL 并由用户单次确认。
- 长期记忆新安装默认关闭，旧安装保持原行为；可在设置中关闭或清空全部记忆。
- TTS 默认关闭，GPT-SoVITS / Genie-TTS 模型均为可选外置资源，不进入安装包。

## 环境

- Windows 10/11 x64
- Node.js 24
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

`check` 依次执行类型感知 ESLint、Node/Web TypeScript 检查和 Node 内置测试。`package` 只构建 Windows x64 的未签名 NSIS 安装包与 portable 包，并根据当前版本为两个产物生成 `dist/SHA256SUMS.txt`。

## 首次使用

1. 打开“设置”，填写兼容 OpenAI Chat Completions 的 API 地址、模型和密钥。
2. 需要搜索时另行填写 Tavily API Key。
3. 长期记忆与 TTS 默认关闭，可按需开启。
4. 关闭主窗口只会隐藏到托盘；请用托盘“退出”完整结束程序和 TTS 子进程。

模型与 Embedding `baseURL` 可显式配置为 localhost；网页抓取工具不会因此放宽 SSRF 限制。网页抓取坚持 HTML-only 策略，仅接受 `text/html`，包括 `application/xhtml+xml` 在内的其他媒体类型会被拒绝。

## 数据位置与隐私

应用数据位于 Electron `userData` 目录下的 `ai-companion` 子目录：

- `settings.json`：非敏感设置与密钥配置状态。
- `secrets.dat`：由 Windows `safeStorage` 加密的三类密钥。
- `history/*.json`：聊天历史，本地明文。
- `memory.json`：长期记忆，本地明文。

详见 [迁移与隐私说明](docs/PRIVACY_AND_MIGRATION.md)。

## 实时语音

语音模式默认关闭，并在每次应用启动时保持关闭。启用后，renderer
通过 AudioWorklet 持续产生 16 kHz PCM，主进程将其转发给本地
Silero VAD + faster-whisper sidecar；开口会立即打断旧回复。Python
和 Whisper 模型需要外置配置，详见 [本地实时语音指南](docs/VOICE.md)。
本地语音不可用时，文字聊天仍可继续，且不会自动切换到云端 STT。

## TTS

安装包只额外携带参考音频和 TTS 配置指南，不携带 Python 环境、ONNX 模型、GPT/SoVITS 权重或自动下载器。使用者需要自行准备外置运行环境和模型；配置方式见 [TTS 配置指南](docs/TTS.md)，打包后也可在应用 `resources/docs/TTS.md` 找到同一份指南。

## 发布说明

本项目生成的 Windows 包未进行公开代码签名，Windows SmartScreen 可能显示未知发布者提示。请仅从可信渠道分发并核对 `SHA256SUMS.txt`。

当前头像、Live2D、参考音频及声音权重按私人、非商业、小范围分发假设保留；公开发布前必须重新确认授权。详见 [第三方与素材声明](THIRD_PARTY_NOTICES.md)。

## 架构

核心设计与安全边界见 [架构说明](docs/ARCHITECTURE.md)。
