# Astra 0.1.64 更新内容

## 本次更新

- 自动化规则有了专属会话。可以在会话里创建规则、查看最近运行、修改指令和调整排程。
- 知识库预览将 Markdown 笔记的属性和标签与正文分开展示。
- 修复 Codex 启动时模型目录更新与账号通知交错，导致发送前检查失败的问题。
- 重新打开会话时，可以看到退出时中断、尚未确认送达的消息和附件。此类消息不会自动重发。
- 模型选择器和会话侧栏会按型号显示品牌图标。MiMo 使用橙色小米标志，自定义连接优先使用手动上传的图标。
- 「关于 Astra」窗口加入启动页的双语标语「聚智能，成所想。」和「Many minds. One purpose.」。

## 如何升级

从 [Astra 发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.64) 下载对应系统和架构的安装包，退出 Astra 后安装。

- macOS Apple Silicon 使用 `Astra-0.1.64-arm64.dmg`。
- Windows x64 使用 `Astra-0.1.64-win32-x64.exe`。
- Windows ARM64 使用 `Astra-0.1.64-win32-arm64.exe`。

通过 Homebrew 安装的用户可运行 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

支持 macOS 13 及以上版本的 Apple Silicon Mac、Windows 10 22H2 和 Windows 11。签名和公证状态见各平台更新清单。

## 发布验证

公开发布以源码检查、候选检查和安装包校验成功为前提，具体执行结果见同一提交对应的 GitHub Actions 记录。
