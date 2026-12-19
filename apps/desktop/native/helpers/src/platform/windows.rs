//! Windows 平台实现：凭据管理器、系统凭据窗口、命名互斥量、私有 ACL 校验与进程监视。

use std::ffi::c_void;
use std::mem::size_of;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, HANDLE, INVALID_HANDLE_VALUE, WAIT_ABANDONED,
    WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, GetSecurityInfo, SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::Credentials::{
    CredDeleteW, CredFree, CredReadW, CredUIPromptForCredentialsW, CredWriteW, CREDENTIALW,
    CREDUI_INFOW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, TokenUser, ACE_HEADER, ACL, DACL_SECURITY_INFORMATION,
    OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, TOKEN_QUERY, TOKEN_USER,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, GetDriveTypeW, GetFileAttributesW, GetFileInformationByHandle, GetFileSizeEx,
    ReadFile, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, INVALID_FILE_ATTRIBUTES, OPEN_EXISTING, READ_CONTROL, SYNCHRONIZE,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    CreateMutexW, GetCurrentProcess, OpenProcess, OpenProcessToken, ReleaseMutex, TerminateProcess,
    WaitForSingleObject, CREATE_NO_WINDOW, INFINITE, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_TERMINATE,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO,
};

use crate::askpass::{PromptAnswer, SecretError, MAX_SECRET_BYTES};
use crate::browser_host::{
    valid_extension_id, validate_common, Endpoint, Rendezvous, MAX_RENDEZVOUS_BYTES,
};

const ERROR_NOT_FOUND: u32 = 1168;
const MAXIMUM_CRED_UI_FIELD: usize = 513;
const ACE_TYPE_ACCESS_ALLOWED: u8 = 0;
const ACE_TYPE_ACCESS_DENIED: u8 = 1;
const INHERIT_ONLY_FLAG: u8 = 8;
const FILE_READ_DATA_RIGHT: u32 = 0x1;
const FILE_ALL_ACCESS_RIGHTS: u32 = 0x001F_01FF;
const GENERIC_READ_ACCESS: u32 = 0x8000_0000;

/// 取得命名互斥量后持有，离开作用域时释放。
pub struct LockGuard {
    handle: HANDLE,
}

impl Drop for LockGuard {
    fn drop(&mut self) {
        unsafe {
            ReleaseMutex(self.handle);
            CloseHandle(self.handle);
        }
    }
}

/// 区分等待超时与其他原生失败；超时保持原有静默退出语义。
pub enum LockError {
    Busy,
    Failed,
}

/// Windows 不需要预初始化图形库。
pub fn init_ui() {}

pub fn emit_text(text: &str, newline: bool) {
    use std::io::Write;
    let mut output = std::io::stdout().lock();
    let _ = output.write_all(text.as_bytes());
    if newline {
        let _ = output.write_all(b"\n");
    }
    let _ = output.flush();
}

pub fn report_lock_failure(error: LockError) {
    if matches!(error, LockError::Failed) {
        show_auth_failure();
    }
}

pub fn show_auth_failure() {
    message_box(
        "无法完成系统认证。请检查系统凭据管理器和 SSH 密钥文件，然后重试。",
        "Astra · SSH 认证",
        0,
    );
}

pub fn inform(message: &str) {
    message_box(message, "Astra · SSH 认证", 0);
}

pub fn confirm_server_trust(prompt: &str) -> bool {
    message_box(
        prompt,
        "Astra · 核对 Git 服务器指纹",
        MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
    ) == IDYES
}

pub fn confirm_save_failure() -> bool {
    message_box(
        "系统凭据管理器未能保存口令。是否仅用于本次操作？下次仍可能询问。",
        "Astra · 口令未能保存",
        MB_YESNO | MB_DEFBUTTON2,
    ) == IDYES
}

fn message_box(text: &str, caption: &str, flags: u32) -> i32 {
    let text_w = wide(text);
    let caption_w = wide(caption);
    unsafe { MessageBoxW(null_mut(), text_w.as_ptr(), caption_w.as_ptr(), flags) }
}

