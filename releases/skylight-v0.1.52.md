# Astra 0.1.52 更新内容

## 本次更新

- 日程看板和月历共用详情浮层，打开详情时保留视图宽度。点击月历里的计划排期，可以先查看项目和日期，再打开原事项。
- 按编号导入的禅道需求在当前项目中继续可见，即使禅道的「指派给我」或「我参与的」范围没有返回原单。需求列表和详情显示禅道原单编号。
- 计划页把视图切换移到标题旁，便于在需求、任务、Bug 和甘特图之间切换。

## 如何升级

退出 Astra 后，从发布页下载并安装 `Astra-0.1.52-arm64.dmg`。[查看发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.52)

通过 Homebrew 安装的用户可以运行 `brew update && brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

本次发行提供适用于 macOS 13 或更高版本的 Apple Silicon 安装包。签名、公证和应用内自动安装能力以本版本的更新清单为准。

## 发布验证

源码检查、打包和安装包验证结果见对应版本的流水线记录。[查看 GitHub Actions](https://github.com/skylight-f/astra/actions/workflows/release.yml)
