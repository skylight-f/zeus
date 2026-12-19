//! macOS 平台实现：系统钥匙串、AppKit 原生窗口、flock 串行锁与私有会合校验。

use std::ffi::{c_void, CString};
use std::fs;
use std::io::{Read, Write};
use std::os::fd::RawFd;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use core_foundation::data::CFData;
use objc2::rc::Retained;
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSAccessibility, NSAlert, NSAlertFirstButtonReturn, NSAlertSecondButtonReturn, NSApplication,
    NSApplicationActivationPolicy, NSControlStateValueOff, NSControlStateValueOn,
    NSSecureTextField, NSTextField, NSView,
};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use security_framework::item::{
    ItemAddOptions, ItemAddValue, ItemClass, ItemSearchOptions, ItemUpdateOptions, ItemUpdateValue,
    SearchResult,
};
use sha2::{Digest, Sha256};

use crate::askpass::{PromptAnswer, SecretError};
use crate::browser_host::{
    valid_extension_id, validate_common, Endpoint, Rendezvous, MAX_RENDEZVOUS_BYTES,
};

const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
const ERR_SEC_USER_CANCELED: i32 = -128;
const MODAL_TIMEOUT: Duration = Duration::from_secs(90);
const LOCK_ATTEMPTS: usize = 450;
const LOCK_INTERVAL: Duration = Duration::from_millis(200);

/// macOS 不额外持有宿主进程句柄，启动时已确认进程存在。
pub struct ParentWatch {
    _private: (),
}

/// 取得串行锁后持有，离开作用域时释放。
pub struct LockGuard {
    descriptor: RawFd,
}

impl Drop for LockGuard {
    fn drop(&mut self) {
        unsafe {
            libc::flock(self.descriptor, libc::LOCK_UN);
            libc::close(self.descriptor);
        }
    }
}

/// 锁失败统一由认证错误提示处理。
pub struct LockError;

/// 初始化无 Dock 图标的原生弹窗进程；不能用于纯标准输入校验模式。
pub fn init_ui() {
    if let Some(mtm) = MainThreadMarker::new() {
        let app = NSApplication::sharedApplication(mtm);
        app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    }
}

/// 输出口令或确认文本；macOS 保持原有换行协议。
pub fn emit_text(text: &str, newline: bool) {
    let mut output = std::io::stdout().lock();
    let _ = output.write_all(text.as_bytes());
    if newline {
        let _ = output.write_all(b"\n");
    }
    let _ = output.flush();
}

pub fn report_lock_failure(_error: LockError) {
    show_auth_failure();
}

pub fn show_auth_failure() {
    inform("无法完成系统认证。请检查钥匙串是否已解锁，以及 SSH 密钥文件是否可读，然后重试。");
}

pub fn inform(message: &str) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str("Astra · SSH 认证"));
    alert.setInformativeText(&NSString::from_str(message));
    alert.addButtonWithTitle(&NSString::from_str("确定"));
    let _ = show_alert(&alert);
}

pub fn confirm_server_trust(prompt: &str) -> bool {
    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str("Astra · 核对 Git 服务器指纹"));
    alert.setInformativeText(&NSString::from_str(prompt));
    alert.addButtonWithTitle(&NSString::from_str("取消"));
    alert.addButtonWithTitle(&NSString::from_str("信任此服务器"));
    show_alert(&alert) == NSAlertSecondButtonReturn
}

pub fn confirm_save_failure() -> bool {
    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str("Astra · 口令未能保存"));
    alert.setInformativeText(&NSString::from_str(
        "系统钥匙串未能保存口令。可以仅用于本次操作，下次仍可能询问。",
    ));
    alert.addButtonWithTitle(&NSString::from_str("取消"));
    alert.addButtonWithTitle(&NSString::from_str("仅本次继续"));
    show_alert(&alert) == NSAlertSecondButtonReturn
}

pub fn ask(
    prompt: &str,
    username_requested: bool,
    can_remember: bool,
    remember: bool,
    _key: Option<&str>,
) -> Option<PromptAnswer> {
    let mtm = MainThreadMarker::new()?;
    let alert = NSAlert::new(mtm);
    let title = if username_requested {
        "Astra · Git 用户名"
    } else {
        "Astra · Git 密码或密钥口令"
    };
    let accessibility_label = if username_requested {
        "Git 用户名"
    } else {
        "Git 密码或密钥口令"
    };
    alert.setMessageText(&NSString::from_str(title));
    alert.setInformativeText(&NSString::from_str(prompt));
    alert.addButtonWithTitle(&NSString::from_str("继续"));
    alert.addButtonWithTitle(&NSString::from_str("取消"));

    let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(380.0, 24.0));
    let input = if username_requested {
        let field = NSTextField::new(mtm);
        field.setFrame(frame);
        InputField::Plain(field)
    } else {
        let field = NSSecureTextField::new(mtm);
        field.setFrame(frame);
        InputField::Secure(field)
    };
    let label = NSString::from_str(accessibility_label);
    input.view().setAccessibilityLabel(Some(&label));
    alert.setAccessoryView(Some(input.view()));
    alert.window().setInitialFirstResponder(Some(input.view()));
    alert.setShowsSuppressionButton(can_remember);
    if let Some(button) = alert.suppressionButton() {
        button.setTitle(&NSString::from_str("记住此密钥口令（保存在系统钥匙串）"));
        button.setState(if remember {
            NSControlStateValueOn
        } else {
            NSControlStateValueOff
        });
    }
    if show_alert(&alert) != NSAlertFirstButtonReturn {
        return None;
    }
    let secret = input.string_value();
    let remember = can_remember
        && alert
            .suppressionButton()
            .map(|button| button.state() == NSControlStateValueOn)
            .unwrap_or(false);
    Some(PromptAnswer { secret, remember })
}