pub fn ask(
    prompt: &str,
    username_requested: bool,
    can_remember: bool,
    remember: bool,
    key: Option<&str>,
) -> Option<PromptAnswer> {
    let prompt_w = wide(prompt);
    let caption_w = wide("Astra · Git 凭据");
    let info = CREDUI_INFOW {
        cbSize: size_of::<CREDUI_INFOW>() as u32,
        hwndParent: null_mut(),
        pszMessageText: prompt_w.as_ptr(),
        pszCaptionText: caption_w.as_ptr(),
        hbmBanner: null_mut(),
    };
    let target_display = match key {
        Some(key) => format!(
            "Astra SSH · {}",
            Path::new(key)
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or(key)
        ),
        None => "Astra Git".to_string(),
    };
    let target_w = wide(&target_display);
    let mut username = vec![0u16; MAXIMUM_CRED_UI_FIELD];
    let mut password = vec![0u16; MAXIMUM_CRED_UI_FIELD];
    if !username_requested {
        write_utf16_buffer(&mut username, "Git");
    }
    // 系统窗口只返回勾选结果；本地密钥验证通过后才显式写入凭据管理器。
    let flags: u32 =
        0x0004_0000 | 0x0000_0080 | 0x0000_0002 | if can_remember { 0x0000_0040 } else { 0 };
    let mut save: i32 = if can_remember && remember { 1 } else { 0 };
    let status = unsafe {
        CredUIPromptForCredentialsW(
            &info,
            target_w.as_ptr(),
            null(),
            0,
            username.as_mut_ptr(),
            username.len() as u32,
            password.as_mut_ptr(),
            password.len() as u32,
            &mut save,
            flags,
        )
    };
    if status != 0 {
        zeroize_utf16(&mut username);
        zeroize_utf16(&mut password);
        return None;
    }
    let secret = if username_requested {
        utf16_zero_terminated_to_string(&username)
    } else {
        utf16_zero_terminated_to_string(&password)
    };
    zeroize_utf16(&mut username);
    zeroize_utf16(&mut password);
    Some(PromptAnswer {
        secret,
        remember: can_remember && save != 0,
    })
}

/// 只识别 SSH 与 ssh-add 的完整路径提示，并规范为真实存在的规范私钥路径。
pub fn canonicalize_key(raw: &str) -> Option<String> {
    let transformed = if raw.len() > 3
        && raw.as_bytes()[0] == b'/'
        && raw.as_bytes()[1].is_ascii_alphabetic()
        && raw.as_bytes()[2] == b'/'
    {
        format!("{}:{}", raw.as_bytes()[1] as char, &raw[2..])
    } else {
        raw.to_string()
    };
    if transformed.contains(['\0', '\r', '\n']) {
        return None;
    }
    let path = Path::new(&transformed);
    if !path.is_absolute() {
        return None;
    }
    let canonical = std::fs::canonicalize(path).ok()?;
    if !std::fs::metadata(&canonical).ok()?.is_file() {
        return None;
    }
    let mut text = canonical.to_string_lossy().into_owned();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        text = format!(r"\\{rest}");
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        text = rest.to_string();
    }
    Some(text)
}

fn credential_target(service: &str, key: &str) -> String {
    let mut digest = Sha256::new();
    digest.update(service.as_bytes());
    digest.update([0]);
    digest.update(key.to_uppercase().as_bytes());
    let hex: String = digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect();
    format!("Astra.Git.SSH:{hex}")
}

pub fn acquire_lock(service: &str, key: &str) -> Result<LockGuard, LockError> {
    let sid = current_user_sid().map_err(|_| LockError::Failed)?;
    let target = credential_target(service, key);
    let hex = target
        .strip_prefix("Astra.Git.SSH:")
        .ok_or(LockError::Failed)?;
    let name = wide(&format!("Local\\AstraGitAskpass-{sid}-{hex}"));
    let handle = unsafe { CreateMutexW(null(), 0, name.as_ptr()) };
    if handle.is_null() {
        return Err(LockError::Failed);
    }
    let wait = unsafe { WaitForSingleObject(handle, 90_000) };
    if wait == WAIT_OBJECT_0 || wait == WAIT_ABANDONED {
        Ok(LockGuard { handle })
    } else {
        unsafe {
            CloseHandle(handle);
        }
        Err(if wait == WAIT_TIMEOUT {
            LockError::Busy
        } else {
            LockError::Failed
        })
    }
}

