//! Just enough HTTP/1.1 to POST to Helm's control servers on this computer:
//! over Helm's local socket (Unix socket, or named pipe on Windows) when there is one, else 127.0.0.1.

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

pub struct Response {
    pub status: u16,
    pub body: Vec<u8>,
}

#[derive(Debug, PartialEq)]
pub enum Failure {
    Unreachable,
    Timeout,
}

/// Host-and-port and path of an http:// URL. Helm's control servers never use anything else.
fn split_url(url: &str) -> Option<(&str, String)> {
    let rest = url.strip_prefix("http://")?;
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], rest[i..].to_string()),
        None => (rest, "/".to_string()),
    };
    if authority.is_empty() {
        return None;
    }
    Some((authority, path))
}

fn left(deadline: Instant) -> Result<Duration, Failure> {
    let d = deadline.saturating_duration_since(Instant::now());
    if d.is_zero() {
        Err(Failure::Timeout)
    } else {
        Ok(d)
    }
}

fn decode_chunked(mut data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(data.len());
    loop {
        let end = data.windows(2).position(|w| w == b"\r\n")?;
        let size_text = std::str::from_utf8(&data[..end]).ok()?;
        let size = usize::from_str_radix(size_text.split(';').next()?.trim(), 16).ok()?;
        data = &data[end + 2..];
        if size == 0 {
            return Some(out);
        }
        out.extend_from_slice(data.get(..size)?);
        data = data.get(size + 2..)?;
    }
}

fn parse(raw: &[u8]) -> Option<Response> {
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&raw[..split]).ok()?;
    let mut lines = head.split("\r\n");
    let status = lines.next()?.split(' ').nth(1)?.parse().ok()?;
    let body = &raw[split + 4..];
    let chunked = lines.any(|l| {
        let l = l.to_ascii_lowercase();
        l.starts_with("transfer-encoding:") && l.contains("chunked")
    });
    let body = if chunked { decode_chunked(body)? } else { body.to_vec() };
    Some(Response { status, body })
}

fn request_head(authority: &str, path: &str, token: &str, len: usize) -> String {
    let auth = if token.is_empty() { String::new() } else { format!("Authorization: Bearer {token}\r\n") };
    format!("POST {path} HTTP/1.1\r\nHost: {authority}\r\n{auth}Content-Type: application/json\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n")
}

/// macOS refuses to set a timeout (EINVAL) once Helm has closed its end, but the reply is still there to read.
#[cfg(unix)]
fn peer_closed(e: std::io::Error) -> std::io::Result<()> {
    if e.kind() == ErrorKind::InvalidInput { Ok(()) } else { Err(e) }
}

/// One request over a local socket. None = it could not be opened, so nothing was sent.
#[cfg(unix)]
fn over_socket(socket: &str, request: Vec<u8>, deadline: Instant) -> Option<Result<Vec<u8>, Failure>> {
    let mut stream = std::os::unix::net::UnixStream::connect(socket).ok()?;
    let timed_out = |e: &std::io::Error| matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock);
    Some((|| {
        stream.set_write_timeout(Some(left(deadline)?)).map_err(|_| Failure::Unreachable)?;
        stream.write_all(&request).map_err(|e| if timed_out(&e) { Failure::Timeout } else { Failure::Unreachable })?;
        let mut raw = Vec::new();
        let mut buf = [0u8; 64 * 1024];
        loop {
            stream.set_read_timeout(Some(left(deadline)?)).or_else(peer_closed).map_err(|_| Failure::Unreachable)?;
            match stream.read(&mut buf) {
                Ok(0) => return Ok(raw),
                Ok(n) => raw.extend_from_slice(&buf[..n]),
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(e) if timed_out(&e) => return Err(Failure::Timeout),
                Err(_) => return Err(Failure::Unreachable),
            }
        }
    })())
}

/// A named pipe has no read timeout, so the talking happens on its own thread and this one watches the clock.
#[cfg(windows)]
fn over_socket(socket: &str, request: Vec<u8>, deadline: Instant) -> Option<Result<Vec<u8>, Failure>> {
    const ERROR_PIPE_BUSY: i32 = 231;
    let mut tries = 0;
    let mut pipe = loop {
        match std::fs::OpenOptions::new().read(true).write(true).open(socket) {
            Ok(p) => break p,
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && tries < 50 => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(2));
            }
            Err(_) => return None,
        }
    };
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let answer = (|| {
            pipe.write_all(&request)?;
            let mut raw = Vec::new();
            pipe.read_to_end(&mut raw)?;
            Ok::<_, std::io::Error>(raw)
        })();
        let _ = send.send(answer);
    });
    Some(match left(deadline).and_then(|d| receive.recv_timeout(d).map_err(|_| Failure::Timeout)) {
        Ok(Ok(raw)) => Ok(raw),
        Ok(Err(_)) => Err(Failure::Unreachable),
        Err(f) => Err(f),
    })
}

