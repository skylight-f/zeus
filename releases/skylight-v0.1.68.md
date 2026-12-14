# Astra 0.1.68 更新内容

## 本次更新

- 项目目录移动或改名后，可选择新目录重新关联。若目录已被其他项目使用，可先查看合并预览。
- 在会话列表右键选择「批量操作」即可多选归档或删除。归档列表也支持按筛选结果批量删除，操作前请核对数量，删除后无法恢复。
- 会话重连时重新核对回复和排队状态，减少已完成会话仍显示运行中、正文上下跳动的问题。
- 通知中心显示待审批事项。修复选择完全访问后本轮仍反复询问的问题，改善图片读取审批和长路径显示。
- 获取模型前保存最新连接配置，兼容带 Bearer 前缀的密钥，并在认证失败时显示具体提示。

## 如何升级

从 [Astra 发布页](https://github.com/skylight-f/Astra/releases/tag/skylight-v0.1.68) 下载对应系统和架构的安装包，退出 Astra 后安装。

- macOS Apple Silicon 使用 `Astra-0.1.68-arm64.dmg`。
- Windows x64 使用 `Astra-0.1.68-win32-x64.exe`。
- Windows ARM64 使用 `Astra-0.1.68-win32-arm64.exe`。

Homebrew：`brew upgrade --cask skylight-f/tap/astra`。

## 系统要求与已知限制

支持 macOS 13 及以上版本的 Apple Silicon Mac、Windows 10 22H2 和 Windows 11。签名和公证状态见各平台更新清单。

## 发布验证

公开发布以源码检查、候选检查和安装包校验成功为前提。具体执行结果见同一提交对应的 GitHub Actions 记录。
