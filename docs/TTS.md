# TTS 配置指南

TTS 默认关闭。安装包只额外携带参考音频和本指南，不包含 Python 环境、语音模型、训练权重或自动下载器。建议先完成文本聊天配置，再自行准备外置 TTS 环境和模型。

## Genie-TTS

设置项：

- “Genie-TTS 工作目录”：可选；若填写，程序使用 `<目录>\runtime\python.exe`。
- “ONNX 模型目录”：自行准备的外置角色 ONNX 模型所在目录；安装包不会预置该模型。
- “参考音频”：留空时尝试使用安装包的 `ref_normal.wav`。
- “参考文本/语言”：必须与参考音频内容一致。

程序在本机 `127.0.0.1:9881` 启动 `genie_tts.Server:app`。外置环境需自行包含 Python、uvicorn、Genie-TTS 及其依赖。

## GPT-SoVITS

设置项：

- “GPT-SoVITS 工作目录”：整合包根目录，需包含 `runtime\python.exe` 与 `api_v2.py`。
- “GPT 模型路径”：自行准备的外置 `.ckpt` 文件。
- “SoVITS 模型路径”：自行准备的外置 `.pth` 文件。
- 文本语言、提示语言、参考音频和语速。

程序在本机 `127.0.0.1:9880` 启动 `api_v2.py`。权重文件不进入仓库或安装包。

## 降级与取消

- 缺少模型、Python 或本地服务不可用时，文字回复仍会完成。
- Agent 与普通回复使用同一逐句队列。
- 点击“停止”、切换会话或退出托盘会中止合成并发送 run-aware audio reset，已排队或迟到的旧音频不会播放。

## 分发

安装包的附加资源仅为 `ref_normal.wav` 与 `resources/docs/TTS.md`。模型与权重请由使用者根据各自许可自行准备；不要把 `genie-tts-model/`、GPT/SoVITS 权重目录或第三方整合包放入安装包。
