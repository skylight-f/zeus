# Astra 0.1.50 更新内容

## 本次更新

- 新增「计划」工作区，支持按需求、任务和 Bug 分组查看，也可切换到甘特图查看计划日期。
- 计划页可按 Astra 项目、来源、状态和优先级筛选。接入禅道后，可查看指派给我的事项、我参与的事项或指定项目的全部事项。
- 计划页和终端设置接入 TL Design，统一控件尺寸，并修复计划页视图切换条在滚动时被裁切的问题。
- 修复暂停后排队消息的续发和显示顺序，并在 Codex 会话写入被占用时显示提示。

## 如何升级

从 [Astra 发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.50) 下载 Astra-0.1.50-arm64.dmg，退出 Astra 后安装。通过 Homebrew 安装的用户可以运行 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

适用于运行 macOS 13 或更高版本的 Apple Silicon Mac。签名、公证和自动安装能力以本版本的更新清单为准。

## 发布验证

源码检查、打包和安装包验证结果见本版本对应的 [GitHub Actions](https://github.com/skylight-f/astra/actions/workflows/release.yml) 记录。
