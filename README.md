# DSH Multimodal Input · 多模态输入

把音频或视频粘贴、拖入 DeepSeek Harness 的对话框，预览后直接向当前模型提问。可以为每个渠道和模型分别开启音频与视频。

## 安装与试用

1. 下载本仓库的 ZIP 并解压。使用 Node.js 24，在包含 `package.json` 的目录运行 `npm pack`。仓库已包含前端构建产物。
2. 在 DSH 插件管理中安装生成的 `local-multimodal-input-1.0.2.tgz`。使用 Linux Web 配置时，也可以在该目录运行 `dsh plugin --profile web add "$PWD/local-multimodal-input-1.0.2.tgz"`。按 DSH 提示重启并刷新页面。
3. 若要通过 Responses 接口发送视频，请在运行 DSH 的主机安装 FFmpeg，确保服务账户能执行 `ffmpeg -version`。Windows 也可使用 DSH 主目录下 `bin/ffmpeg` 中的兼容程序。
4. 在「设置 → 模型」为目标模型打开对应输入。先用几秒钟的 MP4 测试，问「开头和结尾的画面有什么变化？」需要听声音时同时打开音频。

## 数据和限制

- 支持 MP3、WAV、OGG 和 MP4。渠道需要支持相应的媒体格式。模型开关无法为纯文本接口增加识别能力。
- Responses 模式在 DSH 主机本地抽取最多 24 帧，画面等比缩放到 960 × 720 以内。启用音频且存在音轨时另附音频。短暂动作可能漏掉，长视频建议先剪辑。
- Chat Completions 模式可能直接发送完整视频。媒体会传给所选渠道，可能产生额外费用。只发送适合分享的内容。
- 个人使用项目，依赖 DSH 内部接口。Windows 桌面版有实际收发测试。Linux x86_64 上使用 DSH 0.2.2-rc.5 和 0.3.0-rc.1 做过离线 SDK 测试，未完整验证 Linux 浏览器交互及各渠道支持情况。

## Development

Paste or drop audio and video into DeepSeek Harness. Enable each media type in the model settings. For Responses video input, install FFmpeg on the DSH host. Media is sent to the selected provider.

Run `npm run build` after editing `settings.js`, `media.js` or `runtime.js`. Run `npm test` for unit tests. Set `DSH_INSTALL_DIR` to a DSH installation with its SDK under `node_modules` to include offline integration tests. Optional `TEST_MP4` and `TEST_OGG` paths supply local test media.

MIT © Emilia-GH
