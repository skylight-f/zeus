<div align="center">

# Astra

**把任务、代码和 AI 团队放在一起。**

本地优先的 AI 研发工作台 · macOS / Windows

[官网](https://zeus-ai-workbench.imchenway.chatgpt.site/) · [下载](#下载与安装) · [升级](#升级-astra) · [产品导览](https://zeus-ai-workbench.imchenway.chatgpt.site/tour.html) · [问题反馈](https://github.com/skylight-f/Astra/issues)

[![Latest release](https://img.shields.io/github/v/release/skylight-f/Astra?style=flat-square&color=7560D8&label=release)](https://github.com/skylight-f/Astra/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-7560D8?style=flat-square)](COPYING)

<a href="https://zeus-ai-workbench.imchenway.chatgpt.site/">
  <img src=".github/assets/astra-hero.png" width="420" alt="Astra 品牌插画：坐在云上使用电脑的宙斯">
</a>

</div>

Astra 将项目任务、AI 会话、源码编辑、Git 和自动化协作整合在同一个桌面工作空间。从拆解需求、讨论方案，到修改代码、检查差异与交付，让工作围绕项目持续展开。

使用 CodeBuddy 模型时，先在腾讯官方 CodeBuddy CLI 中运行 `codebuddy` 登录，再到 Astra 的「设置 → 模型供应商 → CodeBuddy」检查连接。模型列表随账号权益变化，积分倍率来自 CLI。Hy4 flash 限免额度用尽时，可点击「消耗积分继续」续接本轮，普通重试仍使用原模型。

## 项目里的事，在一个地方完成

| 工作区 | 可以做什么 |
| --- | --- |
| **任务管理** | 在列表与看板之间切换，管理状态、优先级、标签和截止时间，关联任务会话。 |
| **计划** | 在「全部计划」按需求、任务和 Bug 分组查看。新建时请确认目标项目。已筛选项目、从需求下新建或只有一个可选项目时会自动填入。点击 Astra 事项可在浮层中设置起止日期，再到甘特图查看排期。在日期表头滚动鼠标滚轮，或在图中横向滑动，可连续查看前后日期。聚焦时间轴后，左右方向键按天移动，按住 Shift 则按一屏移动。禅道默认显示「指派给我」，也可查看「我参与的」或浏览「全部项目事项」。禅道列表在当前窗口内复用 5 分钟，点击「刷新禅道」可立即更新。按编号导入需求时默认选中当前 Astra 项目，确认前可换项目，导入后可在「已导入的禅道事项」中找到。Astra 新建的事项推送后仍标为「Astra」。 |
| **源码** | 浏览目录、搜索文件、多标签编辑与保存，在查看改动时定位到对应源码。 |
| **Git** | 查看多仓库状态、Diff 和提交历史，管理分支、比较改动并处理合并。 |
| **自定义命令** | 配置全局或项目命令，设置参数与超时，查看运行日志、生成文件和执行历史。 |

需要隔离开发时，可以为会话创建独立的 Git 工作树。多仓库项目支持分别选择各仓库的来源分支和工作树分支，并按仓库查看与交付改动。

## 日程

「日程」默认打开月历，可切换到看板。两种视图共用钉钉「我的日历」。月历也会显示 Astra「计划」中已排期的需求、任务和缺陷。点击看板或月历中的日程会在条目旁打开详情浮层，点击月历中的排期可先预览详情，再打开原事项。已结束的会议默认归入「已完成」，手动设置的跟进状态优先。转为任务时再选择 Astra 项目。

安装[钉钉 DWS CLI](https://open.dingtalk.com/dingtalk-dev/wiki)并运行 `dws auth login` 授权后，在「日程 → 连接钉钉」选择账号并启用同步。Astra 运行期间接收变更通知，启动或重新连接时补查当月、上月和未来三个月。

## 本地知识库

从左侧进入「知识库」，在左下角新建或切换知识库。点旁边的「知识库信息」可查看关联目录、编辑或删除当前库。侧栏按目录层级展示文档，点击文档可在右侧阅读。通过侧栏顶部的快捷入口或右上角的「知识库工具」打开检索、问答或知识图谱，点击「返回资料」继续阅读。知识库问答与图谱生成使用 Codex 时，工作目录固定在 Astra 数据目录下的 `workspaces/knowledge`。

在侧栏顶部可以录入文档或 FAQ，也可导入 PDF、扫描图片、Word（DOCX）、Markdown 和 UTF-8 文本文件。macOS 使用系统 OCR。在没有系统 OCR 的环境，扫描件可使用本机 Ollama 的视觉模型。资料和索引保存在本机，可以从检索结果打开原文。

新建时可选择本地目录，Astra 会先分批索引目录和子目录中的文档，再识别图片和 PDF。已完成的资料可以立即检索。修改源文件或中断后，点击「刷新目录」即可复用内容未变的索引，重试之前未能提取的文件。只有完整扫描结束后，才会移除已从目录删除的文件索引。删除知识库会清除 Astra 中的资料和索引，源目录及文件保留在原处。

- **混合检索**。启动本机 Ollama 并安装向量模型，例如 `ollama pull qwen3-embedding:0.6b`。展开「检索 → 向量索引」建立索引，可选择混合、向量或关键词检索。新资料和目录更新会补建向量索引。
- **问答和知识图谱**。从「设置 → 模型」已配置的文本模型中选择一个。提问会发送问题和匹配片段，提取实体关系会发送待处理片段。答案和图谱关系都可以回到原文。
- **团队共享**。在托管电脑打开「知识库 → 团队共享 → 本机托管」，选择团队网络可达的地址并启动托管。生成成员邀请后，选择本地库并保存授权。成员在自己的 Astra 里粘贴邀请，可浏览和检索获准的知识库。编辑权限可添加或修改手工资料，管理员还可删除手工资料。目录型知识库由托管电脑刷新，成员随即可查到更新后的资料。主机地址和端口需要对团队成员可达，托管停止后可以在原地址重新启动。

## 让 AI 接着往下做

- **AI 会话**：带上项目上下文讨论、规划和执行，选择模型与推理级别，查看执行过程。停止当前回复后，可点击「继续」接着处理原请求。也可以在原会话补充指令。
  - 回复进行时，按 `Enter` 默认排队，当前回复结束后再发送。需要补充给当前回复时，点「引导」或按 `⌘Enter`（Windows 和 Linux 用 `Ctrl+Enter`）。可在「设置 → 通用 → 会话输入」切换默认方式，组合键始终用于另一个可用操作。
  - 输入框上方可编辑、删除和排序排队消息。要引导其中一条，先将它移到队首。灰字建议可按 `Tab` 采纳后继续编辑，按 `Esc` 忽略。
- **数字员工**：为员工配置工作方式、模型、技能和记忆，复用不同角色的工作设置。
- **可视化团队**：把员工拖入画布、连接依赖、配置节点，在运行视图中查看分工进度与交付。
- **自动化** 支持按时间或任务事件触发。可在会话中要求创建规则，也可从自动化列表打开专属会话，查看最近运行、修改指令或调整排程。默认动作在同一会话中连续执行，员工和项目任务保留各自的执行记录。自动化会话使用 Astra 数据目录下的 `workspaces/automations`，调整目标项目或顺序不会切换会话。
- **Skills 与插件**：从本地目录或 Git 仓库安装扩展，按工作类型配置默认技能，管理插件提供的 MCP 工具与应用连接。

还可以按需连接 **Telegram 私聊机器人**，绑定项目与执行角色，并配置远程审批。

想先了解操作方式，可以打开[产品导览](https://zeus-ai-workbench.imchenway.chatgpt.site/tour.html)。导览使用示例内容；实际项目操作在 Astra 桌面应用中完成。

## 下载与安装

在 [Astra 最新发布](https://github.com/skylight-f/Astra/releases/latest)下载当前系统对应的安装包。

Windows 10 22H2 和 Windows 11 用户可在「设置 → 系统 → 系统信息」查看系统类型。Intel 或 AMD 电脑下载 `win32-x64.exe` 结尾的安装包，ARM 电脑下载 `win32-arm64.exe` 结尾的安装包。

macOS 13 或更高版本的 Apple Silicon Mac 可通过 Homebrew 安装。

```bash
brew install --cask skylight-f/tap/astra
```

<details>
<summary><strong>macOS 首次打开出现安全提示</strong></summary>

签名与公证状态以对应版本的发布清单为准。如果 macOS 提示无法验证 Astra：

1. 确认安装包来自本 README 的下载链接或本仓库的正式发布页。
2. 关闭提示，打开「系统设置 → 隐私与安全性」。
3. 在安全性区域找到 Astra，点击「仍要打开」，再按系统提示确认。

如果没有看到该选项，请先再次尝试启动 Astra，再返回设置页面。可参考 [Apple 官方说明](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac)。

</details>

### 升级 Astra

通过 Homebrew 安装的用户可以先保存工作并退出 Astra，再运行以下命令。

```bash
brew update && brew upgrade --cask skylight-f/tap/astra
```

升级后可运行 `brew list --cask --versions astra` 查看已安装版本。

在「设置 → 发布与更新」点击「检查更新」，或选择菜单栏的「Astra → 检查更新…」，都能打开同一个更新窗口。发现匹配的安装包后，Astra 会自动下载并校验，安装前会请你确认。也可以先退出 Astra，再下载并安装对应系统与架构的安装包。更新内容、签名和公证状态见对应版本的发布说明和清单。[查看最新发布](https://github.com/skylight-f/Astra/releases/latest)

## 开始使用

macOS 可以通过菜单栏图标或「显示 → 菜单栏用量」打开用量浮窗。「设置 → 用量」用同一日历展示本地账本和官方账户的每日统计。

1. **添加项目**：选择你的本地项目目录，让任务、会话和代码围绕同一个项目组织。
2. **配置模型接入**：在设置中完成所选服务的登录或凭据配置，选择要使用的模型。
3. **创建任务并开始工作**：新建会话，或选择已配置的数字员工、团队处理任务。
4. **检查与交付**：阅读源码和 Git 差异，运行项目命令验证结果，再完成相应的提交与合并操作。

Astra 采用本地优先的工作方式。使用外部模型、插件或集成时，相关内容会按配置与相应服务通信；模型能力与可用选项取决于所选接入方式。

## 本地开发

建议使用 **Node.js 24.x** 和 **pnpm 10.31.0**，支持范围见 [package.json](package.json)。

```bash
git clone --branch develop https://github.com/skylight-f/Astra.git
cd Astra
pnpm install --frozen-lockfile
pnpm dev
```

开发模式默认使用独立数据目录，与安装版数据隔离。

### 更新已有源码

在本项目目录内执行以下命令，拉取当前跟踪分支的更新并按锁文件同步依赖。

```bash
git pull --ff-only
pnpm install --frozen-lockfile
pnpm dev
```

<details>
<summary><strong>原生构建与验证</strong></summary>

桌面构建包含原生组件，除 Node.js 与 pnpm 外，还需要相应的平台工具链：

- macOS：Xcode Command Line Tools、Rust / Cargo。
- Windows：MSVC、Rust MSVC 工具链、.NET 8 SDK；可参考仓库的 [CI 配置](.github/workflows/ci.yml)。

提交前运行仓库统一检查：

```bash
pnpm verify:publish
```

该命令覆盖冲突与空白检查、变更文件格式、lint、架构边界、类型检查和生产构建。完整贡献与发布约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

</details>

## 参与贡献

欢迎报告问题、讨论需求和提交改进。

- **问题与建议**：[创建 Issue](https://github.com/skylight-f/Astra/issues/new/choose)，附上版本、系统和复现步骤。
- **代码与文档贡献**：先阅读[贡献指南](CONTRIBUTING.md)。
- **源码入口与数据流**：参见 [架构与领域边界](CONTEXT-MAP.md)。
- **安全问题**：按[安全政策](SECURITY.md)私下报告，请勿在公开 Issue 中粘贴凭据或私有项目内容。

## 许可证

Astra 的桌面应用按 GPL-3.0 分发。原有源码的 Apache-2.0 条款和第三方归属说明随项目保留。[GPL-3.0](COPYING) · [Apache-2.0](LICENSE) · [第三方声明](NOTICE)
