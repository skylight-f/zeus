//! 浏览器 Native Messaging 宿主共享协议：会合校验、长度帧与本地 HTTP 转发。

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use serde::Deserialize;

/// 浏览器传入帧沿用现有上限。
pub const MAX_INPUT_BYTES: usize = 16 * 1024 * 1024;
/// 返回帧遵守 Chrome Native Messaging 的一兆限制。
pub const MAX_OUTPUT_BYTES: usize = 1024 * 1024;
/// 私有会合文件有界读取。
pub const MAX_RENDEZVOUS_BYTES: u64 = 64 * 1024;
/// 会合请求的本地超时。
const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(25);
/// 响应头有界读取。
const MAX_HEADER_BYTES: usize = 64 * 1024;

/// 私有会合文件内容。
#[derive(Debug, Deserialize)]
pub struct Rendezvous {
    pub endpoint: String,
    pub token: String,
    pub surface: String,
    pub pid: i64,
    #[serde(rename = "extensionId", default)]
    pub extension_id: Option<String>,
}

/// 已校验的本机 HTTP 端点。
#[derive(Debug, Clone, Copy)]
pub struct Endpoint {
    pub port: u16,
}

/// 严格解析唯一的本机端点 `http://127.0.0.1:<port>/native`。
pub fn parse_endpoint(raw: &str) -> Option<Endpoint> {
    if raw
        .bytes()
        .any(|byte| byte.is_ascii_whitespace() || byte.is_ascii_control())
    {
        return None;
    }
    if raw.contains('?') || raw.contains('#') || raw.contains('@') || raw.contains('\\') {
        return None;
    }
    let rest = raw.strip_prefix("http://")?;
    let authority = rest.strip_suffix("/native")?;
    if authority.contains('/') {
        return None;
    }
    let port_text = authority.strip_prefix("127.0.0.1:")?;
    if port_text.is_empty() || !port_text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let port: u32 = port_text.parse().ok()?;
    if !(1..=65535).contains(&port) {
        return None;
    }
    Some(Endpoint { port: port as u16 })
}

/// 校验两端一致的会合字段。
pub fn validate_common(rendezvous: &Rendezvous) -> Result<Endpoint, ()> {
    if rendezvous.surface != "chrome" && rendezvous.surface != "edge" {
        return Err(());
    }
    let token_bytes = rendezvous.token.as_bytes();
    if !(43..=128).contains(&token_bytes.len())
        || !token_bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-' || *byte == b'_')
    {
        return Err(());
    }
    if rendezvous.pid <= 1 || rendezvous.pid > i32::MAX as i64 {
        return Err(());
    }
    parse_endpoint(&rendezvous.endpoint).ok_or(())
}

/// Chrome 扩展 ID 仅允许固定字母表与长度。
pub fn valid_extension_id(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|byte| (b'a'..=b'p').contains(&byte))
}

/// 宿主入口；失败时写出统一错误帧并退出。
pub fn main() {
    if run().is_err() {
        let error = br#"{"type":"host_error","code":"ASTRA_BROWSER_NATIVE_HOST_FAILED","message":"Astra rejected the Native Messaging rendezvous."}"#;
        let _ = write_frame(error);
        let _ = std::io::stderr().write_all(b"Astra Browser Native Host failed.\n");
        std::process::exit(1);
    }
}

fn run() -> Result<(), ()> {
    let executable = std::env::current_exe().map_err(|_| ())?;
    let root = executable.parent().ok_or(())?;
    let args: Result<Vec<String>, _> = std::env::args_os()
        .skip(1)
        .map(|value| value.into_string())
        .collect();
    let args = args.map_err(|_| ())?;
    let (rendezvous, endpoint, _watch) = crate::platform::prepare_browser_host(root, &args)?;
    let mut input = std::io::stdin().lock();
    let mut output = std::io::stdout().lock();
    while let Some(message) = read_frame(&mut input)? {
        let reply = exchange(endpoint, &rendezvous, &message)?;
        if reply.len() > MAX_OUTPUT_BYTES {
            return Err(());
        }
        let length = (reply.len() as u32).to_le_bytes();
        output.write_all(&length).map_err(|_| ())?;
        output.write_all(&reply).map_err(|_| ())?;
        output.flush().map_err(|_| ())?;
    }
    Ok(())
}

fn write_frame(message: &[u8]) -> Result<(), ()> {
    if message.len() > MAX_OUTPUT_BYTES {
        return Err(());
    }
    let mut output = std::io::stdout().lock();
    output
        .write_all(&(message.len() as u32).to_le_bytes())
        .map_err(|_| ())?;
    output.write_all(message).map_err(|_| ())?;
    output.flush().map_err(|_| ())
}