pub fn read_secret(service: &str, key: &str) -> Result<Option<String>, SecretError> {
    let target = credential_target(service, key);
    let target_w = wide(&target);
    let mut pointer: *mut CREDENTIALW = null_mut();
    let ok = unsafe { CredReadW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0, &mut pointer) };
    if ok == 0 {
        let error = unsafe { GetLastError() };
        return if error == ERROR_NOT_FOUND {
            Ok(None)
        } else {
            Err(SecretError::Failed)
        };
    }
    let credential = unsafe { *pointer };
    let blob_size = credential.CredentialBlobSize as usize;
    let result = if blob_size > MAX_SECRET_BYTES * 2
        || blob_size % 2 != 0
        || credential.CredentialBlob.is_null()
    {
        Err(SecretError::Failed)
    } else if blob_size == 0 {
        Ok(Some(String::new()))
    } else {
        let units = unsafe {
            std::slice::from_raw_parts(credential.CredentialBlob as *const u16, blob_size / 2)
        };
        String::from_utf16(units)
            .map(Some)
            .map_err(|_| SecretError::Failed)
    };
    unsafe {
        CredFree(pointer as *const c_void);
    }
    result
}

pub fn save_secret(service: &str, key: &str, secret: &str) -> Result<(), ()> {
    let target = credential_target(service, key);
    let target_w = wide(&target);
    let comment_w = wide(&format!("Astra SSH · {key}"));
    let username_w = wide("Git");
    let mut utf16: Vec<u16> = secret.encode_utf16().collect();
    let byte_length = utf16.len() * 2;
    let mut blob: Vec<u8> = Vec::with_capacity(byte_length);
    for unit in &utf16 {
        blob.extend_from_slice(&unit.to_le_bytes());
    }
    let mut credential = CREDENTIALW::default();
    credential.Type = CRED_TYPE_GENERIC;
    credential.TargetName = target_w.as_ptr() as *mut u16;
    credential.Comment = comment_w.as_ptr() as *mut u16;
    credential.CredentialBlobSize = byte_length as u32;
    credential.CredentialBlob = blob.as_mut_ptr();
    credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
    credential.UserName = username_w.as_ptr() as *mut u16;
    let ok = unsafe { CredWriteW(&credential, 0) };
    utf16.fill(0);
    blob.fill(0);
    if ok == 0 {
        Err(())
    } else {
        Ok(())
    }
}

pub fn delete_secret(service: &str, key: &str) -> Result<(), SecretError> {
    let target = credential_target(service, key);
    let target_w = wide(&target);
    let ok = unsafe { CredDeleteW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0) };
    if ok != 0 {
        return Ok(());
    }
    let error = unsafe { GetLastError() };
    if error == ERROR_NOT_FOUND {
        Ok(())
    } else {
        Err(SecretError::Failed)
    }
}

/// 使用现有 OpenSSH 工具只读验证私钥，口令仅写入匿名标准输入管道。
pub fn accepts(secret: &str, key: &str) -> Result<bool, ()> {
    let system_keygen = std::env::var_os("SystemRoot")
        .or_else(|| std::env::var_os("WINDIR"))
        .map(|root| {
            PathBuf::from(root)
                .join("System32")
                .join("OpenSSH")
                .join("ssh-keygen.exe")
        })
        .filter(|path| path.is_file());
    let program = system_keygen.unwrap_or_else(|| PathBuf::from("ssh-keygen.exe"));
    let executable = std::env::current_exe().map_err(|_| ())?;
    let mut child = Command::new(program)
        .args(["-y", "-f", key])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env("SSH_ASKPASS", executable)
        .env("SSH_ASKPASS_REQUIRE", "force")
        .env("DISPLAY", "astra")
        .env("ASTRA_GIT_ASKPASS_STDIN", "1")
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|_| ())?;
    if let Some(mut stdin) = child.stdin.take() {
        use std::io::Write;
        if stdin.write_all(secret.as_bytes()).is_err() {
            kill_process_tree(&mut child);
            return Err(());
        }
    }
    wait_child(&mut child, Duration::from_secs(15)).map(|status| status.success())
}