/// post(), over Helm's local socket first. Only a socket that cannot be opened falls back to the port.
pub fn post_via(socket: Option<&str>, url: &str, path_suffix: &str, token: &str, body: &[u8], timeout: Duration) -> Result<Response, Failure> {
    if let Some(socket) = socket.filter(|s| !s.is_empty()) {
        let (authority, base) = split_url(url).ok_or(Failure::Unreachable)?;
        let path = format!("{}{}", base.trim_end_matches('/'), path_suffix);
        let path = if path.is_empty() { "/".to_string() } else { path };
        let mut request = request_head(authority, &path, token, body.len()).into_bytes();
        request.extend_from_slice(body);
        if let Some(answer) = over_socket(socket, request, Instant::now() + timeout) {
            return parse(&answer?).ok_or(Failure::Unreachable);
        }
    }
    post(url, path_suffix, token, body, timeout)
}

/// POST JSON and read the whole answer.
pub fn post(url: &str, path_suffix: &str, token: &str, body: &[u8], timeout: Duration) -> Result<Response, Failure> {
    let deadline = Instant::now() + timeout;
    let (authority, base) = split_url(url).ok_or(Failure::Unreachable)?;
    let path = format!("{}{}", base.trim_end_matches('/'), path_suffix);
    let path = if path.is_empty() { "/".to_string() } else { path };
    // Helm's control servers are on this computer; a token or a question never goes anywhere else.
    let addrs: Vec<_> = authority.to_socket_addrs().map_err(|_| Failure::Unreachable)?.filter(|a| a.ip().is_loopback()).collect();
    let mut stream = None;
    for addr in &addrs {
        match TcpStream::connect_timeout(addr, left(deadline)?) {
            Ok(s) => {
                stream = Some(s);
                break;
            }
            Err(e) if e.kind() == ErrorKind::TimedOut => return Err(Failure::Timeout),
            Err(_) => {}
        }
    }
    let mut stream = stream.ok_or(Failure::Unreachable)?;
    let _ = stream.set_nodelay(true);
    let head = request_head(authority, &path, token, body.len());
    stream.set_write_timeout(Some(left(deadline)?)).map_err(|_| Failure::Unreachable)?;
    stream.write_all(head.as_bytes()).and_then(|_| stream.write_all(body)).map_err(|e| if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) { Failure::Timeout } else { Failure::Unreachable })?;
    let mut raw = Vec::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        stream.set_read_timeout(Some(left(deadline)?)).map_err(|_| Failure::Unreachable)?;
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => raw.extend_from_slice(&buf[..n]),
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(e) if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) => return Err(Failure::Timeout),
            Err(_) => return Err(Failure::Unreachable),
        }
    }
    parse(&raw).ok_or(Failure::Unreachable)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_urls() {
        assert_eq!(split_url("http://127.0.0.1:80/a"), Some(("127.0.0.1:80", "/a".to_string())));
        assert_eq!(split_url("http://127.0.0.1:80"), Some(("127.0.0.1:80", "/".to_string())));
        assert_eq!(split_url("https://example.com"), None);
        assert_eq!(split_url("http:///x"), None);
    }

    #[test]
    fn never_leaves_this_computer() {
        // A public address is refused without being contacted (it would time out, not fail at once).
        let start = Instant::now();
        assert_eq!(post("http://1.1.1.1:80/x", "", "tok", b"{}", Duration::from_secs(30)).err(), Some(Failure::Unreachable));
        assert!(start.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn reads_plain_and_chunked_bodies() {
        let plain = parse(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi").unwrap();
        assert_eq!((plain.status, plain.body.as_slice()), (200, &b"hi"[..]));
        let chunked = parse(b"HTTP/1.1 404 Not Found\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nhe\r\n3;x=1\r\nllo\r\n0\r\n\r\n").unwrap();
        assert_eq!((chunked.status, chunked.body.as_slice()), (404, &b"hello"[..]));
        assert!(parse(b"garbage").is_none());
    }
}