fn read_frame<R: Read>(input: &mut R) -> Result<Option<Vec<u8>>, ()> {
    let mut header = [0u8; 4];
    if !read_first_byte(input, &mut header[0])? {
        return Ok(None);
    }
    read_exact(input, &mut header[1..])?;
    let length = u32::from_le_bytes(header) as usize;
    if length == 0 || length > MAX_INPUT_BYTES {
        return Err(());
    }
    let mut message = vec![0u8; length];
    read_exact(input, &mut message)?;
    Ok(Some(message))
}

fn read_first_byte<R: Read>(input: &mut R, byte: &mut u8) -> Result<bool, ()> {
    loop {
        match input.read(std::slice::from_mut(byte)) {
            Ok(0) => return Ok(false),
            Ok(_) => return Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(()),
        }
    }
}

fn read_exact<R: Read>(input: &mut R, mut buffer: &mut [u8]) -> Result<(), ()> {
    while !buffer.is_empty() {
        match input.read(buffer) {
            Ok(0) => return Err(()),
            Ok(count) => buffer = &mut buffer[count..],
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(()),
        }
    }
    Ok(())
}

fn exchange(endpoint: Endpoint, rendezvous: &Rendezvous, message: &[u8]) -> Result<Vec<u8>, ()> {
    let address = SocketAddr::from(([127, 0, 0, 1], endpoint.port));
    let mut stream = TcpStream::connect_timeout(&address, EXCHANGE_TIMEOUT).map_err(|_| ())?;
    stream
        .set_read_timeout(Some(EXCHANGE_TIMEOUT))
        .map_err(|_| ())?;
    stream
        .set_write_timeout(Some(EXCHANGE_TIMEOUT))
        .map_err(|_| ())?;
    let header = format!(
        "POST /native HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nAuthorization: Bearer {}\r\nX-Astra-Browser-Surface: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        endpoint.port,
        rendezvous.token,
        rendezvous.surface,
        message.len()
    );
    stream.write_all(header.as_bytes()).map_err(|_| ())?;
    stream.write_all(message).map_err(|_| ())?;
    stream.flush().map_err(|_| ())?;

    let mut reader = BufReader::new(stream);
    let status_line = read_limited_line(&mut reader, MAX_HEADER_BYTES)?;
    let mut parts = status_line.split_whitespace();
    let protocol = parts.next().ok_or(())?;
    let code = parts.next().ok_or(())?;
    if !protocol.starts_with("HTTP/1.") || code != "200" {
        return Err(());
    }
    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    let mut header_bytes = status_line.len();
    loop {
        let line = read_limited_line(&mut reader, MAX_HEADER_BYTES - header_bytes)?;
        header_bytes += line.len();
        if line.is_empty() {
            break;
        }
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let name = name.trim().to_ascii_lowercase();
        let value = value.trim();
        if name == "content-length" {
            let length: usize = value.parse().map_err(|_| ())?;
            if length > MAX_OUTPUT_BYTES {
                return Err(());
            }
            content_length = Some(length);
        } else if name == "transfer-encoding" && value.to_ascii_lowercase().contains("chunked") {
            chunked = true;
        }
    }

    let body = if chunked {
        read_chunked_body(&mut reader)?
    } else if let Some(length) = content_length {
        let mut body = vec![0u8; length];
        read_exact(&mut reader, &mut body)?;
        body
    } else {
        let mut body = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            let count = match reader.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => count,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => return Err(()),
            };
            if body.len() + count > MAX_OUTPUT_BYTES {
                return Err(());
            }
            body.extend_from_slice(&chunk[..count]);
        }
        body
    };

    if body.is_empty() {
        Ok(br#"{"type":"noop"}"#.to_vec())
    } else {
        Ok(body)
    }
}

fn read_limited_line<R: BufRead>(reader: &mut R, maximum: usize) -> Result<String, ()> {
    let mut line = Vec::new();
    loop {
        let mut byte = [0u8; 1];
        match reader.read(&mut byte) {
            Ok(0) => return Err(()),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(()),
        }
        if byte[0] == b'\n' {
            break;
        }
        if line.len() >= maximum || (line.len() == maximum && byte[0] != b'\r') {
            return Err(());
        }
        line.push(byte[0]);
    }
    if line.last() == Some(&b'\r') {
        line.pop();
    }
    String::from_utf8(line).map_err(|_| ())
}

fn read_chunked_body<R: BufRead>(reader: &mut R) -> Result<Vec<u8>, ()> {
    let mut body = Vec::new();
    loop {
        let line = read_limited_line(reader, 4096)?;
        let size_text = line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16).map_err(|_| ())?;
        if size == 0 {
            loop {
                if read_limited_line(reader, 4096)?.is_empty() {
                    break;
                }
            }
            return Ok(body);
        }
        if body.len() + size > MAX_OUTPUT_BYTES {
            return Err(());
        }
        let start = body.len();
        body.resize(start + size, 0);
        read_exact(reader, &mut body[start..])?;
        let mut terminator = [0u8; 2];
        read_exact(reader, &mut terminator)?;
        if terminator != *b"\r\n" {
            return Err(());
        }
    }
}
