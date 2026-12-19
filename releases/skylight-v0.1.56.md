# Astra 0.1.56 更新内容

## 本次更新

- 紧凑布局的侧栏直接显示当前项目的会话。会话筛选移到「新建会话」旁，项目切换仍在顶部。
- 已连接的 CodeBuddy 账号会在设置中显示可用模型。自定义供应商的列表和编辑区在同一张卡片内显示。
- CodeBuddy 为每个会话启动独立的 CLI 进程，避免多个会话共用提示词队列。CLI 未及时确认取消时，Astra 会关闭该会话的连接，续聊时重新加载原生会话。
- 目录知识库可以索引超过 300 份文件，目录扫描和文本总量限制继续生效。

## 如何升级

退出 Astra 后，下载并安装 `Astra-0.1.56-arm64.dmg`。[Astra 发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.56)

通过 Homebrew 安装的用户可以运行 `brew update && brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

本次发行提供适用于 macOS 13 或更高版本的 Apple Silicon 安装包。签名、公证和应用内自动安装能力以本版本的更新清单为准。

## 发布验证

源码检查、打包和安装包验证结果见对应的 [Astra 发布工作流](https://github.com/skylight-f/astra/actions/workflows/release.yml)。
