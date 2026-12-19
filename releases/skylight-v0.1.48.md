# Astra 0.1.48 更新内容

## 本次更新

- 修复续聊官方 Codex 会话时，恢复阶段收到空目标状态导致连接过早关闭的问题。
- 已存在的官方 Codex 会话仍使用原会话 ID 续聊。

## 如何升级

从 [Astra 发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.48) 下载 Astra-0.1.48-arm64.dmg。通过 Homebrew 安装的用户可在 Astra 菜单中检查更新，或使用 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

面向 Apple Silicon Mac，要求 macOS 13 或更高版本。

## 发布验证

源码检查和安装包校验结果见本次发行对应的 GitHub Actions 记录。
