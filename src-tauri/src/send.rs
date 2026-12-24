use crate::error::AppError;
use crate::keys::{KeyMarker, KeyStore, KeychainStore};
use crate::library::FileKeyMarker;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::State;
use tauri::ipc::Channel;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequest {
    pub send_id: String,
    pub provider: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub connect_timeout_ms: u64,
    pub idle_timeout_ms: u64,
}

#[derive(Serialize, Clone)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SendEvent {
    Request {
        url: String,
        headers: Vec<(String, String)>,
        body: String,
    },
    Head {
        status: u16,
        request_id: Option<String>,
    },
    Chunk {
        bytes: Vec<u8>,
    },
    End,
    Error {
        error: AppError,
    },
}

#[derive(Clone, Copy)]
pub struct Allowed {
    pub scheme: &'static str,
    pub host: &'static str,
    pub port: Option<u16>,
    pub path: Option<&'static str>,
}

/// The one list of addresses a key may ever go to, each with its one path.
pub const ALLOWED: &[Allowed] = &[
    Allowed {
        scheme: "https",
        host: "api.anthropic.com",
        port: None,
        path: Some("/v1/messages"),
    },
    Allowed {
        scheme: "https",
        host: "api.openai.com",
        port: None,
        path: Some("/v1/responses"),
    },
    Allowed {
        scheme: "https",
        host: "api.deepseek.com",
        port: None,
        path: Some("/chat/completions"),
    },
    Allowed {
        scheme: "https",
        host: "openrouter.ai",
        port: None,
        path: Some("/api/v1/chat/completions"),
    },
    Allowed {
        scheme: "http",
        host: "127.0.0.1",
        port: Some(11434),
        path: Some("/api/chat"),
    },
    Allowed {
        scheme: "https",
        host: "ollama.com",
        port: None,
        path: Some("/api/chat"),
    },
];

pub struct Pending {
    handle: tauri::async_runtime::JoinHandle<()>,
    channel: Channel<SendEvent>,
    terminal: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct CancelState {
    pending: Mutex<HashMap<String, Pending>>,
}

fn lock_error() -> AppError {
    AppError::Internal("The send registry is unavailable.".to_string())
}

fn is_allowed(url: &reqwest::Url, allowed: &[Allowed]) -> bool {
    allowed.iter().any(|entry| {
        entry.scheme == url.scheme()
            && url.host_str() == Some(entry.host)
            && entry
                .port
                .is_none_or(|port| url.port_or_known_default() == Some(port))
            && entry.path.is_none_or(|path| url.path() == path)
    })
}

fn bad_link() -> AppError {
    AppError::Internal("Grapple can only open web links (http and https).".to_string())
}

/// The one check for links opened in the default browser: http/https with a host, up to max_chars.
pub fn parse_web_link(url: &str, max_chars: usize) -> Result<reqwest::Url, AppError> {
    if url.chars().count() > max_chars {
        return Err(bad_link());
    }
    let parsed = reqwest::Url::parse(url).map_err(|_| bad_link())?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none_or(|host| host.is_empty())
    {
        return Err(bad_link());
    }
    Ok(parsed)
}

/// Exa's own header name; kept here with the other key-header names.
pub(crate) const EXA_KEY_HEADER: &str = "x-api-key";

pub fn redact(key: &str) -> String {
    let characters: Vec<char> = key.chars().collect();
    if characters.len() < 8 {
        return "[redacted]".to_string();
    }
    let last_four: String = characters[characters.len() - 4..].iter().collect();
    format!("[redacted …{last_four}]")
}

fn request_error(error: reqwest::Error) -> AppError {
    if error.is_timeout() {
        AppError::Timeout
    } else {
        AppError::Network(error.to_string())
    }
}

/// A refused connection on this Mac means Ollama is not running. It is the only local host.
fn request_error_for(url: &reqwest::Url, error: reqwest::Error) -> AppError {
    if error.is_connect() && url.host_str() == Some("127.0.0.1") {
        AppError::OllamaNotRunning
    } else {
        request_error(error)
    }
}

fn is_forbidden_header(name: &str) -> bool {
    name.eq_ignore_ascii_case("x-api-key") || name.eq_ignore_ascii_case("authorization")
}

/// How a provider's key travels: none for a local call, a Bearer for the routers, a key header.
#[derive(Clone, Copy)]
enum Auth {
    None,
    Bearer,
    ApiKey,
}

fn auth_for(provider: &str) -> Auth {
    match provider {
        "ollama" => Auth::None,
        "openai" | "deepseek" | "openrouter" | "ollama-cloud" => Auth::Bearer,
        _ => Auth::ApiKey,
    }
}

const OPENAI_ERROR_MAX_BYTES: usize = 64 * 1024;

fn is_key_run_char(character: char) -> bool {
    character.is_ascii_alphanumeric() || matches!(character, '_' | '-' | '*' | '.')
}

/// Replace every run of key characters that starts with sk- with [key hidden].
fn hide_openai_keys(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        if run.starts_with("sk-") {
            out.push_str("[key hidden]");
        } else {
            out.push_str(run);
        }
        run.clear();
    };
    for character in text.chars() {
        if is_key_run_char(character) {
            run.push(character);
        } else {
            flush(&mut run, &mut out);
            out.push(character);
        }
    }
    flush(&mut run, &mut out);
    out
}

/// Sends one request and emits what happened on the channel. Every call emits exactly
/// one `End` or one `Error`.
pub async fn run_send(
    request: SendRequest,
    store: &dyn KeyStore,
    marker: &dyn KeyMarker,
    allowed: &[Allowed],
    emit: impl Fn(SendEvent),
) {
    let url = match reqwest::Url::parse(&request.url) {
        Ok(url) => url,
        Err(_) => {
            emit(SendEvent::Error {
                error: AppError::HostNotAllowed("that address".to_string()),
            });
            return;
        }
    };

    if !is_allowed(&url, allowed) {
        emit(SendEvent::Error {
            error: AppError::HostNotAllowed(url.host_str().unwrap_or("that address").to_string()),
        });
        return;
    }

    // A local Ollama call never needs or reads a key, even one saved for the cloud.
    let auth = auth_for(&request.provider);
    let key = if matches!(auth, Auth::None) {
        None
    } else {
        match store.get(&request.provider) {
            Ok(Some(key)) => {
                // A saved key heals an install whose marker predates stage 10.
                let _ = marker.set(&request.provider, true);
                Some(key)
            }
            Ok(None) => {
                // The marker said a key was saved and it is gone; heal the marker.
                let _ = marker.set(&request.provider, false);
                emit(SendEvent::Error {
                    error: AppError::NoKey,
                });
                return;
            }
            Err(error) => {
                emit(SendEvent::Error { error });
                return;
            }
        }
    };

    if request
        .headers
        .iter()
        .any(|(name, _)| is_forbidden_header(name))
    {
        emit(SendEvent::Error {
            error: AppError::Internal("A caller-supplied key header is not allowed.".to_string()),
        });
        return;
    }

    let mut sent_headers = request.headers.clone();
    match auth {
        Auth::None => {}
        Auth::Bearer => sent_headers.push((
            "authorization".to_string(),
            format!("Bearer {}", key.as_deref().unwrap_or("")),
        )),
        Auth::ApiKey => {
            sent_headers.push(("x-api-key".to_string(), key.clone().unwrap_or_default()))
        }
    }
    let receipt_headers: Vec<(String, String)> = sent_headers
        .iter()
        .map(|(name, value)| {
            let value = if name.eq_ignore_ascii_case("x-api-key") {
                redact(value)
            } else if name.eq_ignore_ascii_case("authorization") {
                format!("Bearer {}", redact(key.as_deref().unwrap_or("")))
            } else {
                value.clone()
            };
            (name.clone(), value)
        })
        .collect();

    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(request.connect_timeout_ms))
        .read_timeout(Duration::from_millis(request.idle_timeout_ms))
        .redirect(reqwest::redirect::Policy::none())
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            emit(SendEvent::Error {
                error: AppError::Network(error.to_string()),
            });
            return;
        }
    };

    let body_bytes = request.body.clone().into_bytes();
    let mut builder = client.post(url.clone()).body(body_bytes.clone());
    for (name, value) in &sent_headers {
        builder = builder.header(name.as_str(), value.as_str());
    }

    emit(SendEvent::Request {
        url: url.as_str().to_string(),
        headers: receipt_headers,
        body: String::from_utf8_lossy(&body_bytes).into_owned(),
    });

    let mut response = match builder.send().await {
        Ok(response) => response,
        Err(error) => {
            emit(SendEvent::Error {
                error: request_error_for(&url, error),
            });
            return;
        }
    };

    let request_id = response
        .headers()
        .get("request-id")
        .or_else(|| response.headers().get("x-generation-id"))
        .or_else(|| response.headers().get("x-request-id"))
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let status = response.status().as_u16();

    emit(SendEvent::Head { status, request_id });

    if request.provider == "openai" && status >= 400 {
        let mut collected: Vec<u8> = Vec::new();
        loop {
            if collected.len() >= OPENAI_ERROR_MAX_BYTES {
                break;
            }
            match response.chunk().await {
                Ok(Some(chunk)) => {
                    let room = OPENAI_ERROR_MAX_BYTES - collected.len();
                    collected.extend_from_slice(&chunk[..chunk.len().min(room)]);
                }
                Ok(None) => break,
                Err(error) => {
                    emit(SendEvent::Error {
                        error: request_error(error),
                    });
                    return;
                }
            }
        }
        let text = String::from_utf8_lossy(&collected);
        let hidden = hide_openai_keys(&text);
        if !hidden.is_empty() {
            emit(SendEvent::Chunk {
                bytes: hidden.into_bytes(),
            });
        }
        emit(SendEvent::End);
        return;
    }

    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => emit(SendEvent::Chunk {
                bytes: chunk.to_vec(),
            }),
            Ok(None) => {
                emit(SendEvent::End);
                return;
            }
            Err(error) => {
                emit(SendEvent::Error {
                    error: request_error(error),
                });
                return;
            }
        }
    }
}

