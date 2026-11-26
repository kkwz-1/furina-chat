# 第三方与素材声明

本项目使用的主要开源组件包括 Pi（@earendil-works/pi-coding-agent、pi-ai）、Electron、React、Zustand、PixiJS、pixi-live2d-display、OpenAI Node SDK、Vite、TypeScript、Tailwind CSS 和 ESLint。各组件版权与许可仍归原作者所有；正式分发时应随安装包保留依赖许可信息。

Electron 版本支持政策与版本记录：

- <https://www.electronjs.org/docs/latest/tutorial/electron-timelines>
- <https://releases.electronjs.org/>

## Live2D

`src/renderer/public/vendor/` 中的 Cubism runtime，以及 `src/renderer/public/model/` 中的模型文件，可能受 Live2D Cubism SDK 条款和模型作者条款约束。仓库中的存在不代表获得公开再分发授权。

## 角色图像、模型与音频

头像、Live2D 模型、参考音频及 Furina 声音模型按“私人、非商业、小范围分发”假设继续使用。公开发布、商业使用、上传公共仓库或提供模型下载前，必须逐项确认：

- 原画与头像授权；
- Live2D 模型及纹理授权；
- 参考音频来源与声音权利；
- GPT/SoVITS、ONNX 模型和训练数据许可。

安装包不包含外置 TTS 模型或训练权重。

## 文件搜索工具

安装包包含 [ripgrep 14.1.1](https://github.com/BurntSushi/ripgrep/releases/tag/14.1.1) 和 [fd 10.2.0](https://github.com/sharkdp/fd/releases/tag/v10.2.0) 的 Windows x64 程序。构建时校验固定 SHA-256，许可证随包保存在 resources/pi-tools/licenses。

Pi 0.85.1 的 find/grep 启动参数有一处小型 Windows 适配：scripts/prepare-pi.mjs 添加 windowsHide，避免搜索弹出控制台。升级 Pi 时该脚本会要求复核。
