# Astra 0.1.59 更新内容

## 本次更新

- **回复中也能安排下一步。** 默认按 `Enter` 排队，按 `⌘Enter` 把补充指令发给当前回复。可以在「设置 → 通用 → 会话输入」切换默认方式，也可以在输入框上方编辑、排序或删除排队消息。
- **输入建议可以先采纳再改。** 出现灰字建议时，按 `Tab` 补全，按 `Esc` 忽略。采纳后可以继续编辑或撤销。
- **会话状态更清楚。** 切换会话和查看长回复时更好地保留阅读位置。发送失败和送达待确认分别提供重试与核对入口，减少重复发送。
- **修复 Codex 模型列表读取超时被误报为启动失败的问题。** 模型目录加载较慢时会自动补读一次，仍然超时会提示稍后重试。
- **工作台更易浏览。** 统一导航、工具栏和消息操作图标，调整任务列表与看板的间距。文件变更中优先显示文件名，窄窗口下错误提示的操作按钮可以换行。

## 如何升级

退出 Astra 后，下载并安装 [Astra-0.1.59-arm64.dmg](https://github.com/skylight-f/astra/releases/download/skylight-v0.1.59/Astra-0.1.59-arm64.dmg)。

通过 Homebrew 安装的用户可运行 `brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

支持搭载 Apple Silicon 的 Mac，需要 macOS 13 或更高版本。引导仅在当前模型和会话状态支持时可用。签名与公证状态见本次发布的更新清单。

## 发布验证

可在 [GitHub Actions](https://github.com/skylight-f/astra/actions/workflows/release.yml) 查看源码检查、候选构建与安装包校验结果。下载后可对照 [更新清单](https://github.com/skylight-f/astra/releases/download/skylight-v0.1.59/astra-release-manifest.json) 核对 SHA-256。