fn internal_client(timeout_ms: u64) -> Result<reqwest::Client, AppError> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(timeout_ms))
        .read_timeout(Duration::from_millis(timeout_ms))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| AppError::Network(error.to_string()))
}

/// One JSON POST for an internal, fixed URL. No redirects, no caller headers.
pub(crate) async fn post_json(
    url: &str,
    body: &str,
    timeout_ms: u64,
) -> Result<(u16, String), AppError> {
    let client = internal_client(timeout_ms)?;
    let response = client
        .post(url)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(request_error)?;
    let status = response.status().as_u16();
    let text = response.text().await.map_err(request_error)?;
    Ok((status, text))
}

/// One GET for an internal, fixed URL, refusing a body over `max_bytes`.
pub(crate) async fn get_text(
    url: &str,
    max_bytes: usize,
    timeout_ms: u64,
) -> Result<(u16, String), AppError> {
    get_text_auth(url, max_bytes, timeout_ms, None).await
}

/// One scheme and host (or `.suffix`) a Whisper download redirect may go to.
#[derive(Clone, Copy)]
pub struct RedirectHost {
    pub scheme: &'static str,
    pub host: &'static str,
}

const DOWNLOAD_MAX_REDIRECTS: usize = 5;

pub(crate) fn is_allowed_redirect(url: &str, allowlist: &[RedirectHost]) -> bool {
    let Ok(url) = reqwest::Url::parse(url) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    allowlist.iter().any(|entry| {
        entry.scheme == url.scheme()
            && if entry.host.starts_with('.') {
                host.ends_with(entry.host)
            } else {
                host == entry.host
            }
    })
}

fn download_redirect_policy(allowlist: &'static [RedirectHost]) -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() > DOWNLOAD_MAX_REDIRECTS
            || !is_allowed_redirect(attempt.url().as_str(), allowlist)
        {
            attempt.error("redirect refused")
        } else {
            attempt.follow()
        }
    })
}

/// The same GET, with an optional bearer the caller already read from the keychain.
/// Streams one fixed GET body in chunks, checking cancel between chunks and never
/// exceeding `max_bytes`. Only whisper.rs calls this with a config-built URL.
pub(crate) async fn stream_download(
    url: &str,
    max_bytes: u64,
    idle_timeout_ms: u64,
    cancel: &AtomicBool,
    redirect_hosts: &'static [RedirectHost],
    mut on_chunk: impl FnMut(&[u8], u64) -> Result<(), AppError>,
) -> Result<u64, AppError> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(15_000))
        .read_timeout(Duration::from_millis(idle_timeout_ms))
        .redirect(download_redirect_policy(redirect_hosts))
        .build()
        .map_err(|error| AppError::Network(error.to_string()))?;
    let parsed = reqwest::Url::parse(url)
        .map_err(|_| AppError::Voice("The Whisper download address is not valid.".to_string()))?;
    let mut response = client.get(parsed).send().await.map_err(|error| {
        if error.is_redirect() {
            AppError::Voice(
                "The Whisper download was redirected somewhere Grapple doesn't trust.".to_string(),
            )
        } else {
            request_error(error)
        }
    })?;
    let status = response.status();
    if !status.is_success() {
        return Err(AppError::Voice(format!(
            "The Whisper download failed (HTTP {}). Try again.",
            status.as_u16()
        )));
    }
    let mut received: u64 = 0;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(AppError::Cancelled);
        }
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if cancel.load(Ordering::SeqCst) {
                    return Err(AppError::Cancelled);
                }
                received = received.saturating_add(chunk.len() as u64);
                if received > max_bytes {
                    return Err(AppError::Voice(
                        "The Whisper download was larger than expected. Try again.".to_string(),
                    ));
                }
                on_chunk(&chunk, received)?;
            }
            Ok(None) => return Ok(received),
            Err(error) => return Err(request_error(error)),
        }
    }
}

pub(crate) async fn get_text_auth(
    url: &str,
    max_bytes: usize,
    timeout_ms: u64,
    bearer: Option<&str>,
) -> Result<(u16, String), AppError> {
    let client = internal_client(timeout_ms)?;
    let parsed = reqwest::Url::parse(url).map_err(|error| AppError::Internal(error.to_string()))?;
    let mut builder = client.get(parsed.clone());
    if let Some(key) = bearer {
        builder = builder.header("authorization", format!("Bearer {key}"));
    }
    let response = builder
        .send()
        .await
        .map_err(|error| request_error_for(&parsed, error))?;
    let status = response.status().as_u16();
    if response
        .content_length()
        .is_some_and(|length| length > max_bytes as u64)
    {
        return Err(AppError::Internal(
            "The provider's answer was too large.".to_string(),
        ));
    }
    let bytes = response.bytes().await.map_err(request_error)?;
    if bytes.len() > max_bytes {
        return Err(AppError::Internal(
            "The provider's answer was too large.".to_string(),
        ));
    }
    Ok((status, String::from_utf8_lossy(&bytes).into_owned()))
}

pub(crate) struct WebHop {
    pub status: u16,
    pub content_type: Option<String>,
    pub location: Option<String>,
    pub bytes: Vec<u8>,
    pub cut: bool,
}

fn web_fetch_error(error: reqwest::Error) -> AppError {
    if error.is_timeout() {
        AppError::Web("That page took too long to load.".to_string())
    } else {
        AppError::Web("That page didn't load.".to_string())
    }
}

/// One HTTP GET for fetch_page, pinned to the checked address on a per-request client.
pub(crate) async fn web_get_hop(
    url: &str,
    host: &str,
    addr: SocketAddr,
    timeout_ms: u64,
    max_bytes: usize,
) -> Result<WebHop, AppError> {
    let parsed = reqwest::Url::parse(url)
        .map_err(|_| AppError::Web("That page didn't load.".to_string()))?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms))
        .redirect(reqwest::redirect::Policy::none())
        .resolve(host, addr)
        .user_agent(format!("Grapple/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| AppError::Web("That page didn't load.".to_string()))?;
    let mut response = client
        .get(parsed)
        .header("accept-language", "en")
        .send()
        .await
        .map_err(web_fetch_error)?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let location = response
        .headers()
        .get("location")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    if (300..400).contains(&status) {
        return Ok(WebHop {
            status,
            content_type,
            location,
            bytes: Vec::new(),
            cut: false,
        });
    }
    let mut bytes = Vec::new();
    let mut cut = false;
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if bytes.len() >= max_bytes {
                    cut = true;
                    break;
                }
                let remaining = max_bytes - bytes.len();
                if chunk.len() > remaining {
                    bytes.extend_from_slice(&chunk[..remaining]);
                    cut = true;
                    break;
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(error) => return Err(web_fetch_error(error)),
        }
    }
    Ok(WebHop {
        status,
        content_type,
        location,
        bytes,
        cut,
    })
}

