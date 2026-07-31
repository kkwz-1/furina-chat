# 本地实时语音

Furina 的首版实时语音由 Electron 主程序和一个本地 Python sidecar
组成。安装包只携带 sidecar 脚本与依赖清单，不包含 Python、Whisper
模型或远程 GPU 模型。

## 环境

- Python 3.10–3.12 x64
- `pip install -r requirements.txt`
- 一个 faster-whisper 可读取的本地模型目录
- CUDA 可选；CPU 使用 `int8`，CUDA 默认使用 `int8_float16`

开发目录中的安装命令：

```powershell
python -m pip install -r scripts/voice_requirements.txt
```

在应用设置中填写 Python 可执行文件和模型目录，然后在聊天窗口打开
“本地实时语音”。每次应用启动时语音开关都会恢复为关闭，应用不会在
本地管线不可用时自动上传音频或切换到云端 STT。

## 数据与权限

- 麦克风只允许可信主窗口的主 frame 请求；视频和其他窗口被拒绝。
- renderer 产生 16 kHz、单声道 PCM16，并通过可转移 MessagePort
  发送；不会逐帧进行 JSON 或 base64 编码。
- sidecar 只监听随机 loopback 端口，并使用每次启动生成的令牌。
- 原始 PCM 仅保存在内存中，在完成、取消或失败后释放，不写入磁盘。
- 历史只保存最终转写。

## 默认分段参数

- 静音结束阈值：600 ms
- 最短有效语音：384 ms
- 单次话语最长：30 秒

Silero VAD 确认开口时会立即发出 `speech.started`，旧 LLM、工具、
TTS、播放 epoch 与 Live2D 说话状态随即失效。短暂停顿后的重开通过
同一 `utteranceId` 的更高 revision 表示，迟到 revision 会被丢弃。