/// 超时校验必须连同校验工具派生的子进程一起结束，避免遗留读取口令的进程。
fn kill_process_tree(child: &mut Child) {
    kill_descendants(child.id());
    let _ = child.kill();
    let _ = child.wait();
}

fn kill_descendants(root_pid: u32) {
    let mut children: Vec<(u32, u32)> = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
            return;
        }
        let mut entry = PROCESSENTRY32W::default();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snapshot, &mut entry) != 0 {
            loop {
                if entry.th32ProcessID != 0 && entry.th32ParentProcessID != 0 {
                    children.push((entry.th32ProcessID, entry.th32ParentProcessID));
                }
                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
    }
    terminate_descendants(root_pid, &children, 0);
}

fn terminate_descendants(parent: u32, children: &[(u32, u32)], depth: usize) {
    if depth > 32 {
        return;
    }
    for &(pid, ppid) in children {
        if ppid == parent {
            terminate_descendants(pid, children, depth + 1);
            unsafe {
                let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
                if !handle.is_null() {
                    TerminateProcess(handle, 1);
                    CloseHandle(handle);
                }
            }
        }
    }
}

fn wait_child(child: &mut Child, timeout: Duration) -> Result<std::process::ExitStatus, ()> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    kill_process_tree(child);
                    return Err(());
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => {
                kill_process_tree(child);
                return Err(());
            }
        }
    }
}

/// Windows 持有所属宿主进程的同步句柄，宿主退出时立即结束原生桥。
pub struct ParentWatch {
    _handle: usize,
}

pub fn prepare_browser_host(
    root: &Path,
    args: &[String],
) -> Result<(Rendezvous, Endpoint, ParentWatch), ()> {
    let mut root_text = root.to_str().ok_or(())?.to_string();
    if let Some(rest) = root_text.strip_prefix(r"\\?\") {
        root_text = rest.to_string();
    }
    let canonical_root = canonical_local_path(&root_text)?;
    assert_private_path(&canonical_root, true)?;

    let config = Path::new(&canonical_root).join("rendezvous.json");
    let bytes = read_private_file(&config, MAX_RENDEZVOUS_BYTES)?;
    let rendezvous: Rendezvous = serde_json::from_slice(&bytes).map_err(|_| ())?;
    let endpoint = validate_common(&rendezvous)?;
    let extension_id = rendezvous.extension_id.as_deref().ok_or(())?;
    if !valid_extension_id(extension_id) {
        return Err(());
    }
    let expected_origin = format!("chrome-extension://{extension_id}/");
    if args.first().map(String::as_str) != Some(expected_origin.as_str()) {
        return Err(());
    }
    let handle = unsafe {
        OpenProcess(
            SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
            0,
            rendezvous.pid as u32,
        )
    };
    if handle.is_null() {
        return Err(());
    }
    let handle_value = handle as usize;
    std::thread::spawn(move || {
        unsafe {
            WaitForSingleObject(handle_value as HANDLE, INFINITE);
        }
        std::process::exit(0);
    });
    Ok((
        rendezvous,
        endpoint,
        ParentWatch {
            _handle: handle_value,
        },
    ))
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

fn from_wide(pointer: *const u16) -> String {
    if pointer.is_null() {
        return String::new();
    }
    let mut length = 0usize;
    while unsafe { *pointer.add(length) } != 0 {
        length += 1;
    }
    let units = unsafe { std::slice::from_raw_parts(pointer, length) };
    String::from_utf16_lossy(units)
}

fn write_utf16_buffer(buffer: &mut [u16], text: &str) {
    let units: Vec<u16> = text.encode_utf16().collect();
    let count = units.len().min(buffer.len().saturating_sub(1));
    buffer[..count].copy_from_slice(&units[..count]);
    buffer[count] = 0;
}

fn utf16_zero_terminated_to_string(buffer: &[u16]) -> String {
    let length = buffer
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..length])
}

fn zeroize_utf16(buffer: &mut [u16]) {
    buffer.fill(0);
}

struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

