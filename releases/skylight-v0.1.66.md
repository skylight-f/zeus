# Astra 0.1.66 更新内容

## 本次更新

- 下一条消息的建议直接以灰字显示在输入框内。顺着建议输入时，灰字只显示还没写的部分。按 `Tab` 补齐，按 `Esc` 忽略。采纳后可以继续编辑或撤销，不会自动发送。
- 修复切换模型后输入建议仍使用原供应商的问题。选择「跟随当前会话模型」时，建议会跟随新选的 Codex 模型。
- 工作区统一使用紧凑布局，侧栏只列出当前项目的会话。右侧工具栏的铃铛可查看未读通知。
- macOS 菜单栏的用量列表在供应商名称旁显示对应图标，方便区分不同来源。

## 如何升级

从 [Astra 发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.66) 下载对应系统和架构的安装包，退出 Astra 后安装。

- macOS Apple Silicon 使用 `Astra-0.1.66-arm64.dmg`。
- Windows x64 使用 `Astra-0.1.66-win32-x64.exe`。
- Windows ARM64 使用 `Astra-0.1.66-win32-arm64.exe`。

通过 Homebrew 安装的用户可运行 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

支持 macOS 13 及以上版本的 Apple Silicon Mac、Windows 10 22H2 和 Windows 11。签名和公证状态见各平台更新清单。

## 发布验证

公开发布以源码检查、候选检查和安装包校验成功为前提，具体执行结果见同一提交对应的 GitHub Actions 记录。
