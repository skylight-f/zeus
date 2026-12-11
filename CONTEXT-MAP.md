# Astra 架构与领域边界

Astra 是本地优先的 macOS / Windows 桌面工作台。项目、任务和产品会话由 Astra 管理，推理与原生会话由所选运行时或模型服务提供。本文以当前工作树为准，各版本实际交付范围见对应的 [发布说明](releases)。

## 进程与数据流

1. **桌面界面**。React Renderer 展示项目、会话、代码和交付状态。窗口、菜单、系统及浏览器能力通过 Electron Main 和 [preload API](apps/desktop/src/preload/desktopApi.cts) 接入。业务请求和事件订阅使用 [本地传输层](apps/desktop/src/renderer/transport/localApiTransport.ts)。
2. **本机执行核心**。Main 按数据根身份连接或启动独立 [Execution Host](apps/desktop/src/main/executionHost.ts)，通过租约和心跳管理附着。Host 承载 [Fastify 本地服务](packages/local-server/src/index.ts)，在回环地址提供带令牌的 HTTP API 和 WebSocket 事件。关闭界面后活跃工作可继续，宿主按关闭协议和空闲状态收尾。启动、重连和身份核对见 [localServerRuntime.ts](apps/desktop/src/main/localServerRuntime.ts)。
3. **业务编排与运行时**。本地服务组装项目、任务、会话、队列、Git 交付、自动化和集成。版本化副作用命令采用 [命令信封](packages/shared/src/commandEnvelope.ts)，入口归属见 [命令治理注册表](packages/shared/src/commandGovernance.ts)。会话队列将已接纳的提交交给合适的运行路径，运行时返回事件、原生身份和结果。原生运行时按 [驱动契约](packages/ai-runtime/src/agentRuntimeContracts.ts) 注册，模型 API 连接由 [连接目录](packages/ai-runtime/src/modelConnectionCatalog.ts) 描述。新增接入的验收项见 [贡献指南](CONTRIBUTING.md#模型与运行时接入标准)。
4. **本地数据**。[存储包](packages/storage/src/index.ts) 使用 Node 原生 SQLite 保存业务事实，按 [表归属清单](packages/storage/src/tableOwnership.ts) 管理业务表、查询投影和辅助缓存。查询投影由持久事实派生。主进程通过 [数据根身份](apps/desktop/src/main/dataRootIdentity.ts) 核对 development、test、production 与应用发行身份；系统凭据通过对应平台的凭据服务隔离。

## 领域边界

| 领域 | 职责 |
| --- | --- |
| 工作管理 | 管理项目、环境、任务、工作区、数字员工配置及团队工作交付。通过稳定身份引用会话与执行结果。 |
| 会话编排 | 管理产品会话、提交、队列、轮次、运行分段和恢复。产品会话可跨运行分段连续展示。 |
| Agent Runtime | 管理运行时能力、原生会话、代次与协议适配，返回运行证据供会话编排消费。 |
| 执行与资产 | 管理命令、工具结果、附件和大型内容资产。会话及任务通过稳定引用使用资产。Git 操作使用 [Git 核心包](packages/git-core)。 |
| 知识与记忆 | 长期记忆参与会话上下文编译。本地知识库由 [知识库路由](packages/local-server/src/knowledgeRoutes.ts) 管理导入、索引与检索，可按配置使用本机 Ollama、模型连接和 WeKnora 团队服务。 |
| 集成与平台 | 管理外部集成、本机运行边界、系统能力和发行。发行名称、仓库、分支与渠道由 [发行配置](packages/distribution/src/config.json) 提供。 |

领域之间通过稳定 ID、版本化命令和查询结果，以及带顺序与幂等身份的领域事件交换信息。当前 Desktop Renderer、`@astra/local-server` 和 `@astra/storage` 各自承载多个领域。共享名词以 [领域词汇表](CONTEXT.md) 为准，已自动校验的依赖和表归属规则见 [架构检查](scripts/verify-architecture-governance.ts)。
