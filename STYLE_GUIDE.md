# Astra 全项目样式指南

本指南适用于 Astra 桌面端主窗口、独立窗口和业务页面。桌面界面应让用户先看到当前对象和可执行操作，再看到辅助说明。顶层工作区贴合窗口边界，留白、标题和分隔线表达信息层级。

## 样式入口

[styles.css](apps/desktop/src/renderer/styles.css) 是桌面端唯一的全局样式文件。文件内集中维护基础变量、品牌色、文档默认样式、共用控件和工作台明暗主题。主窗口和独立窗口通过渲染入口加载这份样式。

新增业务样式使用语义变量，例如 `--astra-product-text`、`--astra-product-line` 和 `--astra-control-bg`。主题区负责把语义映射到具体色值。原生菜单、浏览器扩展和第三方编辑器在各自入口复用适用的视觉规则。

## 色彩与表面

| 界面用途 | 优先使用 |
| --- | --- |
| 窗口正文及工作区 | `--astra-product-canvas` |
| 内容面板、列表与弱化面板 | `--astra-product-panel`、`--astra-product-list`、`--astra-product-panel-muted` |
| 主文字、辅助说明与弱提示 | `--astra-product-text`、`--astra-product-muted`、`--astra-product-subtle` |
| 边界和弱分隔线 | `--astra-product-line`、`--astra-product-line-soft` |
| 控件、普通悬停和选中 | `--astra-control-bg`、`--astra-interaction-hover`、`--astra-product-selected` |
| 主操作和强调文字 | `--astra-product-accent`、`--astra-brand-text` |

浅色工作台以中性、接近白色的表面为主。深色正文、工具栏和静态卡片共用底层表面，侧栏、输入控件和浮层使用上一层表面。分隔线负责表达边界，阴影用于确有叠放关系的卡片和浮层。

主题色用于主操作与必要的交互反馈，默认使用星际蓝，可在「设置 → 通用」切换。业务状态优先复用领域已有的状态组件，配合文字或图标说明成功、警告或错误。选中、焦点、禁用和处理中状态应在明暗主题下清楚可辨。

开关滑块在两种主题下都使用浅色表面，开关状态由滑块位置和轨道颜色共同表达。项目标签、导航图标和任务状态保留各自的选中或状态色，避免通用正文颜色覆盖这些提示。

工作区导航和会话工具使用 Phosphor 图标。相同入口复用 [WorkspaceIcon](apps/desktop/src/renderer/ui/WorkspaceIcon.tsx)，独立导航用 20 px，消息操作用 18 px，行内图标通常用 16 px。图标跟随控件颜色，选中或处理中同时用形状或文字提示。文件类型和模型品牌保留原有标识。

## 字体、间距与圆角

- 应用界面使用系统字体 `--astra-font-ui`。代码、命令与适合等宽对齐的值使用 `--astra-font-code`。紧凑操作文字以 `--astra-font-size-ui` 的 13 px 为基线，常规表单操作高度为 32 px。
- 紧凑行内元素可用 8 px，表单分组可用 12 px，内容区块可用 16 px，页面主要分组可用 24 px。优先使用 `--astra-space-*`。空间有限时保留控件与关键状态的可见性，长名称按所在区域换行或截断。
- 控件和标签页使用 8 px，分段轨 10 px，卡片 12 px，独立工作面 16 px，较大的浮层 18 px。圆形标记和胶囊使用 `--astra-radius-pill`。容器是否需要圆角由它在页面中的层级决定。

## 页面与交互

| 场景 | 约定 |
| --- | --- |
| 项目标签 | 切换菜单、项目名称和关闭按钮各有独立的点击区域和键盘焦点。仅剩一个项目时隐藏关闭按钮 |
| 任务视图 | 表格右侧固定行内操作，标题列优先适应剩余宽度并保留手动设置。看板折叠后按实际列宽排列，空列保留拖放提示 |
| 会话输入 | 空白项目会话居中显示输入框，工作位置和分支放在框下。出现消息后，输入框与队列在底部对齐。窄栏优先保留正文和操作，次要信息可换行 |
| 消息操作 | 最新回复的操作直接可见。历史消息在悬停或键盘聚焦时显示操作并保留原有行高。触屏上操作始终可见 |
| 页面与导航 | 标题说明当前对象，工具栏放置该对象的操作。导航和列表复用 [SourceListRow](apps/desktop/src/renderer/ui/SourceListRow.tsx) 的悬停和选中规则 |
| 按钮与菜单 | 使用 [Button](apps/desktop/src/renderer/ui/Button.tsx) 和 [MenuSurface](apps/desktop/src/renderer/ui/MenuSurface.tsx)。同一操作区域明确主要动作，图标按钮提供可访问名称 |
| 表单与反馈 | 使用 [Form](apps/desktop/src/renderer/ui/Form.tsx)。让标签、输入框和错误提示关联，键盘焦点保持清晰 |
| 弹窗与抽屉 | 使用 [FormDialog](apps/desktop/src/renderer/ui/FormDialog.tsx)、[ModalPortal](apps/desktop/src/renderer/ui/ModalPortal.tsx) 或 [WorkspaceDrawer](apps/desktop/src/renderer/ui/WorkspaceDrawer.tsx)。标题和主要动作保持可见，内容区按需滚动 |
| 动效 | 状态变化约 80 ms，对象和工作面切换约 160 ms，浮层退出约 120 ms。使用 `--astra-motion-duration-*` 以沿用减少动态效果设置 |

## 维护与验收

1. 调整全局视觉规则时，同步修改全局样式文件和本指南。业务布局与领域特有的表现留在功能目录。
2. 用真实入口检查浅色、深色与跟随系统模式。涉及菜单、抽屉或独立窗口时，同时检查这些表面的字体、背景、边界和主题继承。
3. 在窄窗口、长文本和键盘操作下检查布局，覆盖焦点、悬停、选中、禁用以及实际涉及的加载、空态和错误。涉及动效时检查系统的减少动态效果设置。
4. 在当前任务的变更记录中给出实际验收范围和结果。
