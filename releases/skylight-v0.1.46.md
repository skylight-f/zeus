# Astra 0.1.46 更新内容

## 本次更新

- macOS 上自动发现工作目录与 Astra 项目匹配的官方 Codex 会话。
- 接入已有会话时保留原生会话 ID。历史正文在打开会话时从 Codex 读取。
- 设置页的更新查询沿用 Astra 的发行渠道。

## 如何升级

从 [Astra 发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.46) 下载 Astra-0.1.46-arm64.dmg。通过 Homebrew 安装的用户可在 Astra 菜单中检查更新，或使用 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

面向 Apple Silicon Mac，要求 macOS 13 或更高版本。发现范围包括当前有本机项目、工作目录明确匹配的未归档 Codex 会话。

## 发布验证

源码检查和安装包校验结果见本次发行对应的 GitHub Actions 记录。