/// One request for an own-key search. Fixed callers only; returns the raw body and status.
pub(crate) async fn web_request(
    method: &str,
    url: &str,
    headers: &[(String, String)],
    body: Option<&str>,
    timeout_ms: u64,
) -> Result<(u16, String), AppError> {
    let parsed = reqwest::Url::parse(url)
        .map_err(|_| AppError::Web("Grapple couldn't build that search request.".to_string()))?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| AppError::Network(error.to_string()))?;
    let mut builder = match method {
        "GET" => client.get(parsed),
        "POST" => client.post(parsed),
        _ => {
            return Err(AppError::Web(
                "Grapple couldn't build that search request.".to_string(),
            ));
        }
    };
    for (name, value) in headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    if let Some(body) = body {
        builder = builder.body(body.to_string());
    }
    let response = builder.send().await.map_err(request_error)?;
    let status = response.status().as_u16();
    let bytes = response.bytes().await.map_err(request_error)?;
    Ok((status, String::from_utf8_lossy(&bytes).into_owned()))
}

// ---------- MCP online transport (stage 87) ----------

/// Why an internal HTTP request failed, before it is turned into a sentence.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HttpClientError {
    Timeout,
    Connect,
    Certificate,
    Closed,
    TooLarge,
    Cancelled,
    Other(String),
}

fn classify_http_error(error: reqwest::Error, https: bool) -> HttpClientError {
    if error.is_timeout() {
        return HttpClientError::Timeout;
    }
    let bare = error.without_url();
    let mut text = format!("{bare} {bare:?}").to_lowercase();
    let mut source = std::error::Error::source(&bare);
    while let Some(cause) = source {
        text.push(' ');
        text.push_str(&cause.to_string().to_lowercase());
        text.push(' ');
        text.push_str(&format!("{cause:?}").to_lowercase());
        source = cause.source();
    }
    if bare.is_connect() {
        if text.contains("certificate") || text.contains("tls") || text.contains("ssl") {
            return HttpClientError::Certificate;
        }
        let clearly_network = text.contains("refused")
            || text.contains("lookup")
            || text.contains("dns")
            || text.contains("nodename")
            || text.contains("resolve")
            || text.contains("unreachable")
            || text.contains("network");
        if https && !clearly_network {
            return HttpClientError::Certificate;
        }
        return HttpClientError::Connect;
    }
    if text.contains("certificate") {
        return HttpClientError::Certificate;
    }
    if text.contains("closed")
        || text.contains("eof")
        || text.contains("reset")
        || text.contains("broken pipe")
        || text.contains("incomplete")
    {
        return HttpClientError::Closed;
    }
    HttpClientError::Other(bare.to_string())
}

pub enum HttpStreamEvent {
    Head {
        status: u16,
        headers: Vec<(String, String)>,
    },
    Chunk(Vec<u8>),
    End,
    Error(HttpClientError),
}

fn response_headers(response: &reqwest::Response) -> Vec<(String, String)> {
    response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|text| (name.as_str().to_ascii_lowercase(), text.to_string()))
        })
        .collect()
}

/// A POST/GET/DELETE whose answer arrives in pieces. Dropping the handle aborts it.
pub struct HttpStream {
    rx: std::sync::mpsc::Receiver<HttpStreamEvent>,
    handle: tauri::async_runtime::JoinHandle<()>,
}

impl HttpStream {
    pub fn abort(&self) {
        self.handle.abort();
    }

    pub fn recv_timeout(
        &self,
        timeout: Duration,
    ) -> Result<HttpStreamEvent, std::sync::mpsc::RecvTimeoutError> {
        self.rx.recv_timeout(timeout)
    }
}

fn build_http_client(
    timeout_ms: u64,
    pin: Option<(String, SocketAddr)>,
) -> Result<reqwest::Client, HttpClientError> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(timeout_ms))
        .timeout(Duration::from_millis(timeout_ms))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(format!("Grapple/{}", env!("CARGO_PKG_VERSION")));
    if let Some((host, addr)) = pin {
        builder = builder.resolve(&host, addr);
    }
    builder
        .build()
        .map_err(|error| HttpClientError::Other(error.to_string()))
}

/// Starts one internal HTTP request: no redirects, a deadline, a size cap and
/// body pieces sent on a channel so the caller can stop it midway.
pub fn start_http_request(
    method: &str,
    url: &str,
    headers: &[(String, String)],
    body: Option<Vec<u8>>,
    timeout_ms: u64,
    max_bytes: usize,
) -> Result<HttpStream, HttpClientError> {
    start_http_request_inner(method, url, headers, body, timeout_ms, max_bytes, None)
}

fn start_http_request_inner(
    method: &str,
    url: &str,
    headers: &[(String, String)],
    body: Option<Vec<u8>>,
    timeout_ms: u64,
    max_bytes: usize,
    pin: Option<(String, SocketAddr)>,
) -> Result<HttpStream, HttpClientError> {
    let parsed =
        reqwest::Url::parse(url).map_err(|_| HttpClientError::Other("bad url".to_string()))?;
    let https = parsed.scheme() == "https";
    let client = build_http_client(timeout_ms, pin)?;
    let method = method.to_string();
    let headers = headers.to_vec();
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = tauri::async_runtime::spawn(async move {
        let mut builder = match method.as_str() {
            "GET" => client.get(parsed),
            "POST" => client.post(parsed),
            "DELETE" => client.delete(parsed),
            "PUT" => client.put(parsed),
            _ => {
                let _ = tx.send(HttpStreamEvent::Error(HttpClientError::Other(
                    "bad method".to_string(),
                )));
                return;
            }
        };
        for (name, value) in &headers {
            builder = builder.header(name.as_str(), value.as_str());
        }
        if let Some(bytes) = body {
            builder = builder.body(bytes);
        }
        let mut response = match builder.send().await {
            Ok(response) => response,
            Err(error) => {
                let _ = tx.send(HttpStreamEvent::Error(classify_http_error(error, https)));
                return;
            }
        };
        let status = response.status().as_u16();
        let headers = response_headers(&response);
        if tx.send(HttpStreamEvent::Head { status, headers }).is_err() {
            return;
        }
        let mut total = 0usize;
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) => {
                    total = total.saturating_add(chunk.len());
                    if total > max_bytes {
                        let _ = tx.send(HttpStreamEvent::Error(HttpClientError::TooLarge));
                        return;
                    }
                    if tx.send(HttpStreamEvent::Chunk(chunk.to_vec())).is_err() {
                        return;
                    }
                }
                Ok(None) => {
                    let _ = tx.send(HttpStreamEvent::End);
                    return;
                }
                Err(error) => {
                    let _ = tx.send(HttpStreamEvent::Error(classify_http_error(error, https)));
                    return;
                }
            }
        }
    });
    Ok(HttpStream { rx, handle })
}

pub struct HttpRawResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

pub struct PinnedHttp<'a> {
    pub method: &'a str,
    pub url: &'a str,
    pub host: &'a str,
    pub addr: SocketAddr,
    pub headers: &'a [(String, String)],
    pub body: Option<String>,
    pub timeout_ms: u64,
    pub max_bytes: usize,
}

/// One request pinned to an address that was already checked, with no redirects.
pub async fn pinned_http_request(
    request: PinnedHttp<'_>,
) -> Result<HttpRawResponse, HttpClientError> {
    let parsed = reqwest::Url::parse(request.url)
        .map_err(|_| HttpClientError::Other("bad url".to_string()))?;
    let https = parsed.scheme() == "https";
    let client = build_http_client(
        request.timeout_ms,
        Some((request.host.to_string(), request.addr)),
    )?;
    let mut builder = match request.method {
        "GET" => client.get(parsed),
        "POST" => client.post(parsed),
        "DELETE" => client.delete(parsed),
        _ => return Err(HttpClientError::Other("bad method".to_string())),
    };
    for (name, value) in request.headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    if let Some(text) = request.body {
        builder = builder.body(text);
    }
    let mut response = builder
        .send()
        .await
        .map_err(|error| classify_http_error(error, https))?;
    let status = response.status().as_u16();
    let headers = response_headers(&response);
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if body.len().saturating_add(chunk.len()) > request.max_bytes {
                    return Err(HttpClientError::TooLarge);
                }
                body.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(error) => return Err(classify_http_error(error, https)),
        }
    }
    Ok(HttpRawResponse {
        status,
        headers,
        body,
    })
}

fn make_emitter(
    channel: Channel<SendEvent>,
    terminal: Arc<AtomicBool>,
) -> impl Fn(SendEvent) + Send + Sync + 'static {
    move |event| {
        let is_terminal = matches!(event, SendEvent::End | SendEvent::Error { .. });
        if is_terminal {
            if terminal.swap(true, Ordering::SeqCst) {
                return;
            }
        } else if terminal.load(Ordering::SeqCst) {
            return;
        }
        let _ = channel.send(event);
    }
}

