# 本地实时语音

Furina 的首版实时语音由 Electron 主程序和一个本地 Python sidecar
组成。安装包只携带 sidecar 脚本与依赖清单，不包含 Python、Whisper
模型或远程 GPU 模型。

## 环境

- Python 3.11 x64（需要 Python Launcher `py.exe`）
- CUDA 可选；CPU 使用 `int8`，CUDA 使用 `int8_float16`
- faster-whisper GPU 路径需要 CUDA 12 cuBLAS 与 cuDNN 9

## 推荐安装

项目和安装包都提供显式运行的半自动安装脚本。脚本不会安装系统 Python、
不会修改 CUDA，也不会在应用后台静默下载模型。先安装 Python 3.11 x64，
然后运行：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/setup-voice.ps1
```

打包后可在应用 `resources/voice` 目录运行同名脚本。它会在
`%LOCALAPPDATA%\ai-companion\voice-runtime` 创建独立 venv、安装依赖、
下载 faster-whisper `turbo` 模型并执行真实模型探测。CUDA 探测失败时会
验证并改用 CPU int8。最终配置写入 `runtime.json`，应用在手工路径为空时
自动发现。

```powershell
# 强制 CPU 模式
powershell -ExecutionPolicy Bypass -File scripts/setup-voice.ps1 -Cpu

# 删除并重建受控的 voice-runtime 目录
powershell -ExecutionPolicy Bypass -File scripts/setup-voice.ps1 -Repair
```

如果不使用安装脚本，也可以在应用设置中显式填写 Python 和模型目录；
显式设置始终优先。每次应用启动时语音开关仍恢复为关闭，本地管线不可用
时不会上传音频或切换到云端 STT。

## 环境检测与诊断

设置页的“本地语音检测”会实际验证 Python、依赖、模型、CUDA、sidecar
以及当前 TTS。完整检测可能需要加载模型。应用保存最近 20 次话语的打断、
分段与首音耗时，并写入最多 5 MB 的轮转 JSONL；报告与日志都不包含 PCM、
转写文本、提示词或密钥。

sidecar 意外退出时只自动重启一次；麦克风拔出或恢复失败后必须由用户手动
重新开启语音。

## 数据与权限

- 麦克风只允许可信主窗口的主 frame 请求；视频和其他窗口被拒绝。
- renderer 产生 16 kHz、单声道 PCM16，并通过可转移 MessagePort
  发送；不会逐帧进行 JSON 或 base64 编码。
- sidecar 只监听随机 loopback 端口，并使用每次启动生成的令牌。
- 原始 PCM 仅保存在内存中，在完成、取消或失败后释放，不写入磁盘。
- 历史只保存最终转写。
- 诊断日志不保存转写正文或原始音频。

## 默认分段参数

- 静音结束阈值：600 ms
- 最短有效语音：384 ms
- 单次话语最长：30 秒

Silero VAD 确认开口时会立即发出 `speech.started`，旧 LLM、工具、
TTS、播放 epoch 与 Live2D 说话状态随即失效。短暂停顿后的重开通过
同一 `utteranceId` 的更高 revision 表示，迟到 revision 会被丢弃。
