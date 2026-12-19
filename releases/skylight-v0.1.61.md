# Astra 0.1.61 更新内容

## 本次更新

Windows 用户可以直接从 Astra 发布页下载安装包。Astra 现在使用统一的版本号，检查更新时按操作系统和处理器架构选择安装包。

## 如何升级

在 [Astra 发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.61) 选择适合电脑的文件，退出正在运行的 Astra 后安装。

- Windows 电脑使用 Intel 或 AMD 处理器时，下载 `Astra-0.1.61-win32-x64.exe`。
- Windows 电脑使用 ARM 处理器时，下载 `Astra-0.1.61-win32-arm64.exe`。
- Apple Silicon Mac 下载 `Astra-0.1.61-arm64.dmg`。通过 Homebrew 安装的用户可运行 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

支持 Windows 10 22H2、Windows 11 和运行 macOS 13 或更高版本的 Apple Silicon Mac。签名与公证状态见各平台更新清单。未签名的 Windows 安装包可能显示未知发布者提示，请先核对下载来源和 SHA-256 摘要。

## 发布验证

三个安装包均须来自同一提交。发布前检查安装包的架构、文件大小和 SHA-256 摘要，发布后对照 GitHub 附件和更新清单再次核验。
