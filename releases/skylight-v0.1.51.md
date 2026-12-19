# Astra 0.1.51 更新内容

## 本次更新

- 新增「日程」工作区。连接钉钉 DWS 后，可在看板和月历中查看「我的日历」，也能在月历中查看 Astra 的计划排期。已结束的会议默认归入「已完成」，手动设置的状态优先。
- 日程和计划事项的详情改为浮层，打开时保留原视图宽度。计划的开始和结束日期使用统一的日期选择器。
- 计划页支持按禅道需求编号查询和导入，导入前可选择 Astra 项目。禅道列表支持手动刷新。
- 菜单栏用量可通过下拉切换供应商，集中查看官方额度、本机统计和近七日 Token 趋势。
- 会话过程默认收起，正在执行的阶段会在入口显示最近一项操作，展开后可查看详细过程。

## 如何升级

退出 Astra 后，从发布页下载并安装 `Astra-0.1.51-arm64.dmg`。[查看发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.51)

通过 Homebrew 安装的用户可以运行 `brew update && brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

本次发行提供适用于 macOS 13 或更高版本的 Apple Silicon 安装包。签名、公证和应用内自动安装能力以本版本的更新清单为准。

## 发布验证

源码检查、打包和安装包验证结果见对应版本的流水线记录。[查看 GitHub Actions](https://github.com/skylight-f/astra/actions/workflows/release.yml)
