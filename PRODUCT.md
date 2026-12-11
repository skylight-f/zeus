# Astra Product Context

register: product

## 产品定位

Astra 是一款 AI 研发工作台，将项目与任务管理、Coding Agent 会话、代码理解、Git 变更审查和自动化协作整合在同一个工作空间中。

## 用户与场景

- 个人开发者：统一调度 AI 编程任务，并串联任务、会话、Git diff 和运行验收结果。
- 技术负责人：快速理解陌生项目的模块、接口、表和调用链，基于真实源码和 SQL/DDL 判断影响范围。
- 开源维护者：把 issue、任务、终端日志、代码变更和远程通知串成一个闭环。

## Aha Moment

用户添加真实项目后，可以浏览源码、整理任务、进入 Coding Agent 会话，并在同一工作区审查产生的 Git 变更。

## 产品入口

使用方式、macOS 和 Windows 下载入口见 [README](README.md)。本机进程、运行时和数据边界见 [架构与领域边界](CONTEXT-MAP.md)。各版本已发布的能力和安装包见对应的 [发布说明](releases)。

## 非目标

- 不是云端 SaaS，不默认上传源码、终端日志、Git diff、SQLite 数据或 Telegram 消息。
- 不是通用数据库管理工具，不替代专业 DBA 工具。
- 不是任意 shell / Git 执行器；高风险 shell、Git 写操作、文件删除和远程触发 Runtime 必须保留二次确认与审计。
- 不是 AI 回复模拟器；AI CLI 未安装、未登录或不可用时，只展示配置原因，不生成假回复。
- 不使用 mock 数据、假项目、假任务、假终端输出、假 AI 回复。

## 产品原则

- 用户拥有项目数据、执行权限和外部集成的明确控制权。
- 无真实来源不展示业务数据。
- 外部工具缺失时清楚显示“需要配置”，不伪造结果。
- 高风险 Git、Shell、文件操作默认二次确认。
- 所有摘要和任务上下文都必须能追溯到真实源码、SQL、DDL、Git、Runtime、Telegram update 或用户明确创建的记录。
