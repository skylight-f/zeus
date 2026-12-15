# Astra 0.1.72 更新内容

## 本次更新

- 工作区默认进入会话视图，重启后恢复上次使用的项目。在设置中可搜索、重命名或移除项目，移除时保留本地目录和文件。
- 禅道计划页先显示本机缓存，再刷新列表。认证失效时仍可查看已有数据，并可前往设置重新认证。
- 改进 CodeBuddy 登录指引和延迟工具调用的审批识别。
- 修复 Windows 安装器升级参数，调整用量窗口和侧栏布局。

## 如何升级

从 [Astra 发布页](https://github.com/skylight-f/Astra/releases/tag/skylight-v0.1.72) 下载对应系统和架构的安装包，退出 Astra 后安装。

- macOS Apple Silicon 使用 `Astra-0.1.72-arm64.dmg`。
- Windows x64 使用 `Astra-0.1.72-win32-x64.exe`。
- Windows ARM64 使用 `Astra-0.1.72-win32-arm64.exe`。

Homebrew：`brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

支持 macOS 13 及以上版本的 Apple Silicon Mac、Windows 10 22H2 和 Windows 11。签名和公证状态见各平台更新清单。

## 发布验证

公开发布以源码检查、候选检查和安装包校验成功为前提；具体执行结果见同一提交对应的 GitHub Actions 记录。
