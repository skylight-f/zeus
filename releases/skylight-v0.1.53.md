# Astra 0.1.53 更新内容

## 本次更新

- 恢复 macOS 菜单栏用量浮窗的玻璃背景和圆角。浅色与深色界面沿用 macOS 专用布局，深色文字在浅色桌面背景上也清晰可见。
- 修复右上角刷新按钮反复闪动。后台通知只读取现有用量，手动刷新仍可发起更新，期间按钮保持原位。

## 如何升级

退出 Astra 后，从[发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.53)下载并安装 Astra-0.1.53-arm64.dmg。

通过 Homebrew 安装的用户可以运行 `brew update && brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

本次发行提供适用于 macOS 13 或更高版本的 Apple Silicon 安装包。签名、公证和应用内自动安装能力以本版本的更新清单为准。

## 发布验证

源码检查、打包和安装包验证结果见对应版本的[发行流水线](https://github.com/skylight-f/astra/actions/workflows/release.yml)。
