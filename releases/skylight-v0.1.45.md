# Astra 0.1.45 更新内容

## 本次更新

- 在已配置官方 Codex 本机历史目录的 macOS 上，Astra 新建的 Codex 会话可使用官方历史。已绑定到官方目录的会话继续使用原生会话 ID。
- Antigravity 新会话可使用 Google 的本地历史目录，官方 ACP 可以读取相应记录。Google 桌面端的会话列表共享仍待验证。
- 升级继续使用已有 Astra 数据，保留原有会话和归档状态。需要迁移的旧历史仍由维护人员手动处理。

## 如何升级

从 [Astra 发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.45) 下载 Astra-0.1.45-arm64.dmg，退出 Astra 后安装。使用 Homebrew 安装的用户可执行 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

面向 Apple Silicon Mac，要求 macOS 13 或更高版本。签名、公证及自动安装能力以发布清单为准。

## 发布验证

源码检查和安装包校验结果见本次发行对应的 GitHub Actions 记录。
