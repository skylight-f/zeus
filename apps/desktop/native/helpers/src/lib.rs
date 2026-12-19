//! Astra 桌面端跨平台原生小助手。
//!
//! Git askpass 与浏览器 Native Messaging 宿主共享相同的协议、边界校验和流程，
//! 平台差异只保留系统凭据库、原生窗口、文件权限与进程接口。

pub mod askpass;
pub mod browser_host;
pub mod platform;
