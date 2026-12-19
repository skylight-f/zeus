//! Git 与本地模型共用的原生认证入口；秘密只经系统凭据库与匿名管道传递。

use std::io::Read;

use crate::platform;

/// 与 OpenSSH askpass 的单行输入上限保持一致，预留换行和结束字符。
pub const MAX_SECRET_BYTES: usize = 1022;
/// 原生入口只接受一条有界提示。
pub const MAX_PROMPT_BYTES: usize = 8192;

/// 系统凭据库返回的错误语义；取消不显示额外说明，其他失败统一提示。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretError {
    Cancelled,
    Failed,
}

/// 口令遵守 askpass 单行协议，不把超限值截断后误存为另一个密码。
pub fn valid_secret(secret: &str) -> bool {
    !secret.is_empty() && secret.len() <= MAX_SECRET_BYTES && !secret.contains(['\0', '\n', '\r'])
}

/// 提示必须完整覆盖标准 SSH 字段，不能从任意服务器文案中截取路径。
pub fn parse_private_key_prompt(prompt: &str) -> Option<&str> {
    let path = if let Some(rest) = prompt.strip_prefix("Enter passphrase for key '") {
        rest.strip_suffix("':")?
    } else if let Some(rest) = prompt.strip_prefix("Enter passphrase for ") {
        rest.strip_suffix(':')?
    } else {
        return None;
    };
    if path.is_empty() || path.contains(['\0', '\n', '\r']) {
        return None;
    }
    Some(path)
}

/// askpass 主流程；返回进程退出码。
pub fn main() -> i32 {
    let args: Result<Vec<String>, _> = std::env::args_os()
        .skip(1)
        .map(|value| value.into_string())
        .collect();
    let Ok(args) = args else {
        return 1;
    };
    if args.len() != 1 {
        return 1;
    }
    let raw_prompt = &args[0];
    if raw_prompt.len() > MAX_PROMPT_BYTES || raw_prompt.trim().is_empty() {
        return 1;
    }

    if std::env::var("ASTRA_GIT_ASKPASS_STDIN").as_deref() == Ok("1") {
        return stdin_mode();
    }

    platform::init_ui();
    let prompt = raw_prompt.trim();
    let key = parse_private_key_prompt(prompt).and_then(platform::canonicalize_key);
    let service = std::env::var("ASTRA_GIT_ASKPASS_SERVICE")
        .ok()
        .filter(|value| !value.is_empty());

    // 同一密钥的并发请求共用锁；取得锁后再次读取凭据库，避免重复弹窗。
    let lock = match (&key, &service) {
        (Some(key), Some(service)) => match platform::acquire_lock(service, key) {
            Ok(guard) => Some(guard),
            Err(error) => {
                platform::report_lock_failure(error);
                return 1;
            }
        },
        _ => None,
    };

    let outcome = run_interactive(prompt, key.as_deref(), service.as_deref());
    drop(lock);
    outcome
}

fn stdin_mode() -> i32 {
    // 验证期间只回传父进程管道中的一次口令，错误口令的再次读取会得到 EOF。
    let mut buffer = Vec::new();
    let mut input = std::io::stdin().take((MAX_SECRET_BYTES + 1) as u64);
    if input.read_to_end(&mut buffer).is_err() {
        return 1;
    }
    let Ok(secret) = String::from_utf8(buffer) else {
        return 1;
    };
    if !valid_secret(&secret) {
        return 1;
    }
    platform::emit_text(&secret, true);
    0
}

fn run_interactive(prompt: &str, key: Option<&str>, service: Option<&str>) -> i32 {
    if let (Some(key), Some(service)) = (key, service) {
        match platform::read_secret(service, key) {
            Ok(Some(saved)) => match platform::accepts(&saved, key) {
                Ok(true) => {
                    platform::emit_text(&saved, cfg!(target_os = "macos"));
                    return 0;
                }
                Ok(false) => {
                    // 文件内容或口令变化时只移除这一把密钥的旧口令。
                    if let Err(error) = platform::delete_secret(service, key) {
                        return report_secret_error(error);
                    }
                }
                Err(()) => {
                    platform::show_auth_failure();
                    return 1;
                }
            },
            Ok(None) => {}
            Err(error) => return report_secret_error(error),
        }
    }

    let normalized = prompt.to_ascii_lowercase();
    let username_requested = normalized.contains("username");
    if normalized.contains("yes/no") {
        // 服务器信任仍需独立确认，默认拒绝；不会由“记住口令”绕过。
        if platform::confirm_server_trust(prompt) {
            platform::emit_text("yes", cfg!(target_os = "macos"));
            0
        } else {
            1
        }
    } else {
        let can_remember = key.is_some() && service.is_some();
        let mut remember = false;
        for _ in 0..3 {
            // 密码输入与“记住”状态只在当前原生进程中存在。
            let Some(answer) =
                platform::ask(prompt, username_requested, can_remember, remember, key)
            else {
                return 1;
            };
            remember = answer.remember;
            if !valid_secret(&answer.secret) {
                platform::inform("输入过长或包含换行，请重新输入。");
                continue;
            }
            if answer.remember {
                if let (Some(key), Some(service)) = (key, service) {
                    match platform::accepts(&answer.secret, key) {
                        Ok(true) => {}
                        Ok(false) => {
                            platform::inform("口令未通过这把密钥的校验，未保存。请重新输入。");
                            continue;
                        }
                        Err(()) => {
                            platform::show_auth_failure();
                            return 1;
                        }
                    }
                    if platform::save_secret(service, key, &answer.secret).is_err()
                        && !platform::confirm_save_failure()
                    {
                        return 1;
                    }
                }
            }
            platform::emit_text(&answer.secret, cfg!(target_os = "macos"));
            return 0;
        }
        1
    }
}

fn report_secret_error(error: SecretError) -> i32 {
    match error {
        SecretError::Cancelled => 1,
        SecretError::Failed => {
            platform::show_auth_failure();
            1
        }
    }
}

/// 原生输入框返回的口令与“记住”选择。
pub struct PromptAnswer {
    pub secret: String,
    pub remember: bool,
}
