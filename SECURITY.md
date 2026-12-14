# Security Policy

## Supported Versions

Astra 的安全修复面向当前发行分支和最新正式版本。独立发行的分支与仓库见 [发行配置](packages/distribution/src/config.json)。

## Reporting a Vulnerability

请在受影响发行版的仓库通过 GitHub Security Advisories 私下报告，并说明受影响版本、操作系统、CPU 架构和最小复现步骤。[Astra 独立发行](https://github.com/skylight-f/Astra/security) · [上游发行](https://github.com/imchenway/zeus/security)

请勿在公开 Issue 中粘贴凭据、证书材料、私有仓库内容或完整终端日志。

## Scope

Astra 的安全边界包括本地 API 和 WebSocket 令牌、系统凭据、运行时权限、浏览器与电脑控制、Git 写操作、远程集成和升级。签名、公证与校验信息分别以对应平台的发布清单为准。
