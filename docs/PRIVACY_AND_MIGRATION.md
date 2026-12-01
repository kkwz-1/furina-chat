# 迁移与隐私说明

## 密钥

Furina 1.1 将 `settings.json` 升级为 schema v2。以下内容不再以明文写入设置：

- Chat API Key
- Tavily API Key
- Embedding API Key

自定义、OpenAI、Anthropic、Gemini、Tavily 和 Embedding 密钥被合并成版本化 JSON，再由 Electron `safeStorage` 使用当前 Windows 用户上下文加密并写入 `secrets.dat`。

旧版迁移顺序为：

1. 读取旧明文设置；
2. 原子写入并验证加密密钥文件；
3. 原子重写 `settings.json`，移除明文。

若 Windows 安全存储不可用、加密失败或迁移中断，旧文件不会被清理或覆盖，界面会显示阻断性警告。程序不会生成明文备份。

renderer 永远不会取得已保存的密钥，只能读取 `hasApiKey` 等状态。密钥输入留空代表保留；只有显式“清除”才删除。

## 历史与记忆

本版本不加密聊天历史和长期记忆：

- `pi/sessions/*.jsonl` 保存 Pi 原生会话，包括完整工具参数、结果与压缩条目。
- `history/*.json` 保留旧会话，只读展示。显式导入仅复制已完成的用户和助手文本，保留原文件。
- `memory.json` 保存长期记忆及提取 checkpoint。

这些文件对当前 Windows 用户是普通本地明文。共享电脑、漫游配置或自动备份环境中，请自行保护用户目录。

所有活跃会话统一为芙宁娜对话，不再区分独立陪伴模式；旧版 `settings.json` 中的 `companionEnabled` 会在读取时安全忽略并在下次保存时清理，新引入的 `focusMode` 默认关闭。新安装长期记忆默认关闭，旧设置中的记忆偏好会保留；关闭后不会调用记忆模型或 Embedding，开启后仅在后台异步提取个人记忆与共同经历，“清空全部”会删除事实及提取 checkpoint。

Pi 空白会话遵循 SDK 的延迟写入规则：首次助手消息前只存在于内存；出现助手消息后写入原生 JSONL。恢复历史只恢复上下文，不自动重放未完成工具。

## 损坏恢复

无法解析的旧 JSON 历史、设置或记忆文件不会被静默覆盖。程序会尽量保留原文件，并创建带时间戳的 `.corrupt-*` 恢复副本；设置读取失败时会阻止继续写入。

Pi JSONL 的解析与追加采用 SDK 原生语义；请保留原文件备份后再手工修复，不将损坏文件作为旧 JSON 导入。

## 联网

应用不包含遥测、云同步或自动更新。联网只发生在用户配置或触发的能力中：

- Pi 模型供应商 / Embedding provider；
- 用户显式配置并启用的可选 HTTP 语音接口（STT/TTS，默认关闭，详见 ADR 0007）；
- 用户逐次确认的 PowerShell 命令可能访问系统和网络；
- Tavily 搜索；
- 受限的公网网页抓取；
- 用户单次确认后的系统浏览器打开。

模型和 Embedding 的显式 `baseURL` 可以指向 localhost；AI 网页抓取始终拒绝本机、私网、link-local、保留地址和带凭据 URL。