fn current_user_sid() -> Result<String, ()> {
    let mut token: HANDLE = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(());
    }
    let token_guard = OwnedHandle(token);
    let mut needed: u32 = 0;
    unsafe {
        GetTokenInformation(token_guard.0, TokenUser, null_mut(), 0, &mut needed);
    }
    if needed == 0 {
        return Err(());
    }
    let mut buffer = vec![0u64; (needed as usize).div_ceil(8)];
    if unsafe {
        GetTokenInformation(
            token_guard.0,
            TokenUser,
            buffer.as_mut_ptr() as *mut c_void,
            needed,
            &mut needed,
        )
    } == 0
    {
        return Err(());
    }
    let user = unsafe { &*(buffer.as_ptr() as *const TOKEN_USER) };
    sid_to_string(user.User.Sid)
}

fn sid_to_string(sid: PSID) -> Result<String, ()> {
    if sid.is_null() {
        return Err(());
    }
    let mut string_pointer: *mut u16 = null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut string_pointer) } == 0 {
        return Err(());
    }
    let text = from_wide(string_pointer);
    unsafe {
        LocalFree(string_pointer as *mut c_void);
    }
    Ok(text)
}

fn trusted_sid(current: &str, candidate: &str) -> bool {
    candidate == current || candidate == "S-1-5-18" || candidate == "S-1-5-32-544"
}

fn validate_private_acl(current_sid: &str, owner: PSID, dacl: *mut ACL) -> Result<(), ()> {
    let owner_sid = sid_to_string(owner)?;
    let require_full_control = if owner_sid == current_sid {
        false
    } else if owner_sid == "S-1-5-32-544" {
        true
    } else {
        return Err(());
    };
    let required_rights = if require_full_control {
        FILE_ALL_ACCESS_RIGHTS
    } else {
        FILE_READ_DATA_RIGHT
    };
    if dacl.is_null() {
        return Err(());
    }
    let acl = unsafe { &*dacl };
    let acl_end = (dacl as *const u8).wrapping_add(acl.AclSize as usize);
    let mut ace = (dacl as *const u8).wrapping_add(size_of::<ACL>());
    let mut user_has_access = false;
    for _ in 0..acl.AceCount {
        let header = unsafe { *(ace as *const ACE_HEADER) };
        let size = header.AceSize as usize;
        if size < size_of::<ACE_HEADER>() || ace.wrapping_add(size) > acl_end {
            return Err(());
        }
        if header.AceFlags & INHERIT_ONLY_FLAG == 0 {
            match header.AceType {
                ACE_TYPE_ACCESS_ALLOWED => {
                    let mask = unsafe { *(ace.add(4) as *const u32) };
                    let sid = unsafe { ace.add(8) } as PSID;
                    let sid_text = sid_to_string(sid)?;
                    if !trusted_sid(current_sid, &sid_text) && mask != 0 {
                        return Err(());
                    }
                    if sid_text == current_sid && (mask & required_rights) == required_rights {
                        user_has_access = true;
                    }
                }
                ACE_TYPE_ACCESS_DENIED => {
                    let mask = unsafe { *(ace.add(4) as *const u32) };
                    if require_full_control && mask != 0 {
                        return Err(());
                    }
                }
                _ => return Err(()),
            }
        }
        ace = ace.wrapping_add(size);
    }
    if user_has_access {
        Ok(())
    } else {
        Err(())
    }
}

/// 以真实文件句柄复核对象类型，避免检查后被替换为链接或目录。
fn assert_ordinary_handle(handle: HANDLE, directory: bool) -> Result<(), ()> {
    let mut information = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(handle, &mut information) } == 0 {
        return Err(());
    }
    let attributes = information.dwFileAttributes;
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(());
    }
    if (attributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory {
        return Err(());
    }
    Ok(())
}

fn assert_private_handle(handle: HANDLE) -> Result<(), ()> {
    let current_sid = current_user_sid()?;
    let mut owner: PSID = null_mut();
    let mut dacl: *mut ACL = null_mut();
    let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
    let error = unsafe {
        GetSecurityInfo(
            handle,
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut descriptor,
        )
    };
    let result = if error != 0 {
        Err(())
    } else {
        validate_private_acl(&current_sid, owner, dacl)
    };
    if !descriptor.is_null() {
        unsafe {
            LocalFree(descriptor);
        }
    }
    result
}