/// 原生认证窗口最多等待九十秒；取消、关闭和超时都不会返回口令。
fn show_alert(alert: &NSAlert) -> isize {
    let timer = schedule_modal_abort();
    let mtm = MainThreadMarker::new();
    if let Some(mtm) = mtm {
        let app = NSApplication::sharedApplication(mtm);
        app.activate();
    }
    let response = alert.runModal();
    drop(timer);
    response
}

struct ModalTimer {
    cancelled: Arc<AtomicBool>,
}

impl Drop for ModalTimer {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }
}

fn schedule_modal_abort() -> ModalTimer {
    let cancelled = Arc::new(AtomicBool::new(false));
    let thread_flag = Arc::clone(&cancelled);
    std::thread::spawn(move || {
        let deadline = Instant::now() + MODAL_TIMEOUT;
        while Instant::now() < deadline {
            if thread_flag.load(Ordering::SeqCst) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        if thread_flag.load(Ordering::SeqCst) {
            return;
        }
        let context = Box::into_raw(Box::new(thread_flag)) as *mut c_void;
        unsafe {
            let queue = std::ptr::addr_of!(_dispatch_main_q) as *mut c_void;
            dispatch_async_f(queue, context, abort_modal_on_main);
        }
    });
    ModalTimer { cancelled }
}

extern "C" fn abort_modal_on_main(context: *mut c_void) {
    let flag = unsafe { Box::from_raw(context as *mut Arc<AtomicBool>) };
    if flag.load(Ordering::SeqCst) {
        return;
    }
    if let Some(mtm) = MainThreadMarker::new() {
        let app = NSApplication::sharedApplication(mtm);
        app.abortModal();
    }
}

extern "C" {
    // libdispatch 将主队列导出为全局对象；它由头文件内联函数取地址使用。
    static _dispatch_main_q: c_void;
    fn dispatch_async_f(queue: *mut c_void, context: *mut c_void, work: extern "C" fn(*mut c_void));
}

enum InputField {
    Plain(Retained<NSTextField>),
    Secure(Retained<NSSecureTextField>),
}

impl InputField {
    fn view(&self) -> &NSView {
        match self {
            InputField::Plain(field) => field,
            InputField::Secure(field) => field,
        }
    }

    fn string_value(&self) -> String {
        match self {
            InputField::Plain(field) => field.stringValue().to_string(),
            InputField::Secure(field) => field.stringValue().to_string(),
        }
    }
}

/// 只识别完整标准提示，解析为真实存在的规范私钥路径。
pub fn canonicalize_key(raw: &str) -> Option<String> {
    if !raw.starts_with('/') {
        return None;
    }
    let canonical = fs::canonicalize(raw).ok()?;
    if !fs::metadata(&canonical).ok()?.is_file() {
        return None;
    }
    canonical.to_str().map(str::to_owned)
}

pub fn read_secret(service: &str, key: &str) -> Result<Option<String>, SecretError> {
    let mut options = ItemSearchOptions::new();
    options
        .class(ItemClass::generic_password())
        .service(service)
        .account(key)
        .load_data(true);
    match options.search() {
        Ok(mut items) => {
            let Some(SearchResult::Data(data)) = items.drain(..).next() else {
                return Err(SecretError::Failed);
            };
            String::from_utf8(data)
                .map(Some)
                .map_err(|_| SecretError::Failed)
        }
        Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(None),
        Err(error) if error.code() == ERR_SEC_USER_CANCELED => Err(SecretError::Cancelled),
        Err(_) => Err(SecretError::Failed),
    }
}

pub fn save_secret(service: &str, key: &str, secret: &str) -> Result<(), ()> {
    let mut search = ItemSearchOptions::new();
    search
        .class(ItemClass::generic_password())
        .service(service)
        .account(key);
    let mut update = ItemUpdateOptions::new();
    update.set_value(ItemUpdateValue::Data(CFData::from_buffer(
        secret.as_bytes(),
    )));
    match security_framework::item::update_item(&search, &update) {
        Ok(()) => Ok(()),
        Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => {
            let name = Path::new(key)
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or(key);
            let mut add = ItemAddOptions::new(ItemAddValue::Data {
                class: ItemClass::generic_password(),
                data: CFData::from_buffer(secret.as_bytes()),
            });
            add.set_service(service);
            add.set_account_name(key);
            add.set_label(format!("Astra SSH · {name}"));
            add.add().map_err(|_| ())
        }
        Err(_) => Err(()),
    }
}

pub fn delete_secret(service: &str, key: &str) -> Result<(), SecretError> {
    let mut search = ItemSearchOptions::new();
    search
        .class(ItemClass::generic_password())
        .service(service)
        .account(key);
    match search.delete() {
        Ok(()) => Ok(()),
        Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(()),
        Err(error) if error.code() == ERR_SEC_USER_CANCELED => Err(SecretError::Cancelled),
        Err(_) => Err(SecretError::Failed),
    }
}

/// 同一用户、同一密钥串行询问；锁文件不含任何秘密。
pub fn acquire_lock(service: &str, key: &str) -> Result<LockGuard, LockError> {
    let uid = unsafe { libc::getuid() };
    let directory = std::env::temp_dir().join(format!("astra-git-askpass-{uid}"));
    match fs::symlink_metadata(&directory) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let mut builder = fs::DirBuilder::new();
            builder.mode(0o700);
            builder
                .recursive(true)
                .create(&directory)
                .map_err(|_| LockError)?;
        }
        Err(_) => return Err(LockError),
    }
    let attributes = fs::symlink_metadata(&directory).map_err(|_| LockError)?;
    if !attributes.file_type().is_dir()
        || attributes.uid() != uid
        || attributes.mode() & 0o777 != 0o700
    {
        return Err(LockError);
    }

    let mut digest = Sha256::new();
    digest.update(service.as_bytes());
    digest.update([0]);
    digest.update(key.as_bytes());
    let name: String = digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let path = directory.join(name);
    let path_c = CString::new(path.as_os_str().as_bytes()).map_err(|_| LockError)?;
    let descriptor = unsafe {
        libc::open(
            path_c.as_ptr(),
            libc::O_CREAT | libc::O_RDWR | libc::O_NOFOLLOW,
            0o600,
        )
    };
    if descriptor < 0 {
        return Err(LockError);
    }
    for _ in 0..LOCK_ATTEMPTS {
        if unsafe { libc::flock(descriptor, libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            return Ok(LockGuard { descriptor });
        }
        if std::io::Error::last_os_error().raw_os_error() != Some(libc::EWOULDBLOCK) {
            break;
        }
        std::thread::sleep(LOCK_INTERVAL);
    }
    unsafe {
        libc::close(descriptor);
    }
    Err(LockError)
}

