# Astra 0.1.47 更新内容

## 本次更新

- 首次打开从官方 Codex 同步的会话时立即读取历史正文。
- 修复在 Astra 里第一次回复已有 Codex 会话时因缺少执行上下文而无法发送的问题，继续使用原 Codex 会话 ID。

## 如何升级

从 [Astra 发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.47) 下载 Astra-0.1.47-arm64.dmg。通过 Homebrew 安装的用户可在 Astra 菜单中检查更新，或使用 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

面向 Apple Silicon Mac，要求 macOS 13 或更高版本。发现范围包括当前有本机项目、工作目录明确匹配的未归档 Codex 会话。

## 发布验证

源码检查和安装包校验结果见本次发行对应的 GitHub Actions 记录。
