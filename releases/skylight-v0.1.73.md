# Astra 0.1.73 更新内容

## 本次更新

- 新增「消息助理」。通过 DWS 登录钉钉后，可在 Astra 中接收私聊和群聊 @ 消息。同一人的来信归入同一个会话，并标明每条消息的来源。
- 可选择模型分析来信、提取待确认事项并起草回复。连续消息可合并分析，支持后台通知、隐藏预览和免打扰时段。
- 可手动关联其他会话、项目和知识库，查看供模型参考的摘录。回复习惯可按账号学习、查看和清除。
- 支持引用钉钉原消息回复。请在发送前核对账号、会话和正文。投递结果不明确时，Astra 会保留草稿并阻止重复发送。

## 如何升级

从 [Astra 发布页](https://github.com/skylight-f/Astra/releases/tag/skylight-v0.1.73) 下载对应系统和架构的安装包，退出 Astra 后安装。

- macOS Apple Silicon 使用 `Astra-0.1.73-arm64.dmg`。
- Windows x64 使用 `Astra-0.1.73-win32-x64.exe`。
- Windows ARM64 使用 `Astra-0.1.73-win32-arm64.exe`。

也可通过 Homebrew 执行 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

支持 macOS 13 及以上版本的 Apple Silicon Mac、Windows 10 22H2 和 Windows 11。签名和公证状态见各平台更新清单。

消息监听、自动分析、资料检索、习惯学习和通知默认关闭。开启分析时，所选模型会收到相关来信和已启用的资料摘录。缺少原消息身份的历史消息仅支持复制回复。

## 发布验证

公开发布以源码检查、候选检查和安装包校验成功为前提。具体执行结果见同一提交对应的 GitHub Actions 记录。