/// 检查本机绝对路径、本机卷以及所有既有路径段均不是重解析点。
fn canonical_local_path(raw: &str) -> Result<String, ()> {
    if raw.is_empty() || raw.contains('\0') {
        return Err(());
    }
    if raw.starts_with(r"\\") || raw.starts_with("//") {
        return Err(());
    }
    let bytes = raw.as_bytes();
    if bytes.len() < 3
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || !(bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return Err(());
    }
    if raw[2..].contains(':') {
        return Err(());
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in raw[3..].split(['\\', '/']) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    let root = format!("{}:\\", (bytes[0] as char));
    let canonical = if parts.is_empty() {
        root.clone()
    } else {
        format!("{}{}", root, parts.join("\\"))
    };
    let root_w = wide(&root);
    let drive_type = unsafe { GetDriveTypeW(root_w.as_ptr()) };
    if drive_type != 2 && drive_type != 3 && drive_type != 6 {
        return Err(());
    }
    let mut current = canonical.clone();
    loop {
        let current_w = wide(&current);
        let attributes = unsafe { GetFileAttributesW(current_w.as_ptr()) };
        if attributes != INVALID_FILE_ATTRIBUTES && attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(());
        }
        if current.len() <= root.len() {
            break;
        }
        let Some(position) = current.rfind('\\') else {
            break;
        };
        if position < 2 {
            break;
        }
        if position == 2 {
            current.truncate(3);
        } else {
            current.truncate(position);
        }
    }
    Ok(canonical)
}

fn assert_private_path(path: &str, directory: bool) -> Result<(), ()> {
    let canonical = canonical_local_path(path)?;
    let canonical_w = wide(&canonical);
    let attributes = unsafe { GetFileAttributesW(canonical_w.as_ptr()) };
    if attributes == INVALID_FILE_ATTRIBUTES {
        return Err(());
    }
    if directory {
        if attributes & FILE_ATTRIBUTE_DIRECTORY == 0 {
            return Err(());
        }
    } else if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
        return Err(());
    }
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(());
    }
    let flags = FILE_FLAG_OPEN_REPARSE_POINT
        | if directory {
            FILE_FLAG_BACKUP_SEMANTICS
        } else {
            0
        };
    let handle = unsafe {
        CreateFileW(
            canonical_w.as_ptr(),
            READ_CONTROL,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            null(),
            OPEN_EXISTING,
            flags,
            null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        return Err(());
    }
    let guard = OwnedHandle(handle);
    assert_ordinary_handle(guard.0, directory)?;
    assert_private_handle(guard.0)
}

/// 持有拒绝写入/删除的句柄读取，防止检查后替换目标。
fn read_private_file(path: &Path, maximum: u64) -> Result<Vec<u8>, ()> {
    let raw = path.to_str().ok_or(())?;
    let canonical = canonical_local_path(raw)?;
    let canonical_w = wide(&canonical);
    let attributes = unsafe { GetFileAttributesW(canonical_w.as_ptr()) };
    if attributes == INVALID_FILE_ATTRIBUTES
        || attributes & FILE_ATTRIBUTE_DIRECTORY != 0
        || attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
    {
        return Err(());
    }
    let handle = unsafe {
        CreateFileW(
            canonical_w.as_ptr(),
            GENERIC_READ_ACCESS,
            FILE_SHARE_READ,
            null(),
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT,
            null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        return Err(());
    }
    let guard = OwnedHandle(handle);
    assert_ordinary_handle(guard.0, false)?;
    let mut size: i64 = 0;
    if unsafe { GetFileSizeEx(guard.0, &mut size) } == 0 || size <= 0 || size as u64 > maximum {
        return Err(());
    }
    assert_private_handle(guard.0)?;
    let mut bytes = vec![0u8; size as usize];
    let mut total = 0usize;
    while total < bytes.len() {
        let mut read = 0u32;
        let remaining = (bytes.len() - total) as u32;
        if unsafe {
            ReadFile(
                guard.0,
                bytes[total..].as_mut_ptr(),
                remaining,
                &mut read,
                null_mut(),
            )
        } == 0
            || read == 0
        {
            return Err(());
        }
        total += read as usize;
    }
    let mut extra = [0u8; 1];
    let mut read = 0u32;
    if unsafe { ReadFile(guard.0, extra.as_mut_ptr(), 1, &mut read, null_mut()) } != 0 && read > 0 {
        return Err(());
    }
    Ok(bytes)
}
