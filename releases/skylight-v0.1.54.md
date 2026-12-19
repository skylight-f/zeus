# Astra 0.1.54 更新内容

## 本次更新

- 新增 CodeBuddy 模型供应商。先在腾讯官方 CodeBuddy CLI 中登录，再到 Astra「设置 → 模型供应商 → CodeBuddy」检查连接。账号提供限免额度时，可在会话中选择「Hy4 flash（限时免费）」。
- 新增本地知识库工作区。支持录入文档和常见问题、导入文件、刷新目录索引，并从检索结果打开原文。
- 知识库支持 macOS 系统 OCR、本机 Ollama 问答和团队共享。同步更新计划工作区和时间线样式。

## 如何升级

退出 Astra 后，从[发布页](https://github.com/skylight-f/astra/releases/tag/skylight-v0.1.54)下载适用于本机的安装包。Apple Silicon Mac 使用 Astra-0.1.54-arm64.dmg。

通过 Homebrew 安装的用户可以运行 `brew update && brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

CodeBuddy 接入需要先安装并登录官方 CLI。Hy4 flash 的限免资格和额度由腾讯账号决定。

## 发布验证

安装包与产物校验结果见[发行流水线](https://github.com/skylight-f/astra/actions/workflows/release.yml)。