async fn start_send_with<S, M>(
    request: SendRequest,
    channel: Channel<SendEvent>,
    state: Arc<CancelState>,
    marker: M,
    store: S,
    allowed: &'static [Allowed],
) -> Result<(), AppError>
where
    S: KeyStore + Send + Sync + 'static,
    M: KeyMarker + Send + Sync + 'static,
{
    let send_id = request.send_id.clone();
    let terminal = Arc::new(AtomicBool::new(false));
    let emit = make_emitter(channel.clone(), Arc::clone(&terminal));
    let (done_tx, mut done_rx) = tauri::async_runtime::channel::<()>(1);

    let task_state = Arc::clone(&state);
    let task_id = send_id.clone();
    {
        let mut pending = state.pending.lock().map_err(|_| lock_error())?;
        let handle = tauri::async_runtime::spawn(async move {
            run_send(request, &store, &marker, allowed, emit).await;
            if let Ok(mut map) = task_state.pending.lock() {
                map.remove(&task_id);
            }
            let _ = done_tx.send(()).await;
        });
        pending.insert(
            send_id,
            Pending {
                handle,
                channel,
                terminal,
            },
        );
    }

    let _ = done_rx.recv().await;
    Ok(())
}

pub async fn start_send(
    request: SendRequest,
    channel: Channel<SendEvent>,
    state: Arc<CancelState>,
    marker: FileKeyMarker,
    store: KeychainStore,
) -> Result<(), AppError> {
    start_send_with(request, channel, state, marker, store, ALLOWED).await
}

