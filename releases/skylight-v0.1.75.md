# Astra 0.1.75 更新内容

## 本次更新

- 计划页默认打开「我的排期」。可以把待办拖到日期列、调整起止日期，也可以把一项工作拆到多个项目，分别记录开发和联调工时。
- 会话终端和项目终端支持并排查看两个 Shell。拖动分隔线可调整宽度，双击恢复均分。取消分屏或隐藏面板后，进程会继续运行。
- 用量明细增加相对用量、输出速度和缓存读写信息，方便比较不同模型的消耗。
- 改进会话列表的暂停和错误提示，减少历史中断或消息送达待确认时误报暂停的情况。

## 如何升级

从 [Astra 发布页](https://github.com/skylight-f/Astra/releases/tag/skylight-v0.1.75) 下载对应系统和架构的安装包，退出 Astra 后安装。

- macOS Apple Silicon 使用 `Astra-0.1.75-arm64.dmg`。
- Windows x64 使用 `Astra-0.1.75-win32-x64.exe`。
- Windows ARM64 使用 `Astra-0.1.75-win32-arm64.exe`。

也可通过 Homebrew 执行 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

支持 macOS 13 及以上版本的 Apple Silicon Mac、Windows 10 22H2 和 Windows 11。签名和公证状态见各平台更新清单。

个人排期中的拆分、工时和忽略设置仅保存在本机，不会回写禅道。

## 发布验证

公开发布以源码检查、候选检查和安装包校验成功为前提。具体执行结果见同一提交对应的 GitHub Actions 记录。
