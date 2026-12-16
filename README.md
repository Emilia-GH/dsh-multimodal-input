# DSH Multimodal Input · 多模态输入

在支持图片输入的模型中直接粘贴 GIF。音频和视频可在「设置 → 模型」按渠道和模型开启。

## 安装与试用

1. 用 Node.js 24 在本目录运行 `npm pack`，在 DSH 插件管理中安装 `local-multimodal-input-1.2.0.tgz`，或直接安装本地目录。按 DSH 提示重启并刷新页面。
2. 在 DSH 主机安装 FFmpeg，确保服务账户能执行 `ffmpeg -version`。Windows 也可使用 DSH 主目录下 `bin/ffmpeg` 中的兼容程序。
3. 在资源管理器复制 GIF 文件，在输入框按 Ctrl+V，问「画面按时间顺序发生了哪些变化？」也支持拖放、回形针和 `/file`。与普通图片或文档分开添加。插件媒体每条消息合计最多 32 MiB。

## GIF 动图

- GIF 沿用图片输入能力，无须单独设置，旧版 GIF 开关不再生效。剪贴板需提供 GIF 文件、GIF 数据或内嵌的 GIF data URL。只复制到静态 PNG 时无法还原动画。插件不会自动下载外链。
- 草稿和历史保留原始动画。插件通过 DSH 文件附件保存原始字节，发送时本地采样最多 24 张 JPEG，附时间戳和说明。最长 5 分钟，极短变化可能漏掉。

## MP4 视频和音频

- Responses 优先使用 [video_read 客户端模式](https://developers.openai.com/api/docs/guides/tools-video-understanding)。模型按需请求元数据、时间段、帧率、裁剪尺寸和音轨，由主机 FFmpeg 读取。最多 6 轮读取，每次至多 64 帧，累计返回媒体约 32 MiB。网关拒绝视频、没有请求画面或读取超限时自动改用固定采样。
- Chat Completions 先通过 `video_url` 发送完整 MP4，包含原有音轨。收到不支持的错误、空回答、常见的无法观看提示或已知会忽略视频的 deepseek-flash 路由时回退。其他模型若忽略视频却给出正常回答，无法可靠检测。
- 回退使用最多 24 帧 JPEG，视频最长 20 分钟。开启音频且有音轨时附加音频。图片或音频仍需渠道和模型支持。独立音频支持 MP3、WAV 和 OGG。
- 视频请求可能需要多轮，会增加等待时间和费用。插件会等到原生请求结果确定后再显示回答。只发送适合与所选渠道分享的内容。依赖 DSH 内部 pi-ai 适配器，更新后需要复测。

## Development

GIF follows image input. MP4 uses native video first with a local frame fallback. Install FFmpeg on the DSH host. Run `npm run build` after editing client sources and `npm test` for offline tests. Set `DSH_INSTALL_DIR` to an installation with its SDK under `node_modules` to include integration tests. Optional `TEST_MP4` and `TEST_OGG` paths supply local media.

MIT © Emilia-GH
