use crate::error::AppError;
use crate::keys::{KeyStore, KeychainStore, search_account};
use crate::text::encode_component;
use serde::Serialize;
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::time::{Duration, Instant};
use tauri::State;

pub const FETCH_MAX_REDIRECTS: usize = 5;
pub const FETCH_TIMEOUT_MS: u64 = 15_000;
pub const FETCH_MAX_BYTES: usize = 2_000_000;
pub const OWN_SEARCH_MAX_RESULTS: usize = 5;

const BRAVE_SEARCH_URL: &str = "https://api.search.brave.com/res/v1/web/search";
const TAVILY_SEARCH_URL: &str = "https://api.tavily.com/search";
const EXA_SEARCH_URL: &str = "https://api.exa.ai/search";

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebFetchResponse {
    pub url: String,
    pub status: u16,
    pub content_type: String,
    pub body: String,
    pub cut: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OwnSearchRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OwnSearchResponse {
    pub status: u16,
    pub body: String,
    pub request: OwnSearchRequest,
}

pub(crate) struct OwnSearchPlan {
    pub method: String,
    pub url: String,
    /// The real headers sent (including the key). Never returned to TypeScript.
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    /// The receipt request with the key redacted.
    pub request: OwnSearchRequest,
}

#[derive(Clone, Copy)]
pub struct FetchLimits {
    pub max_bytes: usize,
    pub timeout_ms: u64,
    pub max_redirects: usize,
}

impl Default for FetchLimits {
    fn default() -> Self {
        Self {
            max_bytes: FETCH_MAX_BYTES,
            timeout_ms: FETCH_TIMEOUT_MS,
            max_redirects: FETCH_MAX_REDIRECTS,
        }
    }
}

/// Loopback, private, link-local, unique-local, multicast, unspecified and CGNAT ranges.
pub fn is_refused_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_multicast()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || octets[0] == 0
                || (octets[0] == 100 && (64..=127).contains(&octets[1]))
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
                return true;
            }
            let segments = v6.segments();
            if (segments[0] & 0xfe00) == 0xfc00 || (segments[0] & 0xffc0) == 0xfe80 {
                return true;
            }
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_refused_ip(IpAddr::V4(v4));
            }
            if let Some(v4) = v6.to_ipv4() {
                return is_refused_ip(IpAddr::V4(v4));
            }
            false
        }
    }
}

fn bad_link() -> AppError {
    AppError::Web("That link isn't a web page Grapple can read.".to_string())
}

pub fn parse_fetch_url(url: &str) -> Result<tauri::Url, AppError> {
    let parsed = tauri::Url::parse(url).map_err(|_| bad_link())?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none_or(|host| host.is_empty())
    {
        return Err(bad_link());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::Web(
            "Grapple won't open a link with a user name or password.".to_string(),
        ));
    }
    Ok(parsed)
}

fn charset_of(content_type: &str) -> Option<String> {
    let mut parts = content_type.split(';');
    parts.next();
    for part in parts {
        let trimmed = part.trim();
        if let Some(value) = trimmed
            .strip_prefix("charset=")
            .or_else(|| trimmed.strip_prefix("CHARSET="))
        {
            return Some(
                value
                    .trim()
                    .trim_matches('"')
                    .trim_matches('\'')
                    .to_ascii_lowercase(),
            );
        }
    }
    None
}

fn cp1252_char(byte: u8) -> char {
    match byte {
        0x80 => '€',
        0x82 => '‚',
        0x83 => 'ƒ',
        0x84 => '„',
        0x85 => '…',
        0x86 => '†',
        0x87 => '‡',
        0x88 => 'ˆ',
        0x89 => '‰',
        0x8a => 'Š',
        0x8b => '‹',
        0x8c => 'Œ',
        0x8e => 'Ž',
        0x91 => '‘',
        0x92 => '’',
        0x93 => '“',
        0x94 => '”',
        0x95 => '•',
        0x96 => '–',
        0x97 => '—',
        0x98 => '˜',
        0x99 => '™',
        0x9a => 'š',
        0x9b => '›',
        0x9c => 'œ',
        0x9e => 'ž',
        0x9f => 'Ÿ',
        other => char::from(other),
    }
}

