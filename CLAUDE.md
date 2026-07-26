# Furina 开发约定

本文件只保留当前有效的仓库约定；产品说明见 `README.md`，架构见 `docs/ARCHITECTURE.md`。

## 目标

- Windows 10/11 x64。
- 单活动对话运行。
- 历史与记忆本地明文；仅 API 类密钥使用 Windows `safeStorage`。
- TTS 模型外置，不实现自动下载。
- 不做遥测、云同步、自动更新或远端 Git 推送。

## 核心边界

- renderer 只能调用 `send`、`cancel`、`switchSession` 等命令并消费 revisioned snapshot。
- `ConversationRuntime` 是消息、session、run 和取消状态的唯一所有者。
- AI、工具、记忆和 TTS 通过 `RunContext` 接收同一个根 `AbortSignal`。
- provider 原始错误不得发送到 renderer。
- 主/桌宠 preload 分离；所有敏感 IPC 都要校验当前主窗口 sender。
- `fetch_webpage` 必须通过 `safeFetchText`，不能直接使用全局 `fetch`。

## 工作流

```powershell
npm ci
npm run check
npm run build
npm run package
```

新行为先在 `tests/` 通过公开 seam 写失败测试，再实现最小修复。不要让测试直接依赖真实 Electron userData、真实 API 或真实 TTS。

## 不应提交

- `node_modules/`、`out/`、`dist/`、缓存；
- `genie-tts-model/`；
- GPT/SoVITS 权重与整合包；
- `.env`、明文密钥或用户数据。