/// 只读解密私钥确认口令；不连接服务器、不改文件、不把口令放进命令行。
pub fn accepts(secret: &str, key: &str) -> Result<bool, ()> {
    let executable = std::env::current_exe().map_err(|_| ())?;
    let mut child = Command::new("/usr/bin/ssh-keygen")
        .args(["-y", "-f", key])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env("SSH_ASKPASS", executable)
        .env("SSH_ASKPASS_REQUIRE", "force")
        .env("DISPLAY", "astra")
        .env("ASTRA_GIT_ASKPASS_STDIN", "1")
        .spawn()
        .map_err(|_| ())?;
    if let Some(mut stdin) = child.stdin.take() {
        if stdin.write_all(secret.as_bytes()).is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(());
        }
    }
    wait_child(&mut child, Duration::from_secs(15)).map(|status| status.success())
}

fn wait_child(
    child: &mut std::process::Child,
    timeout: Duration,
) -> Result<std::process::ExitStatus, ()> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(());
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(());
            }
        }
    }
}

/// 读取并校验私有会合文件，确认宿主进程仍存活。
pub fn prepare_browser_host(
    root: &Path,
    _args: &[String],
) -> Result<(Rendezvous, Endpoint, ParentWatch), ()> {
    let config_path = root.join("rendezvous.json");
    let metadata = fs::symlink_metadata(&config_path).map_err(|_| ())?;
    if !metadata.file_type().is_file() || metadata.file_type().is_symlink() {
        return Err(());
    }
    if metadata.uid() != unsafe { libc::getuid() } || metadata.mode() & 0o777 != 0o600 {
        return Err(());
    }
    if metadata.len() == 0 || metadata.len() > MAX_RENDEZVOUS_BYTES {
        return Err(());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    fs::File::open(&config_path)
        .map_err(|_| ())?
        .read_to_end(&mut bytes)
        .map_err(|_| ())?;
    let rendezvous: Rendezvous = serde_json::from_slice(&bytes).map_err(|_| ())?;
    let endpoint = validate_common(&rendezvous)?;
    if let Some(extension_id) = &rendezvous.extension_id {
        if !valid_extension_id(extension_id) {
            return Err(());
        }
    }
    let alive = unsafe { libc::kill(rendezvous.pid as i32, 0) == 0 };
    if !alive {
        return Err(());
    }
    Ok((rendezvous, endpoint, ParentWatch { _private: () }))
}