fn decode_body(bytes: &[u8], charset: Option<&str>) -> String {
    match charset.unwrap_or("utf-8") {
        "utf-8" | "utf8" => String::from_utf8_lossy(bytes).into_owned(),
        "iso-8859-1" | "latin1" | "latin-1" => bytes.iter().map(|&byte| char::from(byte)).collect(),
        "windows-1252" | "cp1252" => bytes.iter().map(|&byte| cp1252_char(byte)).collect(),
        "utf-16le" => {
            let units: Vec<u16> = bytes
                .chunks(2)
                .filter(|pair| pair.len() == 2)
                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                .collect();
            String::from_utf16_lossy(&units)
        }
        "utf-16be" => {
            let units: Vec<u16> = bytes
                .chunks(2)
                .filter(|pair| pair.len() == 2)
                .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                .collect();
            String::from_utf16_lossy(&units)
        }
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

fn resolve_host(host: &str, port: u16) -> Result<Vec<SocketAddr>, AppError> {
    (host, port)
        .to_socket_addrs()
        .map(|addresses| addresses.collect())
        .map_err(|_| AppError::Web("That page didn't load.".to_string()))
}

pub(crate) async fn fetch_url_with<F>(
    url: &str,
    resolver: F,
    allow_loopback: bool,
) -> Result<WebFetchResponse, AppError>
where
    F: Fn(&str, u16) -> Result<Vec<SocketAddr>, AppError>,
{
    fetch_url_with_limits(url, resolver, allow_loopback, FetchLimits::default()).await
}

pub(crate) async fn fetch_url_with_limits<F>(
    url: &str,
    resolver: F,
    allow_loopback: bool,
    limits: FetchLimits,
) -> Result<WebFetchResponse, AppError>
where
    F: Fn(&str, u16) -> Result<Vec<SocketAddr>, AppError>,
{
    let mut current = parse_fetch_url(url)?;
    let mut redirects = 0usize;
    let deadline = Instant::now() + Duration::from_millis(limits.timeout_ms);
    loop {
        let host = current
            .host_str()
            .ok_or_else(|| AppError::Web("That page didn't load.".to_string()))?
            .to_string();
        let port = current
            .port_or_known_default()
            .ok_or_else(|| AppError::Web("That page didn't load.".to_string()))?;
        let addresses = resolver(&host, port)?;
        let address = addresses
            .first()
            .copied()
            .ok_or_else(|| AppError::Web("That page didn't load.".to_string()))?;
        for candidate in &addresses {
            if allow_loopback && candidate.ip().is_loopback() {
                continue;
            }
            if is_refused_ip(candidate.ip()) {
                return Err(AppError::Web(
                    "That address is on a private network, so Grapple won't open it.".to_string(),
                ));
            }
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(AppError::Web(
                "That page took too long to load.".to_string(),
            ));
        }
        let timeout_ms = remaining.as_millis().max(1).min(u128::from(u64::MAX)) as u64;
        let hop = crate::send::web_get_hop(
            current.as_str(),
            &host,
            address,
            timeout_ms,
            limits.max_bytes,
        )
        .await?;
        if matches!(hop.status, 301 | 302 | 303 | 307 | 308) {
            let location = hop
                .location
                .ok_or_else(|| AppError::Web(format!("That page didn't load ({}).", hop.status)))?;
            redirects += 1;
            if redirects > limits.max_redirects {
                return Err(AppError::Web(
                    "That page redirected too many times.".to_string(),
                ));
            }
            current = current
                .join(&location)
                .map_err(|_| AppError::Web("That page didn't load.".to_string()))?;
            parse_fetch_url(current.as_str())?;
            continue;
        }
        if !(200..300).contains(&hop.status) {
            return Err(AppError::Web(format!(
                "That page didn't load ({}).",
                hop.status
            )));
        }
        let content_type = hop.content_type.unwrap_or_default();
        let mime = content_type
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !matches!(
            mime.as_str(),
            "text/html" | "application/xhtml+xml" | "text/plain"
        ) {
            let shown = if mime.is_empty() {
                "unknown type".to_string()
            } else {
                mime
            };
            return Err(AppError::Web(format!(
                "That link isn't a web page Grapple can read (it's a {shown})."
            )));
        }
        let charset = charset_of(&content_type);
        let body = decode_body(&hop.bytes, charset.as_deref());
        return Ok(WebFetchResponse {
            url: current.as_str().to_string(),
            status: hop.status,
            content_type: mime,
            body,
            cut: hop.cut,
        });
    }
}

#[tauri::command]
pub async fn web_fetch(url: String) -> Result<WebFetchResponse, AppError> {
    fetch_url_with(&url, resolve_host, false).await
}

fn json_string(value: &str) -> Result<String, AppError> {
    serde_json::to_string(value)
        .map_err(|_| AppError::Web("Grapple couldn't build that search request.".to_string()))
}

fn search_label(engine: &str) -> &'static str {
    match engine {
        "brave" => "Brave Search",
        "tavily" => "Tavily",
        "exa" => "Exa",
        _ => "Search",
    }
}

fn own_search_network_message(engine: &str) -> String {
    format!("{} didn't answer.", search_label(engine))
}

pub(crate) fn own_search_plan(
    engine: &str,
    query: &str,
    key: &str,
) -> Result<OwnSearchPlan, AppError> {
    search_account(engine)?;
    let (method, url, headers, body) = match engine {
        "brave" => {
            let url = format!(
                "{BRAVE_SEARCH_URL}?q={}&count={OWN_SEARCH_MAX_RESULTS}",
                encode_component(query)
            );
            let headers = vec![("X-Subscription-Token".to_string(), key.to_string())];
            ("GET".to_string(), url, headers, None)
        }
        "tavily" => {
            let body = format!(
                "{{\"query\":{},\"max_results\":{OWN_SEARCH_MAX_RESULTS}}}",
                json_string(query)?
            );
            let headers = vec![
                ("Authorization".to_string(), format!("Bearer {key}")),
                ("content-type".to_string(), "application/json".to_string()),
            ];
            (
                "POST".to_string(),
                TAVILY_SEARCH_URL.to_string(),
                headers,
                Some(body),
            )
        }
        "exa" => {
            let body = format!(
                "{{\"query\":{},\"numResults\":{OWN_SEARCH_MAX_RESULTS}}}",
                json_string(query)?
            );
            let headers = vec![
                (crate::send::EXA_KEY_HEADER.to_string(), key.to_string()),
                ("content-type".to_string(), "application/json".to_string()),
            ];
            (
                "POST".to_string(),
                EXA_SEARCH_URL.to_string(),
                headers,
                Some(body),
            )
        }
        _ => {
            return Err(AppError::Internal("Unknown search engine.".to_string()));
        }
    };
    let receipt_headers = headers
        .iter()
        .map(|(name, _value)| {
            let redacted = if name.eq_ignore_ascii_case("authorization") {
                format!("Bearer {}", crate::send::redact(key))
            } else {
                crate::send::redact(key)
            };
            (name.clone(), redacted)
        })
        .collect();
    let request = OwnSearchRequest {
        method: method.clone(),
        url: url.clone(),
        headers: receipt_headers,
        body: body.clone().unwrap_or_default(),
    };
    Ok(OwnSearchPlan {
        method,
        url,
        headers,
        body,
        request,
    })
}

#[tauri::command]
pub async fn web_search_own(
    engine: String,
    query: String,
    store: State<'_, KeychainStore>,
) -> Result<OwnSearchResponse, AppError> {
    let account = search_account(&engine)?;
    let key = match store.get(account) {
        Ok(Some(key)) => key,
        Ok(None) => {
            return Err(AppError::Web("Add a search key in Settings.".to_string()));
        }
        Err(error) => return Err(error),
    };
    let plan = own_search_plan(&engine, &query, &key)?;
    let (status, body) = crate::send::web_request(
        &plan.method,
        &plan.url,
        &plan.headers,
        plan.body.as_deref(),
        FETCH_TIMEOUT_MS,
    )
    .await
    .map_err(|_| AppError::Web(own_search_network_message(&engine)))?;
    Ok(OwnSearchResponse {
        status,
        body,
        request: plan.request,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::AppError;
    use crate::keys::{KeyStore, MemoryMarker, MemoryStore};
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, Ipv6Addr, TcpListener};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::thread;
    use std::time::Duration;

    fn addr(text: &str) -> SocketAddr {
        text.parse::<SocketAddr>().expect("socket addr")
    }

    fn read_request(stream: &mut std::net::TcpStream) -> String {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let mut raw = Vec::new();
        let mut buffer = [0u8; 1024];
        loop {
            match stream.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    raw.extend_from_slice(&buffer[..count]);
                    if raw.windows(4).any(|window| window == b"\r\n\r\n") {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        String::from_utf8_lossy(&raw).into_owned()
    }

    fn server(response: Vec<u8>, count: usize) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        thread::spawn(move || {
            for _ in 0..count {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = read_request(&mut stream);
                        let _ = stream.write_all(&response);
                        let _ = stream.flush();
                    }
                    Err(_) => break,
                }
            }
        });
        port
    }

    fn http(status: &str, headers: &[(&str, &str)], body: &[u8]) -> Vec<u8> {
        let mut out = format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\n", body.len());
        for (name, value) in headers {
            out.push_str(&format!("{name}: {value}\r\n"));
        }
        out.push_str("\r\n");
        let mut bytes = out.into_bytes();
        bytes.extend_from_slice(body);
        bytes
    }

    #[test]
    fn refuses_every_private_address_class() {
        for text in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.1.1",
            "224.0.0.1",
            "0.0.0.0",
            "100.64.0.1",
            "100.127.255.254",
            "255.255.255.255",
            "::1",
            "::",
            "fe80::1",
            "fc00::1",
            "fd12:3456::1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "::ffff:192.168.0.1",
            "::ffff:100.64.1.1",
        ] {
            let ip: IpAddr = text.parse().expect("ip");
            assert!(is_refused_ip(ip), "{text} must be refused");
        }
        for text in [
            "8.8.8.8",
            "1.1.1.1",
            "93.184.216.34",
            "2606:4700:4700::1111",
        ] {
            let ip: IpAddr = text.parse().expect("ip");
            assert!(!is_refused_ip(ip), "{text} should be allowed");
        }
        assert!(is_refused_ip(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))));
        assert!(is_refused_ip(IpAddr::V6(Ipv6Addr::LOCALHOST)));
    }

    #[test]
    fn refuses_userinfo_urls() {
        for url in [
            "https://user:pass@example.com/",
            "https://user@example.com/",
            "http://user:pass@example.com/a",
        ] {
            assert!(parse_fetch_url(url).is_err(), "{url}");
        }
        assert!(parse_fetch_url("https://example.com/a").is_ok());
        assert!(parse_fetch_url("ftp://example.com/a").is_err());
        assert!(parse_fetch_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn fetch_refuses_loopback_before_connecting_and_names_the_reason() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        listener.set_nonblocking(true).expect("nonblocking");
        let connected = Arc::new(AtomicUsize::new(0));
        let flag = Arc::clone(&connected);
        thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_millis(300);
            while Instant::now() < deadline {
                if listener.accept().is_ok() {
                    flag.fetch_add(1, Ordering::SeqCst);
                }
                thread::sleep(Duration::from_millis(10));
            }
        });
        let message = tauri::async_runtime::block_on(fetch_url_with(
            &format!("http://localhost:{port}/"),
            move |_, _| Ok(vec![addr(&format!("127.0.0.1:{port}"))]),
            false,
        ))
        .expect_err("loopback must be refused");
        assert_eq!(message.kind(), "web");
        assert!(message.message().contains("private network"));
        thread::sleep(Duration::from_millis(100));
        assert_eq!(connected.load(Ordering::SeqCst), 0, "it must not connect");
    }

    #[test]
    fn follows_a_redirect_but_refuses_one_into_a_private_address() {
        let target_port = server(
            http("200 OK", &[("content-type", "text/plain")], b"secret"),
            0,
        );
        let port = server(
            http(
                "302 Found",
                &[
                    ("content-type", "text/plain"),
                    ("location", &format!("http://internal.test:{target_port}/x")),
                ],
                b"",
            ),
            1,
        );
        let err = tauri::async_runtime::block_on(fetch_url_with(
            &format!("http://start.test:{port}/a"),
            move |host, _| match host {
                "start.test" => Ok(vec![addr(&format!("127.0.0.1:{port}"))]),
                "internal.test" => Ok(vec![addr("192.168.1.1:80")]),
                _ => Err(AppError::Web("That page didn't load.".to_string())),
            },
            true,
        ))
        .expect_err("private redirect must be refused");
        assert_eq!(err.kind(), "web");
        assert!(err.message().contains("private network"));

        let ok_port = server(
            http("200 OK", &[("content-type", "text/plain")], b"final page"),
            1,
        );
        let redir_port = server(
            http(
                "301 Moved Permanently",
                &[
                    ("content-type", "text/plain"),
                    ("location", &format!("http://public.test:{ok_port}/final")),
                ],
                b"",
            ),
            1,
        );
        let result = tauri::async_runtime::block_on(fetch_url_with(
            &format!("http://start2.test:{redir_port}/"),
            move |host, _| match host {
                "start2.test" => Ok(vec![addr(&format!("127.0.0.1:{redir_port}"))]),
                "public.test" => Ok(vec![addr(&format!("127.0.0.1:{ok_port}"))]),
                _ => Err(AppError::Web("That page didn't load.".to_string())),
            },
            true,
        ))
        .expect("redirect succeeds");
        assert_eq!(result.status, 200);
        assert_eq!(result.body, "final page");
        assert_eq!(result.url, format!("http://public.test:{ok_port}/final"));
    }

    #[test]
    fn redirect_cap_is_five() {
        let requests = Arc::new(AtomicUsize::new(0));
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let counter = Arc::clone(&requests);
        thread::spawn(move || {
            for _ in 0..12 {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = read_request(&mut stream);
                        counter.fetch_add(1, Ordering::SeqCst);
                        let response =
                            "HTTP/1.1 302 Found\r\nlocation: /next\r\ncontent-length: 0\r\n\r\n";
                        let _ = stream.write_all(response.as_bytes());
                        let _ = stream.flush();
                    }
                    Err(_) => break,
                }
            }
        });
        let err = tauri::async_runtime::block_on(fetch_url_with(
            &format!("http://hop.test:{port}/start"),
            move |_, _| Ok(vec![addr(&format!("127.0.0.1:{port}"))]),
            true,
        ))
        .expect_err("six redirects exceed the cap");
        assert_eq!(err.kind(), "web");
        assert!(err.message().contains("redirect"));
        assert_eq!(requests.load(Ordering::SeqCst), FETCH_MAX_REDIRECTS + 1);
    }

    #[test]
    fn byte_cap_marks_the_result_cut() {
        let body = vec![b'a'; 300];
        let port = server(http("200 OK", &[("content-type", "text/plain")], &body), 1);
        let result = tauri::async_runtime::block_on(fetch_url_with_limits(
            &format!("http://big.test:{port}/"),
            move |_, _| Ok(vec![addr(&format!("127.0.0.1:{port}"))]),
            true,
            FetchLimits {
                max_bytes: 100,
                ..FetchLimits::default()
            },
        ))
        .expect("fetch");
        assert_eq!(result.body.len(), 100);
        assert!(result.cut);
        assert_eq!(result.content_type, "text/plain");
    }

    #[test]
    fn a_bad_content_type_is_refused_in_words() {
        let port = server(
            http(
                "200 OK",
                &[("content-type", "application/pdf")],
                b"%PDF-1.7",
            ),
            1,
        );
        let err = tauri::async_runtime::block_on(fetch_url_with(
            &format!("http://pdf.test:{port}/file.pdf"),
            move |_, _| Ok(vec![addr(&format!("127.0.0.1:{port}"))]),
            true,
        ))
        .expect_err("pdf must be refused");
        assert_eq!(err.kind(), "web");
        assert_eq!(
            err.message(),
            "That link isn't a web page Grapple can read (it's a application/pdf)."
        );
    }

    #[test]
    fn decodes_charsets_and_falls_back_to_lossy_utf8() {
        let latin = b"caf\xe9";
        assert_eq!(decode_body(latin, Some("iso-8859-1")), "café");
        assert_eq!(decode_body(latin, Some("windows-1252")), "café");
        assert_eq!(decode_body(b"caf\xc3\xa9", Some("utf-8")), "café");
        assert_eq!(decode_body(b"caf\xff", None), "caf\u{fffd}");
        assert_eq!(
            charset_of("text/html; charset=\"ISO-8859-1\""),
            Some("iso-8859-1".to_string())
        );
    }

    #[test]
    fn search_key_header_is_added_and_redacted_in_the_returned_request() {
        let key = "sk-search-TEST-0000";
        for (engine, header) in [
            ("brave", "X-Subscription-Token"),
            ("tavily", "authorization"),
            ("exa", crate::send::EXA_KEY_HEADER),
        ] {
            let plan = own_search_plan(engine, "grapple search", key).expect("plan");
            let sent = plan
                .headers
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(header))
                .map(|(_, value)| value.clone())
                .expect("key header");
            assert!(sent.contains(key), "{engine} sends the key in {header}");
            let receipt = plan.request;
            let receipt_value = receipt
                .headers
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(header))
                .map(|(_, value)| value.clone())
                .expect("receipt header");
            assert!(
                receipt_value.contains("[redacted …0000]"),
                "{engine} redacts {header}: {receipt_value}"
            );
            assert!(
                !receipt_value.contains(key),
                "{engine} receipt leaked the key"
            );
            let json = serde_json::to_string(&receipt).expect("json");
            assert!(!json.contains(key), "{engine} receipt JSON leaked the key");
        }
        let brave = own_search_plan("brave", "grapple search", key).expect("plan");
        assert_eq!(brave.method, "GET");
        assert!(
            brave
                .url
                .starts_with("https://api.search.brave.com/res/v1/web/search?")
        );
        assert!(brave.url.contains("q=grapple%20search"));
        assert!(brave.url.contains("count=5"));
        assert_eq!(brave.body, None);
        let tavily = own_search_plan("tavily", "grapple", key).expect("plan");
        assert_eq!(tavily.method, "POST");
        assert_eq!(tavily.url, "https://api.tavily.com/search");
        assert_eq!(
            tavily.body.as_deref(),
            Some("{\"query\":\"grapple\",\"max_results\":5}")
        );
        let exa = own_search_plan("exa", "grapple", key).expect("plan");
        assert_eq!(exa.method, "POST");
        assert_eq!(exa.url, "https://api.exa.ai/search");
        assert_eq!(
            exa.body.as_deref(),
            Some("{\"query\":\"grapple\",\"numResults\":5}")
        );
    }

    #[test]
    fn search_errors_never_include_the_key() {
        let key = "sk-search-TEST-0000";
        for engine in ["brave", "tavily", "exa"] {
            let message = own_search_network_message(engine);
            assert!(!message.contains(key));
            assert!(!message.contains(key));
            assert!(!message.is_empty());
            let plan = own_search_plan(engine, "q", key).expect("plan");
            let json = serde_json::to_string(&plan.request).expect("json");
            assert!(!json.contains(key));
            let err = crate::keys::save_key_in(
                &MemoryStore::default(),
                &MemoryMarker::default(),
                search_account(engine).expect("account"),
                &format!("{key} "),
            )
            .expect_err("whitespace key");
            assert!(!err.to_string().contains(key));
            assert!(!format!("{err:?}").contains(key));
        }
    }

    #[test]
    fn keys_use_search_scoped_keychain_accounts() {
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();
        crate::keys::save_key_in(&store, &marker, "search-brave", "sk-test-0000").expect("save");
        assert!(crate::keys::key_status_in(&store, &marker, "search-brave").expect("status"));
        assert_eq!(
            store.get("search-brave").expect("get"),
            Some("sk-test-0000".to_string())
        );
        crate::keys::delete_key_in(&store, &marker, "search-brave").expect("delete");
        assert!(!crate::keys::key_status_in(&store, &marker, "search-brave").expect("status"));
        for engine in ["brave", "tavily", "exa"] {
            assert_eq!(
                search_account(engine).expect("account"),
                format!("search-{engine}")
            );
        }
        assert!(search_account("google").is_err());
    }
}