pub fn cancel(state: &Arc<CancelState>, send_id: &str) -> Result<(), AppError> {
    let pending = state
        .pending
        .lock()
        .map_err(|_| lock_error())?
        .remove(send_id);
    if let Some(pending) = pending {
        pending.handle.abort();
        if !pending.terminal.swap(true, Ordering::SeqCst) {
            let _ = pending.channel.send(SendEvent::Error {
                error: AppError::Cancelled,
            });
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn send(
    app: tauri::AppHandle,
    request: SendRequest,
    on_event: Channel<SendEvent>,
    state: State<'_, Arc<CancelState>>,
    store: State<'_, KeychainStore>,
) -> Result<(), AppError> {
    start_send(
        request,
        on_event,
        Arc::clone(state.inner()),
        FileKeyMarker::new(app),
        store.inner().clone(),
    )
    .await
}

#[tauri::command]
pub fn cancel_send(send_id: String, state: State<'_, Arc<CancelState>>) -> Result<(), AppError> {
    cancel(state.inner(), &send_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::{KeyMarker, MemoryMarker, MemoryStore};
    use std::io::{Read, Write};
    use std::net::{Shutdown, TcpListener, TcpStream};
    use std::sync::atomic::AtomicUsize;
    use std::thread;
    use std::time::Instant;
    use tauri::ipc::InvokeResponseBody;

    const KEY: &str = "sk-ant-TEST-0000";

    struct Server {
        port: u16,
        recorded: Arc<Mutex<Vec<u8>>>,
    }

    struct CountingStore {
        inner: MemoryStore,
        gets: AtomicUsize,
    }

    impl CountingStore {
        fn with_key() -> Self {
            let inner = MemoryStore::default();
            inner.set("anthropic", KEY).expect("set key");
            Self {
                inner,
                gets: AtomicUsize::new(0),
            }
        }
    }

    impl KeyStore for CountingStore {
        fn get(&self, provider: &str) -> Result<Option<String>, AppError> {
            self.gets.fetch_add(1, Ordering::SeqCst);
            self.inner.get(provider)
        }

        fn set(&self, provider: &str, key: &str) -> Result<(), AppError> {
            self.inner.set(provider, key)
        }

        fn delete(&self, provider: &str) -> Result<(), AppError> {
            self.inner.delete(provider)
        }
    }

    fn read_http_request(stream: &mut TcpStream) -> Vec<u8> {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let mut raw = Vec::new();
        let mut buffer = [0u8; 2048];
        loop {
            match stream.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    raw.extend_from_slice(&buffer[..count]);
                    if let Some(head_end) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&raw[..head_end]);
                        let length = head
                            .lines()
                            .find_map(|line| {
                                let (name, value) = line.split_once(':')?;
                                if name.eq_ignore_ascii_case("content-length") {
                                    value.trim().parse::<usize>().ok()
                                } else {
                                    None
                                }
                            })
                            .unwrap_or(0);
                        if raw.len() >= head_end + 4 + length {
                            break;
                        }
                    }
                }
                Err(_) => break,
            }
        }
        raw
    }

    fn serve(response: Vec<u8>, stall: bool) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let task_recorded = Arc::clone(&recorded);
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let raw = read_http_request(&mut stream);
                *task_recorded.lock().expect("record") = raw;
                let _ = stream.write_all(&response);
                let _ = stream.flush();
                if stall {
                    thread::sleep(Duration::from_secs(3));
                }
                let _ = stream.shutdown(Shutdown::Both);
            }
        });
        Server { port, recorded }
    }

    fn silent_listener() -> (u16, Arc<AtomicBool>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        listener.set_nonblocking(true).expect("nonblocking");
        let port = listener.local_addr().expect("addr").port();
        let connected = Arc::new(AtomicBool::new(false));
        let task_connected = Arc::clone(&connected);
        thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_millis(600);
            while Instant::now() < deadline {
                match listener.accept() {
                    Ok(_) => {
                        task_connected.store(true, Ordering::SeqCst);
                    }
                    Err(ref error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        (port, connected)
    }

    /// Accepts one connection and then stays silent, so the client waits for headers.
    fn stalling_listener() -> (u16, Arc<AtomicBool>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let connected = Arc::new(AtomicBool::new(false));
        let task_connected = Arc::clone(&connected);
        thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                task_connected.store(true, Ordering::SeqCst);
                thread::sleep(Duration::from_secs(2));
                drop(stream);
            }
        });
        (port, connected)
    }

    fn http_response(status: &str, request_id: Option<&str>, body: &str) -> Vec<u8> {
        let mut response = format!(
            "HTTP/1.1 {status}\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\n",
            body.len()
        );
        if let Some(request_id) = request_id {
            response.push_str(&format!("request-id: {request_id}\r\n"));
        }
        response.push_str("\r\n");
        response.push_str(body);
        response.into_bytes()
    }

    fn request(port: u16, body: &str, headers: Vec<(String, String)>) -> SendRequest {
        SendRequest {
            send_id: "send-1".to_string(),
            provider: "anthropic".to_string(),
            url: format!("http://127.0.0.1:{port}/v1/messages"),
            headers,
            body: body.to_string(),
            connect_timeout_ms: 2000,
            idle_timeout_ms: 2000,
        }
    }

    fn allowed(port: u16) -> [Allowed; 1] {
        [Allowed {
            scheme: "http",
            host: "127.0.0.1",
            port: Some(port),
            path: None,
        }]
    }

    fn collect(request: SendRequest, store: &dyn KeyStore, allowed: &[Allowed]) -> Vec<SendEvent> {
        collect_marked(request, store, &MemoryMarker::default(), allowed)
    }

    fn collect_marked(
        request: SendRequest,
        store: &dyn KeyStore,
        marker: &dyn KeyMarker,
        allowed: &[Allowed],
    ) -> Vec<SendEvent> {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&events);
        tauri::async_runtime::block_on(run_send(request, store, marker, allowed, move |event| {
            sink.lock().expect("events").push(event)
        }));
        match Arc::try_unwrap(events) {
            Ok(inner) => match inner.into_inner() {
                Ok(events) => events,
                Err(_) => panic!("events lock poisoned"),
            },
            Err(_) => panic!("events still shared"),
        }
    }

    fn recorded_parts(raw: &[u8]) -> (Vec<(String, String)>, Vec<u8>) {
        let split = raw
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .expect("header end");
        let head = String::from_utf8_lossy(&raw[..split]);
        let body = raw[split + 4..].to_vec();
        let headers = head
            .lines()
            .enumerate()
            .filter(|(index, _)| *index > 0)
            .filter_map(|(_, line)| {
                let (name, value) = line.split_once(':')?;
                Some((name.trim().to_lowercase(), value.trim().to_string()))
            })
            .collect();
        (headers, body)
    }

    fn terminal_count(events: &[SendEvent]) -> usize {
        events
            .iter()
            .filter(|event| matches!(event, SendEvent::End | SendEvent::Error { .. }))
            .count()
    }

    fn event_json(events: &[SendEvent]) -> String {
        events
            .iter()
            .map(|event| serde_json::to_string(event).expect("serializes"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn error_kind(event: &SendEvent) -> Option<&str> {
        match event {
            SendEvent::Error { error } => Some(error.kind()),
            _ => None,
        }
    }

    fn joined_chunks(events: &[SendEvent]) -> Vec<u8> {
        let mut joined = Vec::new();
        for event in events {
            if let SendEvent::Chunk { bytes } = event {
                joined.extend_from_slice(bytes);
            }
        }
        joined
    }

    #[test]
    fn redact_keeps_the_last_four_characters() {
        assert_eq!(redact("sk-ant-TEST-0000"), "[redacted …0000]");
        assert_eq!(redact("short"), "[redacted]");
        assert_eq!(redact("1234567"), "[redacted]");
        assert_eq!(redact("12345678"), "[redacted …5678]");
    }

    #[test]
    fn sends_the_exact_body_bytes_and_records_the_truth() {
        let response_body = "data: hello\n\n";
        let server = serve(
            http_response("200 OK", Some("req_TEST_1"), response_body),
            false,
        );
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");
        let body = "  { \"model\" : \"claude-opus-5-5\", \"messages\": [ { \"role\":\"user\", \"content\":\"  two  spaces 안녕 👋\r\n\" } ] }\r\n  ";
        let headers = vec![
            ("content-type".to_string(), "application/json".to_string()),
            ("anthropic-version".to_string(), "2026-10-21".to_string()),
        ];

        let events = collect(
            request(server.port, body, headers),
            &store,
            &allowed(server.port),
        );

        let raw = server.recorded.lock().expect("recorded").clone();
        let (recorded_headers, recorded_body) = recorded_parts(&raw);
        assert_eq!(recorded_body, body.as_bytes());
        let relevant: Vec<(String, String)> = recorded_headers
            .into_iter()
            .filter(|(name, _)| {
                // Transport headers the HTTP stack adds are not set by Grapple.
                name != "host" && name != "content-length" && name != "accept"
            })
            .collect();
        assert_eq!(
            relevant,
            vec![
                ("content-type".to_string(), "application/json".to_string()),
                ("anthropic-version".to_string(), "2026-10-21".to_string()),
                ("x-api-key".to_string(), KEY.to_string()),
            ]
        );

        assert!(matches!(events.first(), Some(SendEvent::Request { .. })));
        match events.first() {
            Some(SendEvent::Request {
                url,
                headers,
                body: receipt_body,
            }) => {
                assert_eq!(
                    url,
                    &format!("http://127.0.0.1:{}/v1/messages", server.port)
                );
                assert_eq!(receipt_body.as_str(), body);
                assert_eq!(
                    headers.last(),
                    Some(&("x-api-key".to_string(), "[redacted …0000]".to_string()))
                );
            }
            _ => panic!("first event must be Request"),
        }

        let json = event_json(&events);
        assert!(!json.contains(KEY), "an event leaked the key");
        assert_eq!(terminal_count(&events), 1);
        assert!(matches!(events.last(), Some(SendEvent::End)));
    }

    #[test]
    fn head_carries_the_status_and_request_id_and_chunks_rebuild_the_body() {
        let response_body = "one two three";
        let server = serve(
            http_response("200 OK", Some("req_TEST_2"), response_body),
            false,
        );
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");

        let events = collect(
            request(server.port, "{}", Vec::new()),
            &store,
            &allowed(server.port),
        );

        match events.get(1) {
            Some(SendEvent::Head { status, request_id }) => {
                assert_eq!(*status, 200);
                assert_eq!(request_id.as_deref(), Some("req_TEST_2"));
            }
            _ => panic!("second event must be Head"),
        }
        assert_eq!(joined_chunks(&events), response_body.as_bytes());
        assert_eq!(terminal_count(&events), 1);
        assert!(matches!(events.last(), Some(SendEvent::End)));
    }

    #[test]
    fn a_529_still_streams_the_body_and_ends() {
        let response_body = "overloaded body";
        let server = serve(http_response("529 Overloaded", None, response_body), false);
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");

        let events = collect(
            request(server.port, "{}", Vec::new()),
            &store,
            &allowed(server.port),
        );

        match events.get(1) {
            Some(SendEvent::Head { status, .. }) => assert_eq!(*status, 529),
            _ => panic!("second event must be Head"),
        }
        assert_eq!(joined_chunks(&events), response_body.as_bytes());
        assert!(matches!(events.last(), Some(SendEvent::End)));
        assert_eq!(terminal_count(&events), 1);
    }

    #[test]
    fn a_host_outside_the_allowlist_never_reads_the_key_or_connects() {
        let (port, connected) = silent_listener();
        let store = CountingStore::with_key();
        let not_allowed = [Allowed {
            scheme: "http",
            host: "localhost",
            port: Some(port),
            path: None,
        }];

        let events = collect(request(port, "{}", Vec::new()), &store, &not_allowed);

        assert_eq!(events.len(), 1);
        assert_eq!(error_kind(&events[0]), Some("host_not_allowed"));
        assert_eq!(store.gets.load(Ordering::SeqCst), 0);
        thread::sleep(Duration::from_millis(100));
        assert!(!connected.load(Ordering::SeqCst));
    }

    #[test]
    fn a_non_https_scheme_is_rejected() {
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");
        let mut request = request(443, "{}", Vec::new());
        request.url = "http://api.anthropic.com/v1/messages".to_string();
        let https_only = [Allowed {
            scheme: "https",
            host: "api.anthropic.com",
            port: None,
            path: Some("/v1/messages"),
        }];

        let events = tauri::async_runtime::block_on(async {
            let events = Arc::new(Mutex::new(Vec::new()));
            let sink = Arc::clone(&events);
            run_send(
                request,
                &store,
                &MemoryMarker::default(),
                &https_only,
                move |event| sink.lock().expect("events").push(event),
            )
            .await;
            match Arc::try_unwrap(events) {
                Ok(inner) => match inner.into_inner() {
                    Ok(events) => events,
                    Err(_) => panic!("events lock poisoned"),
                },
                Err(_) => panic!("events still shared"),
            }
        });

        assert_eq!(events.len(), 1);
        assert_eq!(error_kind(&events[0]), Some("host_not_allowed"));
    }

    #[test]
    fn no_key_never_connects() {
        let (port, connected) = silent_listener();
        let store = MemoryStore::default();

        let events = collect(request(port, "{}", Vec::new()), &store, &allowed(port));

        assert_eq!(events.len(), 1);
        assert_eq!(error_kind(&events[0]), Some("no_key"));
        thread::sleep(Duration::from_millis(100));
        assert!(!connected.load(Ordering::SeqCst));
    }

    #[test]
    fn a_send_that_finds_no_key_clears_the_marker() {
        let (port, connected) = silent_listener();
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();
        marker.set("anthropic", true).expect("marker");

        let events = collect_marked(
            request(port, "{}", Vec::new()),
            &store,
            &marker,
            &allowed(port),
        );

        assert_eq!(error_kind(&events[0]), Some("no_key"));
        assert!(
            !marker.get("anthropic").expect("marker"),
            "a missing key must clear the saved-key marker"
        );
        thread::sleep(Duration::from_millis(100));
        assert!(!connected.load(Ordering::SeqCst));
    }

    #[test]
    fn a_successful_send_sets_the_marker() {
        let server = serve(http_response("200 OK", None, "data: hi\n\n"), false);
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");
        let marker = MemoryMarker::default();
        assert!(!marker.get("anthropic").expect("marker"));

        let events = collect_marked(
            request(server.port, "{}", Vec::new()),
            &store,
            &marker,
            &allowed(server.port),
        );

        assert!(matches!(events.last(), Some(SendEvent::End)));
        assert!(
            marker.get("anthropic").expect("marker"),
            "a successful send must heal the saved-key marker"
        );
    }

    #[test]
    fn caller_supplied_key_headers_are_rejected() {
        let (port, connected) = silent_listener();
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");

        for name in ["X-Api-Key", "Authorization"] {
            let events = collect(
                request(port, "{}", vec![(name.to_string(), "anything".to_string())]),
                &store,
                &allowed(port),
            );
            assert_eq!(events.len(), 1);
            assert_eq!(error_kind(&events[0]), Some("internal"));
        }
        thread::sleep(Duration::from_millis(100));
        assert!(!connected.load(Ordering::SeqCst));
    }

    #[test]
    fn an_idle_response_times_out() {
        let mut response = b"HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\n".to_vec();
        response.extend_from_slice(b"partial");
        let server = serve(response, true);
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");

        let mut request = request(server.port, "{}", Vec::new());
        request.idle_timeout_ms = 200;
        let events = collect(request, &store, &allowed(server.port));

        assert_eq!(terminal_count(&events), 1);
        assert_eq!(events.last().and_then(error_kind), Some("timeout"));
    }

    #[test]
    fn a_request_is_reported_before_the_response_arrives() {
        let (port, connected) = stalling_listener();
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");

        let body = "  body kept exactly  \r\n";
        let mut request = request(port, body, Vec::new());
        request.idle_timeout_ms = 200;
        let events = collect(request, &store, &allowed(port));

        let deadline = Instant::now() + Duration::from_secs(30);
        while !connected.load(Ordering::SeqCst) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(
            connected.load(Ordering::SeqCst),
            "the request never connected"
        );

        assert_eq!(events.len(), 2);
        match events.first() {
            Some(SendEvent::Request { body: reported, .. }) => assert_eq!(reported.as_str(), body),
            _ => panic!("first event must be Request"),
        }
        assert_eq!(events.last().and_then(error_kind), Some("timeout"));
        assert_eq!(terminal_count(&events), 1);
    }

    #[test]
    fn a_redirect_is_not_followed() {
        let (target_port, target_connected) = silent_listener();
        let response_body = "redirect body";
        let response = format!(
            "HTTP/1.1 307 Temporary Redirect\r\nlocation: http://127.0.0.1:{target_port}/\r\ncontent-type: text/plain\r\ncontent-length: {}\r\n\r\n{}",
            response_body.len(),
            response_body
        )
        .into_bytes();
        let server = serve(response, false);
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");

        let events = collect(
            request(server.port, "{}", Vec::new()),
            &store,
            &allowed(server.port),
        );

        assert!(matches!(events.first(), Some(SendEvent::Request { .. })));
        match events.get(1) {
            Some(SendEvent::Head { status, .. }) => assert_eq!(*status, 307),
            _ => panic!("second event must be Head"),
        }
        assert_eq!(joined_chunks(&events), response_body.as_bytes());
        assert!(matches!(events.last(), Some(SendEvent::End)));
        assert_eq!(terminal_count(&events), 1);
        let json = event_json(&events);
        assert!(!json.contains(KEY), "an event leaked the key");

        thread::sleep(Duration::from_millis(100));
        assert!(
            !target_connected.load(Ordering::SeqCst),
            "the redirect was followed"
        );
    }

    #[test]
    fn cancelling_a_stalled_send_emits_cancelled_and_removes_the_entry() {
        let mut response = b"HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\n".to_vec();
        response.extend_from_slice(b"partial");
        let server = serve(response, true);
        let store = Arc::new(MemoryStore::default());
        store.set("anthropic", KEY).expect("set key");

        let state = Arc::new(CancelState::default());
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen_by_channel = Arc::clone(&seen);
        let channel = Channel::<SendEvent>::new(move |message| {
            if let InvokeResponseBody::Json(json) = message {
                seen_by_channel.lock().expect("seen").push(json);
            }
            Ok(())
        });
        let terminal = Arc::new(AtomicBool::new(false));
        let emit = make_emitter(channel.clone(), Arc::clone(&terminal));

        let mut request = request(server.port, "{}", Vec::new());
        request.send_id = "send-cancel".to_string();
        request.idle_timeout_ms = 60_000;
        let allow = allowed(server.port);
        let task_state = Arc::clone(&state);
        let (done_tx, mut done_rx) = tauri::async_runtime::channel::<()>(1);
        let handle = tauri::async_runtime::spawn(async move {
            run_send(request, &*store, &MemoryMarker::default(), &allow, emit).await;
            if let Ok(mut map) = task_state.pending.lock() {
                map.remove("send-cancel");
            }
            let _ = done_tx.send(()).await;
        });
        state.pending.lock().expect("pending").insert(
            "send-cancel".to_string(),
            Pending {
                handle,
                channel,
                terminal,
            },
        );

        let deadline = Instant::now() + Duration::from_secs(30);
        while Instant::now() < deadline
            && !seen
                .lock()
                .expect("seen")
                .iter()
                .any(|json| json.contains("\"type\":\"head\""))
        {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(
            seen.lock()
                .expect("seen")
                .iter()
                .any(|json| json.contains("\"type\":\"head\""))
        );

        cancel(&state, "send-cancel").expect("cancel");
        let _ = tauri::async_runtime::block_on(done_rx.recv());

        assert!(state.pending.lock().expect("pending").is_empty());
        let seen = seen.lock().expect("seen");
        assert!(
            seen.iter()
                .any(|json| json.contains("\"kind\":\"cancelled\""))
        );
        let terminals = seen
            .iter()
            .filter(|json| json.contains("\"type\":\"end\"") || json.contains("\"type\":\"error\""))
            .count();
        assert_eq!(terminals, 1, "cancel must end the send exactly once");
    }

    #[test]
    fn cancelling_an_unknown_send_is_ok() {
        let state = Arc::new(CancelState::default());
        cancel(&state, "missing").expect("cancel missing");
    }

    fn start_channel() -> (Channel<SendEvent>, Arc<Mutex<Vec<String>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&seen);
        let channel = Channel::<SendEvent>::new(move |message| {
            if let InvokeResponseBody::Json(json) = message {
                sink.lock().expect("seen").push(json);
            }
            Ok(())
        });
        (channel, seen)
    }

    fn start_send_events(
        request: SendRequest,
        store: MemoryStore,
        allowed: &'static [Allowed],
    ) -> Vec<String> {
        let (channel, seen) = start_channel();
        let state = Arc::new(CancelState::default());
        tauri::async_runtime::block_on(start_send_with(
            request,
            channel,
            state,
            MemoryMarker::default(),
            store,
            allowed,
        ))
        .expect("start_send");
        seen.lock().expect("seen").clone()
    }

    fn leaked_allowed(port: u16) -> &'static [Allowed] {
        Box::leak(Box::new(allowed(port)))
    }

    fn terminal_json_count(events: &[String]) -> usize {
        events
            .iter()
            .filter(|json| json.contains("\"type\":\"end\"") || json.contains("\"type\":\"error\""))
            .count()
    }

    #[test]
    fn start_send_emits_one_terminal_event_before_returning_on_success() {
        let server = serve(
            http_response("200 OK", Some("req_start"), "data: hi\n\n"),
            false,
        );
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");
        let events = start_send_events(
            request(server.port, "{}", Vec::new()),
            store,
            leaked_allowed(server.port),
        );
        assert_eq!(terminal_json_count(&events), 1);
        assert!(
            events
                .last()
                .is_some_and(|json| json.contains("\"type\":\"end\""))
        );
    }

    #[test]
    fn start_send_emits_one_terminal_event_before_returning_on_http_error() {
        let server = serve(
            http_response("500 Internal Server Error", None, "overloaded"),
            false,
        );
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");
        let events = start_send_events(
            request(server.port, "{}", Vec::new()),
            store,
            leaked_allowed(server.port),
        );
        assert_eq!(terminal_json_count(&events), 1);
        assert!(
            events
                .last()
                .is_some_and(|json| json.contains("\"type\":\"end\""))
        );
        assert!(events.iter().any(|json| json.contains("\"status\":500")));
    }

    #[test]
    fn start_send_emits_one_terminal_event_before_returning_on_network_error() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                drop(stream);
            }
        });
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");
        let events =
            start_send_events(request(port, "{}", Vec::new()), store, leaked_allowed(port));
        assert_eq!(terminal_json_count(&events), 1);
        assert!(
            events
                .last()
                .is_some_and(|json| json.contains("\"type\":\"error\""))
        );
    }

    #[test]
    fn start_send_emits_one_terminal_event_before_returning_on_cancel() {
        let (port, _connected) = stalling_listener();
        let store = MemoryStore::default();
        store.set("anthropic", KEY).expect("set key");
        let state = Arc::new(CancelState::default());
        let (channel, seen) = start_channel();
        let task_state = Arc::clone(&state);
        let handle = tauri::async_runtime::spawn(async move {
            start_send_with(
                request(port, "{}", Vec::new()),
                channel,
                task_state,
                MemoryMarker::default(),
                store,
                leaked_allowed(port),
            )
            .await
        });
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            if state
                .pending
                .lock()
                .expect("pending")
                .contains_key("send-1")
            {
                break;
            }
            assert!(Instant::now() < deadline, "send never registered");
            thread::sleep(Duration::from_millis(10));
        }
        cancel(&state, "send-1").expect("cancel");
        tauri::async_runtime::block_on(handle)
            .expect("join")
            .expect("start_send");
        let events = seen.lock().expect("seen").clone();
        assert_eq!(terminal_json_count(&events), 1);
        assert!(
            events
                .iter()
                .any(|json| json.contains("\"kind\":\"cancelled\""))
        );
        assert!(
            events
                .last()
                .is_some_and(|json| json.contains("\"type\":\"error\""))
        );
    }

    fn openrouter_request(port: u16, body: &str) -> SendRequest {
        SendRequest {
            send_id: "send-or".to_string(),
            provider: "openrouter".to_string(),
            url: format!("http://127.0.0.1:{port}/api/v1/chat/completions"),
            headers: vec![("content-type".to_string(), "application/json".to_string())],
            body: body.to_string(),
            connect_timeout_ms: 2000,
            idle_timeout_ms: 2000,
        }
    }

    #[test]
    fn an_openrouter_send_to_another_path_is_refused_before_the_key_is_read() {
        let store = CountingStore::with_key();
        store.inner.set("openrouter", KEY).expect("openrouter key");
        let mut request = openrouter_request(443, "{}");
        request.url = "https://openrouter.ai/api/v1/models".to_string();
        let hosts = [Allowed {
            scheme: "https",
            host: "openrouter.ai",
            port: None,
            path: Some("/api/v1/chat/completions"),
        }];

        let events = collect(request, &store, &hosts);

        assert_eq!(events.len(), 1);
        assert_eq!(error_kind(&events[0]), Some("host_not_allowed"));
        assert_eq!(
            store.gets.load(Ordering::SeqCst),
            0,
            "the key must not be read for a non-chat OpenRouter path"
        );
    }

    #[test]
    fn deepseek_is_allowed_only_at_its_chat_path() {
        let allowed = reqwest::Url::parse("https://api.deepseek.com/chat/completions")
            .expect("deepseek chat url");
        assert!(is_allowed(&allowed, ALLOWED));

        for bad in [
            "https://api.deepseek.com/models",
            "https://api.deepseek.com/v1/chat/completions",
            "https://api.deepseek.com/chat/completions/extra",
            "https://api.deepseek.com/api/chat",
            "http://api.deepseek.com/chat/completions",
            "https://api.deepseek.com.evil.com/chat/completions",
            "https://evil.com/chat/completions",
        ] {
            let url = reqwest::Url::parse(bad).expect("bad deepseek url parses");
            assert!(
                !is_allowed(&url, ALLOWED),
                "{bad} must not be allowed for DeepSeek"
            );
        }
    }

    #[test]
    fn a_deepseek_bearer_header_is_redacted() {
        let response_body = "data: hi\n\n";
        let server = serve(http_response("200 OK", None, response_body), false);
        let store = MemoryStore::default();
        store.set("deepseek", KEY).expect("deepseek key");
        let request = SendRequest {
            send_id: "send-ds".to_string(),
            provider: "deepseek".to_string(),
            url: format!("http://127.0.0.1:{}/chat/completions", server.port),
            headers: vec![("content-type".to_string(), "application/json".to_string())],
            body: "{}".to_string(),
            connect_timeout_ms: 2000,
            idle_timeout_ms: 2000,
        };

        let events = collect(request, &store, &allowed(server.port));

        let raw = server.recorded.lock().expect("recorded").clone();
        let (headers, _) = recorded_parts(&raw);
        assert_eq!(
            headers
                .iter()
                .find(|(name, _)| name == "authorization")
                .map(|(_, value)| value.clone()),
            Some(format!("Bearer {KEY}"))
        );
        match events.first() {
            Some(SendEvent::Request { headers, .. }) => assert_eq!(
                headers
                    .iter()
                    .find(|(name, _)| name == "authorization")
                    .map(|(_, value)| value.as_str()),
                Some("Bearer [redacted …0000]")
            ),
            _ => panic!("first event must be Request"),
        }
        assert!(
            !event_json(&events).contains(KEY),
            "an event leaked the key"
        );
    }

    #[test]
    fn an_openrouter_bearer_header_is_redacted() {
        let response_body = "data: hi\n\n";
        let server = serve(
            http_response("200 OK", Some("gen_TEST_1"), response_body),
            false,
        );
        let store = MemoryStore::default();
        store.set("openrouter", KEY).expect("set key");

        let events = collect(
            openrouter_request(server.port, "{}"),
            &store,
            &allowed(server.port),
        );

        let raw = server.recorded.lock().expect("recorded").clone();
        let (headers, _) = recorded_parts(&raw);
        assert_eq!(
            headers
                .iter()
                .find(|(name, _)| name == "authorization")
                .map(|(_, value)| value.clone()),
            Some(format!("Bearer {KEY}"))
        );

        match events.first() {
            Some(SendEvent::Request { headers, .. }) => assert_eq!(
                headers
                    .iter()
                    .find(|(name, _)| name == "authorization")
                    .map(|(_, value)| value.as_str()),
                Some("Bearer [redacted …0000]")
            ),
            _ => panic!("first event must be Request"),
        }
        let json = event_json(&events);
        assert!(!json.contains(KEY), "an event leaked the key");
        assert_eq!(terminal_count(&events), 1);
    }

    #[test]
    fn an_x_generation_id_becomes_the_request_id() {
        let response_body = "data: hi\n\n";
        let mut response = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nx-generation-id: gen_TEST_2\r\n\r\n",
            response_body.len()
        )
        .into_bytes();
        response.extend_from_slice(response_body.as_bytes());
        let server = serve(response, false);
        let store = MemoryStore::default();
        store.set("openrouter", KEY).expect("set key");

        let events = collect(
            openrouter_request(server.port, "{}"),
            &store,
            &allowed(server.port),
        );

        match events.get(1) {
            Some(SendEvent::Head { request_id, .. }) => {
                assert_eq!(request_id.as_deref(), Some("gen_TEST_2"))
            }
            _ => panic!("second event must be Head"),
        }
    }

    #[test]
    fn send_event_json_uses_camel_case_fields() {
        let event = SendEvent::Head {
            status: 200,
            request_id: Some("req_1".to_string()),
        };
        assert_eq!(
            serde_json::to_string(&event).expect("serializes"),
            r#"{"type":"head","status":200,"requestId":"req_1"}"#
        );
    }

    fn ollama_request(port: u16, provider: &str) -> SendRequest {
        SendRequest {
            send_id: "send-ollama".to_string(),
            provider: provider.to_string(),
            url: format!("http://127.0.0.1:{port}/api/chat"),
            headers: vec![("content-type".to_string(), "application/json".to_string())],
            body: "{\"model\":\"llama3.3:70b\"}".to_string(),
            connect_timeout_ms: 2000,
            idle_timeout_ms: 2000,
        }
    }

    fn allowed_ollama(port: u16) -> [Allowed; 1] {
        [Allowed {
            scheme: "http",
            host: "127.0.0.1",
            port: Some(port),
            path: Some("/api/chat"),
        }]
    }

    #[test]
    fn a_local_send_to_the_tags_path_is_refused_before_the_key_is_read() {
        let store = CountingStore::with_key();
        store.inner.set("ollama-cloud", KEY).expect("ollama key");
        let mut request = ollama_request(443, "ollama-cloud");
        request.url = "https://ollama.com/api/tags".to_string();
        let hosts = [Allowed {
            scheme: "https",
            host: "ollama.com",
            port: None,
            path: Some("/api/chat"),
        }];

        let events = collect(request, &store, &hosts);

        assert_eq!(events.len(), 1);
        assert_eq!(error_kind(&events[0]), Some("host_not_allowed"));
        assert_eq!(store.gets.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_cloud_send_to_the_pull_path_is_refused_before_the_key_is_read() {
        let store = CountingStore::with_key();
        store.inner.set("ollama-cloud", KEY).expect("ollama key");
        let mut request = ollama_request(443, "ollama-cloud");
        request.url = "https://ollama.com/api/pull".to_string();
        let hosts = [Allowed {
            scheme: "https",
            host: "ollama.com",
            port: None,
            path: Some("/api/chat"),
        }];

        let events = collect(request, &store, &hosts);

        assert_eq!(events.len(), 1);
        assert_eq!(error_kind(&events[0]), Some("host_not_allowed"));
        assert_eq!(store.gets.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_local_ollama_send_carries_no_authorization_header_even_with_a_cloud_key() {
        let response_body = "{\"done\":true}\n";
        let server = serve(http_response("200 OK", None, response_body), false);
        let store = MemoryStore::default();
        store.set("ollama-cloud", KEY).expect("ollama key");

        let events = collect(
            ollama_request(server.port, "ollama"),
            &store,
            &allowed_ollama(server.port),
        );

        let raw = server.recorded.lock().expect("recorded").clone();
        let (headers, _) = recorded_parts(&raw);
        assert!(
            !headers
                .iter()
                .any(|(name, _)| name.eq_ignore_ascii_case("authorization")),
            "a local Ollama send must carry no authorization header"
        );
        match events.first() {
            Some(SendEvent::Request { headers, .. }) => assert!(
                !headers
                    .iter()
                    .any(|(name, _)| name.eq_ignore_ascii_case("authorization")),
                "the receipt must show no authorization header for a local send"
            ),
            _ => panic!("first event must be Request"),
        }
    }

    #[test]
    fn an_ollama_cloud_bearer_header_is_redacted() {
        let response_body = "{\"done\":true}\n";
        let server = serve(http_response("200 OK", None, response_body), false);
        let store = MemoryStore::default();
        store.set("ollama-cloud", KEY).expect("ollama key");

        let events = collect(
            ollama_request(server.port, "ollama-cloud"),
            &store,
            &allowed_ollama(server.port),
        );

        let raw = server.recorded.lock().expect("recorded").clone();
        let (headers, _) = recorded_parts(&raw);
        assert_eq!(
            headers
                .iter()
                .find(|(name, _)| name == "authorization")
                .map(|(_, value)| value.clone()),
            Some(format!("Bearer {KEY}"))
        );
        match events.first() {
            Some(SendEvent::Request { headers, .. }) => assert_eq!(
                headers
                    .iter()
                    .find(|(name, _)| name == "authorization")
                    .map(|(_, value)| value.as_str()),
                Some("Bearer [redacted …0000]")
            ),
            _ => panic!("first event must be Request"),
        }
        let json = event_json(&events);
        assert!(!json.contains(KEY), "an event leaked the key");
    }

    #[test]
    fn a_connection_refused_on_this_mac_is_ollama_not_running() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        drop(listener);
        let store = MemoryStore::default();

        let events = collect(
            ollama_request(port, "ollama"),
            &store,
            &allowed_ollama(port),
        );

        assert_eq!(
            error_kind(events.last().expect("events")),
            Some("ollama_not_running")
        );
        assert_eq!(terminal_count(&events), 1);
    }

    #[test]
    fn a_local_send_to_any_other_port_is_refused() {
        let (port, connected) = silent_listener();
        let store = MemoryStore::default();
        let mut request = ollama_request(port, "ollama");
        request.url = format!("http://127.0.0.1:{port}/api/chat");

        let events = collect(request, &store, ALLOWED);

        assert_eq!(events.len(), 1);
        assert_eq!(error_kind(&events[0]), Some("host_not_allowed"));
        thread::sleep(Duration::from_millis(100));
        assert!(!connected.load(Ordering::SeqCst));
    }

    #[test]
    fn stage88_a_site_name_with_tls_is_not_a_certificate_problem() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        drop(listener);
        let addr: std::net::SocketAddr = format!("127.0.0.1:{port}").parse().expect("addr");
        let client = reqwest::Client::builder()
            .resolve("tls-site", addr)
            .build()
            .expect("client");
        let error =
            tauri::async_runtime::block_on(async { client.get("https://tls-site/").send().await })
                .expect_err("refused");
        assert_eq!(classify_http_error(error, true), HttpClientError::Connect);
    }

    fn openai_request(port: u16) -> SendRequest {
        SendRequest {
            send_id: "send-openai".to_string(),
            provider: "openai".to_string(),
            url: format!("http://127.0.0.1:{port}/v1/responses"),
            headers: vec![("content-type".to_string(), "application/json".to_string())],
            body: "{}".to_string(),
            connect_timeout_ms: 2000,
            idle_timeout_ms: 2000,
        }
    }

    fn serve_chunks(chunks: Vec<Vec<u8>>) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let task_recorded = Arc::clone(&recorded);
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let raw = read_http_request(&mut stream);
                *task_recorded.lock().expect("record") = raw;
                let _ = stream.write_all(
                    b"HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n",
                );
                let _ = stream.flush();
                for chunk in chunks {
                    let head = format!("{:x}\r\n", chunk.len());
                    let _ = stream.write_all(head.as_bytes());
                    let _ = stream.write_all(&chunk);
                    let _ = stream.write_all(b"\r\n");
                    let _ = stream.flush();
                    thread::sleep(Duration::from_millis(80));
                }
                let _ = stream.write_all(b"0\r\n\r\n");
                let _ = stream.flush();
                let _ = stream.shutdown(Shutdown::Both);
            }
        });
        Server { port, recorded }
    }

    #[test]
    fn openai_is_allowed_only_at_the_responses_path() {
        let allowed = reqwest::Url::parse("https://api.openai.com/v1/responses")
            .expect("openai responses url");
        assert!(is_allowed(&allowed, ALLOWED));
        for bad in [
            "https://api.openai.com/v1/chat/completions",
            "https://api.openai.com/v1/responses/extra",
            "https://api.openai.com/v1/models",
            "http://api.openai.com/v1/responses",
            "https://api.openai.com.evil.com/v1/responses",
            "https://evil.com/v1/responses",
        ] {
            let url = reqwest::Url::parse(bad).expect("bad openai url parses");
            assert!(
                !is_allowed(&url, ALLOWED),
                "{bad} must not be allowed for OpenAI"
            );
        }
    }

    #[test]
    fn an_openai_bearer_header_is_redacted_and_x_request_id_is_read() {
        let response_body = "data: hi\n\n";
        let mut response = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nx-request-id: req_oa_TEST_1\r\n\r\n",
            response_body.len()
        )
        .into_bytes();
        response.extend_from_slice(response_body.as_bytes());
        let server = serve(response, false);
        let store = MemoryStore::default();
        store.set("openai", KEY).expect("openai key");
        let events = collect(openai_request(server.port), &store, &allowed(server.port));
        let raw = server.recorded.lock().expect("recorded").clone();
        let (headers, _) = recorded_parts(&raw);
        assert_eq!(
            headers
                .iter()
                .find(|(name, _)| name == "authorization")
                .map(|(_, value)| value.clone()),
            Some(format!("Bearer {KEY}"))
        );
        match events.first() {
            Some(SendEvent::Request { headers, .. }) => assert_eq!(
                headers
                    .iter()
                    .find(|(name, _)| name == "authorization")
                    .map(|(_, value)| value.as_str()),
                Some("Bearer [redacted …0000]")
            ),
            _ => panic!("first event must be Request"),
        }
        match events.get(1) {
            Some(SendEvent::Head { request_id, .. }) => {
                assert_eq!(request_id.as_deref(), Some("req_oa_TEST_1"));
            }
            _ => panic!("second event must be Head"),
        }
        assert!(
            !event_json(&events).contains(KEY),
            "an event leaked the key"
        );
        assert_eq!(joined_chunks(&events), response_body.as_bytes());
    }

    #[test]
    fn openai_error_bodies_hide_a_masked_key() {
        let body = r#"{"error":{"message":"Incorrect API key provided: sk-abc***wxyz.","type":"invalid_request_error"}}"#;
        let server = serve(http_response("401 Unauthorized", None, body), false);
        let store = MemoryStore::default();
        store.set("openai", KEY).expect("openai key");
        let events = collect(openai_request(server.port), &store, &allowed(server.port));
        let text = String::from_utf8_lossy(&joined_chunks(&events)).into_owned();
        assert!(text.contains("[key hidden]"));
        assert!(!text.contains("sk-"));
        assert!(!text.contains("abc"));
        assert!(!text.contains("wxyz"));
        assert_eq!(terminal_count(&events), 1);
        assert!(matches!(events.last(), Some(SendEvent::End)));
    }

    #[test]
    fn openai_error_bodies_hide_a_full_key() {
        let body = format!(r#"{{"error":{{"message":"Incorrect API key provided: {KEY}."}}}}"#);
        let server = serve(http_response("401 Unauthorized", None, &body), false);
        let store = MemoryStore::default();
        store.set("openai", KEY).expect("openai key");
        let events = collect(openai_request(server.port), &store, &allowed(server.port));
        let text = String::from_utf8_lossy(&joined_chunks(&events)).into_owned();
        assert!(text.contains("[key hidden]"));
        assert!(!text.contains(KEY));
        assert!(!event_json(&events).contains(KEY));
    }

    #[test]
    fn openai_error_bodies_hide_a_key_split_across_two_chunks() {
        let first = br#"{"error":{"message":"Incorrect API key provided: sk-ab"#.to_vec();
        let second = br#"c***wxyz."}}"#.to_vec();
        let server = serve_chunks(vec![first, second]);
        let store = MemoryStore::default();
        store.set("openai", KEY).expect("openai key");
        let events = collect(openai_request(server.port), &store, &allowed(server.port));
        let text = String::from_utf8_lossy(&joined_chunks(&events)).into_owned();
        assert!(text.contains("[key hidden]"), "got {text}");
        assert!(!text.contains("sk-"), "got {text}");
        assert!(!text.contains("abc***wxyz"), "got {text}");
        assert_eq!(terminal_count(&events), 1);
        assert!(matches!(events.last(), Some(SendEvent::End)));
    }
}
