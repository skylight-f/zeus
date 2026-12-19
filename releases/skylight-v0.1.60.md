# Astra 0.1.60 更新内容

## 本次更新

- **更新检查沿用你的网络设置。** 检查版本和下载安装包都会遵循「设置 → 网络」中的选择。遇到临时网络故障会重试，检查失败时会说明原因，检查过程中不再显示上一次的结论。
- **知识库可以边索引边检索。** 大目录分批处理，先索引普通文档，再识别图片和 PDF。中断后点击「刷新目录」，可复用未变化的资料并重试未能提取的文件。
- **新增五种主题色。** 在「设置 → 通用 → 主题色」选择星际蓝、天空蓝、青松绿、靛蓝或石墨黑。选择即时生效，可独立搭配浅色、深色或跟随系统。
- **会话输入框更紧凑。** 支持调节推理强度的模型可在同一面板里切换模型和调整滑块。优化工具栏、发送按钮和定时任务图标。
- **修复创建任务时选项无法点击的问题。** 计划页和任务页共用任务类型、优先级和父任务选择器，右上角的导入与关闭按钮也已对齐。

## 如何升级

在「Astra → 检查更新」中下载新版本。若旧版无法连接更新服务，可直接下载 [Astra-0.1.60-arm64.dmg](https://github.com/skylight-f/astra/releases/download/skylight-v0.1.60/Astra-0.1.60-arm64.dmg)，退出 Astra 后安装。

通过 Homebrew 安装的用户可运行 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

本次提供 Apple Silicon 版安装包，需要 macOS 13 或更高版本。下载中断后重试会重新下载文件。签名与公证状态见更新清单。

## 发布验证

可在 [GitHub Actions](https://github.com/skylight-f/astra/actions/workflows/release.yml) 查看构建与安装包校验结果。下载后可对照 [更新清单](https://github.com/skylight-f/astra/releases/download/skylight-v0.1.60/astra-release-manifest.json) 核对 SHA-256。
