use crate::error::AppError;
use crate::mcp::{
    APP_VERSION, MCP_CALL_TIMEOUT_MS, MCP_LINE_MAX_BYTES, MCP_LIST_MAX_PAGES, MCP_LIST_MAX_TOOLS,
    MCP_START_TIMEOUT_MS, MCP_STOP_WAIT_MS, MCP_VERSION, McpToolDef,
};
use crate::send::{self, HttpClientError, HttpRawResponse, HttpStream, HttpStreamEvent};
use base64::Engine;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, mpsc};
use std::time::{Duration, Instant};

pub const MCP_REDIRECT_MESSAGE: &str =
    "This address sends Grapple somewhere else. Check the address on the server's own page.";
pub const MCP_OLD_TRANSPORT_MESSAGE: &str = "This address didn't answer as an MCP server. Check it on the server's own page. If it ends in /sse, look for one that ends in /mcp.";
pub const MCP_CONNECTION_CLOSED_MESSAGE: &str = "The connection closed before the server answered.";
pub const MCP_UNKNOWN_VERSION_MESSAGE: &str =
    "This server uses a version of MCP that Grapple doesn't know.";
pub const MCP_PROBLEM_HEADER: &str = "Its definition has a header rule Grapple can't follow.";
pub const MCP_AUTH_MISMATCH_MESSAGE: &str =
    "This server's sign-in details don't match its address.";
pub const MCP_PKCE_MESSAGE: &str = "This server's sign-in isn't safe enough for Grapple to use.";
pub const MCP_NO_CONNECTION_MESSAGE: &str = "Couldn't connect to the server.";
pub const MCP_BAD_CERTIFICATE_MESSAGE: &str = "Couldn't make a secure connection to the server.";
pub const MCP_TIMEOUT_MESSAGE: &str = "The server didn't answer in time.";
pub const MCP_TOO_LARGE_MESSAGE: &str = "The server's answer was too large.";
pub const MCP_HTTPS_MESSAGE: &str = "Use an address that starts with https://.";
pub const MCP_USERINFO_MESSAGE: &str = "Remove the user name or password from the address.";
pub const MCP_KEY_REFUSED_MESSAGE: &str =
    "The server didn't accept the key. Edit it and check again.";
pub const MCP_WANTS_KEY_MESSAGE: &str = "The server wants a key. Press Edit and add it.";
pub const MCP_MORE_ACCESS_MESSAGE: &str =
    "This tool needs more access. Sign out in Settings > MCP servers, then sign in again.";
pub const MCP_PROCESS_FAILED_MESSAGE: &str = "The server had a problem.";

#[derive(Clone, Debug)]
pub struct McpAddress {
    pub url: tauri::Url,
    pub text: String,
    pub display: String,
}

pub fn is_loopback_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    matches!(lower.as_str(), "localhost" | "127.0.0.1" | "[::1]" | "::1")
}

pub fn address_is_local(address: &str) -> bool {
    tauri::Url::parse(address)
        .ok()
        .and_then(|url| url.host_str().map(is_loopback_host))
        .unwrap_or(false)
}

/// The one address check for a server the person typed.
pub fn parse_address(raw: &str) -> Result<McpAddress, AppError> {
    let trimmed = raw.trim();
    let mut url = tauri::Url::parse(trimmed)
        .map_err(|_| AppError::Internal(MCP_HTTPS_MESSAGE.to_string()))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AppError::Internal(MCP_HTTPS_MESSAGE.to_string()));
    }
    let host = url.host_str().unwrap_or("").to_string();
    if host.is_empty() {
        return Err(AppError::Internal(MCP_HTTPS_MESSAGE.to_string()));
    }
    if url.scheme() == "http" && !is_loopback_host(&host) {
        return Err(AppError::Internal(MCP_HTTPS_MESSAGE.to_string()));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::Internal(MCP_USERINFO_MESSAGE.to_string()));
    }
    url.set_fragment(None);
    let text = url.as_str().to_string();
    let mut shown = url.clone();
    shown.set_query(None);
    shown.set_fragment(None);
    Ok(McpAddress {
        url,
        text,
        display: shown.as_str().to_string(),
    })
}

pub fn display_address(address: &str) -> String {
    parse_address(address)
        .map(|parsed| parsed.display)
        .unwrap_or_else(|_| {
            address
                .split(['?', '#'])
                .next()
                .unwrap_or(address)
                .to_string()
        })
}

pub fn same_origin(left: &str, right: &str) -> bool {
    let (Ok(a), Ok(b)) = (tauri::Url::parse(left), tauri::Url::parse(right)) else {
        return false;
    };
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

fn is_tchar(byte: u8) -> bool {
    byte.is_ascii_alphanumeric()
        || matches!(
            byte,
            b'!' | b'#'
                | b'$'
                | b'%'
                | b'&'
                | b'\''
                | b'*'
                | b'+'
                | b'-'
                | b'.'
                | b'^'
                | b'_'
                | b'`'
                | b'|'
                | b'~'
        )
}

fn forbidden_header_message(name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    if lower.starts_with("mcp-") {
        return Some("Grapple sets names starting with Mcp- itself.".to_string());
    }
    let canonical = match lower.as_str() {
        "host" => "Host",
        "content-length" => "Content-Length",
        "content-type" => "Content-Type",
        "accept" => "Accept",
        "connection" => "Connection",
        "transfer-encoding" => "Transfer-Encoding",
        "cookie" => "Cookie",
        "user-agent" => "User-Agent",
        _ => return None,
    };
    Some(format!("Grapple sets {canonical} itself."))
}

pub fn validate_header_name(name: &str) -> Result<(), AppError> {
    if name.is_empty() || !name.bytes().all(is_tchar) {
        return Err(AppError::Internal(
            "That value name isn't a valid header name.".to_string(),
        ));
    }
    if let Some(message) = forbidden_header_message(name) {
        return Err(AppError::Internal(message));
    }
    Ok(())
}

pub fn validate_header_value(value: &str) -> Result<(), AppError> {
    if value.contains(['\n', '\r']) {
        return Err(AppError::Internal(
            "A value can't have a line break.".to_string(),
        ));
    }
    Ok(())
}

pub fn has_authorization_header(values: &BTreeMap<String, String>) -> bool {
    values
        .keys()
        .any(|name| name.eq_ignore_ascii_case("authorization"))
}

/// Saved values become the headers we send, applying the Bearer rule to Authorization.
pub fn saved_headers(values: &BTreeMap<String, String>) -> Result<Vec<(String, String)>, AppError> {
    let mut headers = Vec::new();
    for (name, value) in values {
        validate_header_name(name)?;
        validate_header_value(value)?;
        let value = if name.eq_ignore_ascii_case("authorization")
            && !value.is_empty()
            && !value.contains(' ')
        {
            format!("Bearer {value}")
        } else {
            value.clone()
        };
        headers.push((name.clone(), value));
    }
    Ok(headers)
}

// ---------- Provided (server-supplied) addresses ----------

/// An address a server gave us must be https and public unless the server is on this Mac.
pub fn validate_provided_url(raw: &str, server_is_local: bool) -> Result<tauri::Url, AppError> {
    let mut url = tauri::Url::parse(raw.trim())
        .map_err(|_| AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()));
    }
    let host = url.host_str().unwrap_or("").to_string();
    if host.is_empty() {
        return Err(AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()));
    }
    url.set_fragment(None);
    let loopback = is_loopback_host(&host);
    if loopback {
        if !server_is_local {
            return Err(AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()));
        }
        if !matches!(url.scheme(), "http" | "https") {
            return Err(AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()));
        }
        return Ok(url);
    }
    if url.scheme() != "https" {
        return Err(AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()));
    }
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>()
        && crate::web::is_refused_ip(ip)
    {
        return Err(AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()));
    }
    Ok(url)
}

fn resolve_host(host: &str, port: u16) -> Result<Vec<SocketAddr>, AppError> {
    (host, port)
        .to_socket_addrs()
        .map(|items| items.collect())
        .map_err(|_| AppError::Internal(MCP_NO_CONNECTION_MESSAGE.to_string()))
}

/// Fetch one small JSON document owned by the server, pinned to a checked public address.
pub fn fetch_provided_json(
    raw_url: &str,
    server_is_local: bool,
    timeout_ms: u64,
    max_bytes: usize,
) -> Result<(u16, String), AppError> {
    let url = validate_provided_url(raw_url, server_is_local)?;
    let host = url.host_str().unwrap_or("").to_string();
    let port = url
        .port_or_known_default()
        .ok_or_else(|| AppError::Internal(MCP_NO_CONNECTION_MESSAGE.to_string()))?;
    let addresses = resolve_host(&host, port)?;
    let mut chosen = None;
    for candidate in &addresses {
        if crate::web::is_refused_ip(candidate.ip()) {
            if server_is_local && candidate.ip().is_loopback() {
                chosen = Some(*candidate);
                break;
            }
            return Err(AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()));
        }
        if chosen.is_none() {
            chosen = Some(*candidate);
        }
    }
    let addr = chosen.ok_or_else(|| AppError::Internal(MCP_NO_CONNECTION_MESSAGE.to_string()))?;
    let headers = vec![
        ("accept".to_string(), "application/json".to_string()),
        ("user-agent".to_string(), format!("Grapple/{APP_VERSION}")),
    ];
    let url_text = url.as_str().to_string();
    let response = run_blocking(move || {
        tauri::async_runtime::block_on(send::pinned_http_request(send::PinnedHttp {
            method: "GET",
            url: &url_text,
            host: &host,
            addr,
            headers: &headers,
            body: None,
            timeout_ms,
            max_bytes,
        }))
    })?
    .map_err(|error| AppError::Internal(client_error_text(error, false)))?;
    if (300..400).contains(&response.status) {
        return Err(AppError::Internal(MCP_REDIRECT_MESSAGE.to_string()));
    }
    Ok((
        response.status,
        String::from_utf8_lossy(&response.body).into_owned(),
    ))
}

/// One POST for a token or revocation endpoint, pinned the same way.
pub fn post_provided(
    raw_url: &str,
    server_is_local: bool,
    headers: &[(String, String)],
    body: String,
    timeout_ms: u64,
    max_bytes: usize,
) -> Result<HttpRawResponse, AppError> {
    let url = validate_provided_url(raw_url, server_is_local)?;
    let host = url.host_str().unwrap_or("").to_string();
    let port = url
        .port_or_known_default()
        .ok_or_else(|| AppError::Internal(MCP_NO_CONNECTION_MESSAGE.to_string()))?;
    let addresses = resolve_host(&host, port)?;
    let mut chosen = None;
    for candidate in &addresses {
        if crate::web::is_refused_ip(candidate.ip()) {
            if server_is_local && candidate.ip().is_loopback() {
                chosen = Some(*candidate);
                break;
            }
            return Err(AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()));
        }
        if chosen.is_none() {
            chosen = Some(*candidate);
        }
    }
    let addr = chosen.ok_or_else(|| AppError::Internal(MCP_NO_CONNECTION_MESSAGE.to_string()))?;
    let url_text = url.as_str().to_string();
    let headers = headers.to_vec();
    let response = run_blocking(move || {
        tauri::async_runtime::block_on(send::pinned_http_request(send::PinnedHttp {
            method: "POST",
            url: &url_text,
            host: &host,
            addr,
            headers: &headers,
            body: Some(body),
            timeout_ms,
            max_bytes,
        }))
    })?
    .map_err(|error| AppError::Internal(client_error_text(error, false)))?;
    if (300..400).contains(&response.status) {
        return Err(AppError::Internal(MCP_REDIRECT_MESSAGE.to_string()));
    }
    Ok(response)
}

fn run_blocking<T: Send + 'static, F: FnOnce() -> T + Send + 'static>(
    task: F,
) -> Result<T, AppError> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let value = task();
        let _ = tx.send(value);
    });
    rx.recv()
        .map_err(|_| AppError::Internal(MCP_NO_CONNECTION_MESSAGE.to_string()))
}

// ---------- SSE ----------

#[derive(Default)]
pub struct SseParser {
    buffer: Vec<u8>,
    data_lines: Vec<String>,
}

impl SseParser {
    fn dispatch(&mut self, out: &mut Vec<String>) {
        if self.data_lines.is_empty() {
            return;
        }
        out.push(self.data_lines.join("\n"));
        self.data_lines.clear();
    }

    fn process_line(&mut self, line: &str, out: &mut Vec<String>) {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.is_empty() {
            self.dispatch(out);
            return;
        }
        if line.starts_with(':') {
            return;
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (line, ""),
        };
        if field == "data" {
            self.data_lines.push(value.to_string());
        }
    }

    pub fn feed(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buffer.extend_from_slice(chunk);
        let mut out = Vec::new();
        while let Some(pos) = self.buffer.iter().position(|byte| *byte == b'\n') {
            let line_bytes: Vec<u8> = self.buffer.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line_bytes[..line_bytes.len() - 1]).into_owned();
            self.process_line(&line, &mut out);
        }
        out
    }

    pub fn finish(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        if !self.buffer.is_empty() {
            let bytes = std::mem::take(&mut self.buffer);
            let line = String::from_utf8_lossy(&bytes).into_owned();
            self.process_line(&line, &mut out);
        }
        self.dispatch(&mut out);
        out
    }
}

// ---------- Header value encoding and x-mcp-header ----------

pub fn encode_mcp_header_value(value: &str) -> String {
    let safe_chars = value
        .bytes()
        .all(|byte| byte == b' ' || byte == b'\t' || (0x21..=0x7e).contains(&byte));
    let edge_space = value.starts_with([' ', '\t']) || value.ends_with([' ', '\t']);
    let sentinel = value.starts_with("=?base64?") && value.ends_with("?=");
    if safe_chars && !edge_space && !sentinel {
        return value.to_string();
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(value.as_bytes());
    format!("=?base64?{encoded}?=")
}

#[derive(Clone, Debug)]
struct HeaderAnnotation {
    path: Vec<String>,
    name: String,
    kind: String,
}

const SCHEMA_CHILD_KEYS: [&str; 22] = [
    "items",
    "prefixItems",
    "additionalProperties",
    "patternProperties",
    "contains",
    "propertyNames",
    "oneOf",
    "anyOf",
    "allOf",
    "not",
    "if",
    "then",
    "else",
    "$defs",
    "definitions",
    "dependentSchemas",
    "unevaluatedProperties",
    "unevaluatedItems",
    "dependentRequired",
    "examples",
    "default",
    "const",
];

fn contains_annotation(value: &Value) -> bool {
    match value {
        Value::Object(map) => {
            if map.contains_key("x-mcp-header") {
                return true;
            }
            map.values().any(contains_annotation)
        }
        Value::Array(items) => items.iter().any(contains_annotation),
        _ => false,
    }
}

fn collect_annotations(
    schema: &Value,
    path: Option<Vec<String>>,
    out: &mut Vec<HeaderAnnotation>,
    names: &mut HashSet<String>,
) -> bool {
    let Some(object) = schema.as_object() else {
        return true;
    };
    if let Some(raw_name) = object.get("x-mcp-header") {
        let Some(path) = path.clone() else {
            return false;
        };
        let Some(name) = raw_name.as_str() else {
            return false;
        };
        if name.is_empty() || !name.bytes().all(is_tchar) {
            return false;
        }
        let lower = name.to_ascii_lowercase();
        if !names.insert(lower) {
            return false;
        }
        let Some(kind) = object.get("type").and_then(Value::as_str) else {
            return false;
        };
        if !matches!(kind, "string" | "integer" | "boolean") {
            return false;
        }
        out.push(HeaderAnnotation {
            path,
            name: name.to_string(),
            kind: kind.to_string(),
        });
    }
    if let Some(properties) = object.get("properties").and_then(Value::as_object) {
        for (prop, child) in properties {
            let child_path = path.as_ref().map(|prefix| {
                let mut next = prefix.clone();
                next.push(prop.clone());
                next
            });
            match child_path {
                Some(next) => {
                    if !collect_annotations(child, Some(next), out, names) {
                        return false;
                    }
                }
                None => {
                    if contains_annotation(child) {
                        return false;
                    }
                }
            }
        }
    }
    for key in SCHEMA_CHILD_KEYS {
        if let Some(child) = object.get(key)
            && contains_annotation(child)
        {
            return false;
        }
    }
    true
}

fn header_annotations(schema: &Value) -> Result<Vec<HeaderAnnotation>, String> {
    let Some(root) = schema.as_object() else {
        if contains_annotation(schema) {
            return Err(MCP_PROBLEM_HEADER.to_string());
        }
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    let mut names = HashSet::new();
    if root.contains_key("x-mcp-header") {
        return Err(MCP_PROBLEM_HEADER.to_string());
    }
    if let Some(properties) = root.get("properties").and_then(Value::as_object) {
        for (prop, child) in properties {
            if !collect_annotations(child, Some(vec![prop.clone()]), &mut out, &mut names) {
                return Err(MCP_PROBLEM_HEADER.to_string());
            }
        }
    }
    for key in SCHEMA_CHILD_KEYS {
        if let Some(child) = root.get(key)
            && contains_annotation(child)
        {
            return Err(MCP_PROBLEM_HEADER.to_string());
        }
    }
    Ok(out)
}

/// A tool's header rule problem, or null when the rule can be followed.
pub fn tool_header_problem(input_schema: &Value) -> Option<String> {
    header_annotations(input_schema)
        .err()
        .map(|_| MCP_PROBLEM_HEADER.to_string())
}

fn argument_at<'a>(arguments: &'a Value, path: &[String]) -> Option<&'a Value> {
    let mut current = arguments;
    for part in path {
        current = current.as_object()?.get(part)?;
    }
    Some(current)
}

fn header_value_text(value: &Value, kind: &str) -> Result<String, String> {
    match kind {
        "string" => value
            .as_str()
            .map(ToString::to_string)
            .ok_or_else(|| "The tool input doesn't match its definition.".to_string()),
        "boolean" => value
            .as_bool()
            .map(|flag| if flag { "true" } else { "false" }.to_string())
            .ok_or_else(|| "The tool input doesn't match its definition.".to_string()),
        "integer" => {
            let number = value
                .as_i64()
                .ok_or_else(|| "The tool input doesn't match its definition.".to_string())?;
            const MAX_SAFE: i64 = 9_007_199_254_740_991;
            if !(-MAX_SAFE..=MAX_SAFE).contains(&number) {
                return Err("The tool input doesn't match its definition.".to_string());
            }
            Ok(number.to_string())
        }
        _ => Err(MCP_PROBLEM_HEADER.to_string()),
    }
}

/// Mirrors tool arguments into Mcp-Param-* headers, following x-mcp-header rules.
pub fn extract_tool_headers(
    schema: &Value,
    arguments: &Value,
) -> Result<Vec<(String, String)>, String> {
    let annotations = header_annotations(schema)?;
    let mut headers = Vec::new();
    for annotation in annotations {
        let Some(value) = argument_at(arguments, &annotation.path) else {
            continue;
        };
        if value.is_null() {
            continue;
        }
        let text = header_value_text(value, &annotation.kind)?;
        headers.push((
            format!("Mcp-Param-{}", annotation.name),
            encode_mcp_header_value(&text),
        ));
    }
    Ok(headers)
}

// ---------- Session ----------

#[derive(Clone, Copy, Debug)]
pub struct HttpLimits {
    pub start: Duration,
    pub call: Duration,
    pub delete: Duration,
    pub max_bytes: usize,
}

impl Default for HttpLimits {
    fn default() -> Self {
        Self {
            start: Duration::from_millis(MCP_START_TIMEOUT_MS),
            call: Duration::from_millis(MCP_CALL_TIMEOUT_MS),
            delete: Duration::from_millis(MCP_STOP_WAIT_MS),
            max_bytes: MCP_LINE_MAX_BYTES,
        }
    }
}

#[derive(Clone, Debug)]
enum Mode {
    Modern,
    Legacy {
        version: String,
        session_id: Option<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HttpErrorKind {
    Unauthorized,
    InsufficientScope,
    Redirect,
    Stopped,
    Timeout,
    Closed,
    TooLarge,
    Network,
    Message,
}

#[derive(Clone, Debug)]
pub struct HttpError {
    pub kind: HttpErrorKind,
    pub message: String,
    pub status: Option<u16>,
    pub challenge: Option<String>,
}

impl HttpError {
    pub fn message(kind: HttpErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            status: None,
            challenge: None,
        }
    }

    pub fn plain(message: impl Into<String>) -> Self {
        Self::message(HttpErrorKind::Message, message)
    }
}

fn header_value(headers: &[(String, String)], name: &str) -> Option<String> {
    headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.clone())
}

fn all_header_values(headers: &[(String, String)], name: &str) -> Vec<String> {
    headers
        .iter()
        .filter(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.clone())
        .collect()
}

pub fn client_error_text(error: HttpClientError, after_head: bool) -> String {
    if after_head {
        return match error {
            HttpClientError::Timeout => MCP_TIMEOUT_MESSAGE.to_string(),
            HttpClientError::TooLarge => MCP_TOO_LARGE_MESSAGE.to_string(),
            HttpClientError::Cancelled => "Stopped.".to_string(),
            _ => MCP_CONNECTION_CLOSED_MESSAGE.to_string(),
        };
    }
    match error {
        HttpClientError::Timeout => MCP_TIMEOUT_MESSAGE.to_string(),
        HttpClientError::Connect | HttpClientError::Other(_) => {
            MCP_NO_CONNECTION_MESSAGE.to_string()
        }
        HttpClientError::Certificate => MCP_BAD_CERTIFICATE_MESSAGE.to_string(),
        HttpClientError::Closed => MCP_CONNECTION_CLOSED_MESSAGE.to_string(),
        HttpClientError::TooLarge => MCP_TOO_LARGE_MESSAGE.to_string(),
        HttpClientError::Cancelled => "Stopped.".to_string(),
    }
}

fn client_error(error: HttpClientError, after_head: bool) -> HttpError {
    let text = client_error_text(error.clone(), after_head);
    let kind = match error {
        HttpClientError::Timeout => HttpErrorKind::Timeout,
        HttpClientError::TooLarge => HttpErrorKind::TooLarge,
        HttpClientError::Cancelled => HttpErrorKind::Stopped,
        HttpClientError::Closed => HttpErrorKind::Closed,
        _ if after_head => HttpErrorKind::Closed,
        _ => HttpErrorKind::Network,
    };
    HttpError::message(kind, text)
}

fn context_headers(saved: &[(String, String)], bearer: Option<&str>) -> Vec<(String, String)> {
    let mut headers = vec![
        ("content-type".to_string(), "application/json".to_string()),
        (
            "accept".to_string(),
            "application/json, text/event-stream".to_string(),
        ),
    ];
    let has_auth = saved
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case("authorization"));
    headers.extend(saved.iter().cloned());
    if !has_auth
        && let Some(token) = bearer
        && !token.is_empty()
    {
        headers.push(("authorization".to_string(), format!("Bearer {token}")));
    }
    headers
}

fn modern_meta() -> Value {
    json!({
        "io.modelcontextprotocol/protocolVersion": MCP_VERSION,
        "io.modelcontextprotocol/clientInfo": { "name": "Grapple", "version": APP_VERSION },
        "io.modelcontextprotocol/clientCapabilities": {}
    })
}

fn add_modern_meta(params: Value) -> Value {
    let mut object = params.as_object().cloned().unwrap_or_default();
    object.insert("_meta".to_string(), modern_meta());
    Value::Object(object)
}

#[derive(Clone, Debug)]
pub struct ToolReply {
    pub content: Value,
    pub structured_content: Option<Value>,
    pub is_error: bool,
}

struct ModeRpc<'a> {
    mode: &'a Mode,
    method: &'a str,
    params: Value,
    tool_name: Option<&'a str>,
    tool_schema: Option<&'a Value>,
    tool_arguments: Option<&'a Value>,
    bearer: Option<&'a str>,
    timeout: Duration,
    cancel: Option<&'a AtomicBool>,
    limits: &'a HttpLimits,
}

struct RpcRequest<'a> {
    body: Value,
    expected_id: Option<u64>,
    headers: Vec<(String, String)>,
    bearer: Option<&'a str>,
    timeout: Duration,
    cancel: Option<&'a AtomicBool>,
    legacy: Option<(String, Option<String>)>,
    limits: &'a HttpLimits,
}

pub struct HttpSession {
    address: String,
    saved_headers: Vec<(String, String)>,
    mode: Mutex<Option<Mode>>,
    handshake_lock: Mutex<()>,
    next_id: AtomicU64,
    last_bearer: Mutex<Option<String>>,
}

impl HttpSession {
    pub fn new(address: &str, values: &BTreeMap<String, String>) -> Result<Self, AppError> {
        let parsed = parse_address(address)?;
        let headers = saved_headers(values)?;
        Ok(Self {
            address: parsed.text,
            saved_headers: headers,
            mode: Mutex::new(None),
            handshake_lock: Mutex::new(()),
            next_id: AtomicU64::new(1),
            last_bearer: Mutex::new(None),
        })
    }

    pub fn address(&self) -> &str {
        &self.address
    }

    fn next_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::SeqCst)
    }

    fn remember_bearer(&self, bearer: Option<&str>) {
        if let Ok(mut slot) = self.last_bearer.lock() {
            *slot = bearer.map(ToString::to_string);
        }
    }

    fn request_headers(
        &self,
        mode: &Mode,
        method: &str,
        tool_name: Option<&str>,
        tool_schema: Option<&Value>,
        bearer: Option<&str>,
    ) -> Result<Vec<(String, String)>, HttpError> {
        let mut headers = context_headers(&self.saved_headers, bearer);
        match mode {
            Mode::Modern => {
                headers.push(("MCP-Protocol-Version".to_string(), MCP_VERSION.to_string()));
                headers.push(("Mcp-Method".to_string(), method.to_string()));
                let _ = (tool_name, tool_schema);
                if method == "tools/call"
                    && let Some(name) = tool_name
                {
                    headers.push(("Mcp-Name".to_string(), encode_mcp_header_value(name)));
                }
            }
            Mode::Legacy {
                version,
                session_id,
            } => {
                headers.push(("MCP-Protocol-Version".to_string(), version.clone()));
                if let Some(id) = session_id {
                    headers.push(("Mcp-Session-Id".to_string(), id.clone()));
                }
            }
        }
        Ok(headers)
    }

    fn modern_call_headers(
        &self,
        tool_name: &str,
        schema: Option<&Value>,
        arguments: &Value,
        bearer: Option<&str>,
    ) -> Result<Vec<(String, String)>, HttpError> {
        let mut headers = context_headers(&self.saved_headers, bearer);
        headers.push(("MCP-Protocol-Version".to_string(), MCP_VERSION.to_string()));
        headers.push(("Mcp-Method".to_string(), "tools/call".to_string()));
        headers.push(("Mcp-Name".to_string(), encode_mcp_header_value(tool_name)));
        if let Some(schema) = schema {
            match extract_tool_headers(schema, arguments) {
                Ok(extra) => headers.extend(extra),
                Err(message) => return Err(HttpError::plain(message)),
            }
        }
        Ok(headers)
    }

    fn start_stream(
        &self,
        method: &str,
        headers: &[(String, String)],
        body: String,
        timeout: Duration,
        limits: &HttpLimits,
    ) -> Result<HttpStream, HttpError> {
        let timeout_ms = timeout.as_millis().max(1).min(u128::from(u64::MAX)) as u64;
        send::start_http_request(
            method,
            &self.address,
            headers,
            Some(body.into_bytes()),
            timeout_ms,
            limits.max_bytes,
        )
        .map_err(|error| client_error(error, false))
    }

    fn abort_and_notify(
        &self,
        stream: &HttpStream,
        legacy: Option<&(String, Option<String>)>,
        request_id: u64,
        reason: &str,
        bearer: Option<&str>,
    ) {
        if let Some((version, session_id)) = legacy {
            let body = json!({
                "jsonrpc": "2.0",
                "method": "notifications/cancelled",
                "params": { "requestId": request_id, "reason": reason }
            })
            .to_string();
            let mut headers = context_headers(&self.saved_headers, bearer);
            headers.push(("MCP-Protocol-Version".to_string(), version.clone()));
            if let Some(id) = session_id {
                headers.push(("Mcp-Session-Id".to_string(), id.clone()));
            }
            // Start the notification before dropping the connection, don't wait for its answer.
            if let Ok(notification) = self.start_stream(
                "POST",
                &headers,
                body,
                Duration::from_millis(2_000),
                &HttpLimits::default(),
            ) {
                drop(notification);
            }
        }
        stream.abort();
    }

    fn post_ignore(
        &self,
        legacy: &(String, Option<String>),
        body: String,
        bearer: Option<&str>,
        timeout: Duration,
    ) {
        let mut headers = context_headers(&self.saved_headers, bearer);
        headers.push(("MCP-Protocol-Version".to_string(), legacy.0.clone()));
        if let Some(id) = &legacy.1 {
            headers.push(("Mcp-Session-Id".to_string(), id.clone()));
        }
        let timeout_ms = timeout.as_millis().max(1).min(u128::from(u64::MAX)) as u64;
        if let Ok(stream) = send::start_http_request(
            "POST",
            &self.address,
            &headers,
            Some(body.into_bytes()),
            timeout_ms,
            MCP_LINE_MAX_BYTES,
        ) {
            drop(stream);
        }
    }

    fn legacy_reply_body(method: &str, id: &Value) -> Value {
        if method == "ping" {
            json!({ "jsonrpc": "2.0", "id": id, "result": {} })
        } else {
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": "Method not found" }
            })
        }
    }

    fn handle_rpc_message(
        &self,
        value: &Value,
        expected_id: u64,
        legacy: Option<&(String, Option<String>)>,
        bearer: Option<&str>,
        timeout: Duration,
    ) -> Option<Result<RpcOutcome, ()>> {
        if let Some(array) = value.as_array() {
            for item in array {
                if let Some(outcome) =
                    self.handle_rpc_message(item, expected_id, legacy, bearer, timeout)
                {
                    return Some(outcome);
                }
            }
            return None;
        }
        let object = value.as_object()?;
        if let Some(method) = object.get("method").and_then(Value::as_str) {
            if let Some(id) = object.get("id").filter(|id| !id.is_null())
                && let Some((version, session_id)) = legacy
            {
                let reply = Self::legacy_reply_body(method, id);
                self.post_ignore(
                    &(version.clone(), session_id.clone()),
                    reply.to_string(),
                    bearer,
                    timeout,
                );
            }
            return None;
        }
        if let Some(id) = object.get("id") {
            let matches = id.as_u64() == Some(expected_id)
                || id.as_str().and_then(|text| text.parse::<u64>().ok()) == Some(expected_id);
            if !matches {
                return None;
            }
            if let Some(error) = object.get("error") {
                let code = error.get("code").and_then(Value::as_i64);
                let message = error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("The server returned an error.")
                    .to_string();
                let data = error.get("data").cloned();
                return Some(Ok(RpcOutcome::RpcError {
                    code,
                    message,
                    data,
                }));
            }
            return Some(Ok(RpcOutcome::Success {
                result: object.get("result").cloned().unwrap_or(Value::Null),
                headers: Vec::new(),
            }));
        }
        None
    }

    fn rpc_request(&self, call: RpcRequest) -> RpcOutcome {
        let RpcRequest {
            body,
            expected_id,
            headers,
            bearer,
            timeout,
            cancel,
            legacy,
            limits,
        } = call;
        let timeout = timeout.max(Duration::from_millis(1));
        let deadline = Instant::now() + timeout;
        let stream = match self.start_stream("POST", &headers, body.to_string(), timeout, limits) {
            Ok(stream) => stream,
            Err(error) => return RpcOutcome::Failure(error),
        };
        let mut head: Option<(u16, Vec<(String, String)>)> = None;
        let mut body_bytes: Vec<u8> = Vec::new();
        let mut sse: Option<SseParser> = None;
        let legacy_pair = legacy.as_ref().map(|(v, s)| (v.clone(), s.clone()));
        loop {
            if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
                if let Some(id) = expected_id {
                    self.abort_and_notify(
                        &stream,
                        legacy_pair.as_ref(),
                        id,
                        "Stopped by the person.",
                        bearer,
                    );
                } else {
                    stream.abort();
                }
                return RpcOutcome::Failure(HttpError::message(HttpErrorKind::Stopped, "Stopped."));
            }
            let now = Instant::now();
            if now >= deadline {
                if let Some(id) = expected_id {
                    self.abort_and_notify(&stream, legacy_pair.as_ref(), id, "Timed out.", bearer);
                } else {
                    stream.abort();
                }
                return RpcOutcome::Failure(HttpError::message(
                    HttpErrorKind::Timeout,
                    MCP_TIMEOUT_MESSAGE,
                ));
            }
            let remaining = deadline.saturating_duration_since(now);
            let wait = remaining.min(Duration::from_millis(25));
            match stream.recv_timeout(wait) {
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    stream.abort();
                    return RpcOutcome::Failure(client_error(
                        HttpClientError::Closed,
                        head.is_some(),
                    ));
                }
                Ok(HttpStreamEvent::Error(error)) => {
                    let after_head = head.is_some();
                    stream.abort();
                    return RpcOutcome::Failure(client_error(error, after_head));
                }
                Ok(HttpStreamEvent::Head {
                    status,
                    headers: response_headers,
                }) => {
                    if (300..400).contains(&status) {
                        stream.abort();
                        return RpcOutcome::Failure(HttpError::message(
                            HttpErrorKind::Redirect,
                            MCP_REDIRECT_MESSAGE,
                        ));
                    }
                    let content_type = header_value(&response_headers, "content-type")
                        .unwrap_or_default()
                        .to_ascii_lowercase();
                    if (200..300).contains(&status) && content_type.starts_with("text/event-stream")
                    {
                        sse = Some(SseParser::default());
                    }
                    head = Some((status, response_headers));
                }
                Ok(HttpStreamEvent::Chunk(bytes)) => {
                    let Some((status, _)) = &head else {
                        continue;
                    };
                    if !(200..300).contains(status) {
                        body_bytes.extend_from_slice(&bytes);
                        continue;
                    }
                    if let Some(parser) = sse.as_mut() {
                        for data in parser.feed(&bytes) {
                            if let Ok(value) = serde_json::from_str::<Value>(&data)
                                && let Some(Some(outcome)) = expected_id.map(|id| {
                                    self.handle_rpc_message(
                                        &value,
                                        id,
                                        legacy_pair.as_ref(),
                                        bearer,
                                        remaining,
                                    )
                                })
                                && let Ok(mut outcome) = outcome
                            {
                                if let RpcOutcome::Success {
                                    headers: response_headers,
                                    ..
                                } = &mut outcome
                                    && let Some((_, response_head)) = &head
                                {
                                    *response_headers = response_head.clone();
                                }
                                stream.abort();
                                return outcome;
                            }
                        }
                    } else {
                        body_bytes.extend_from_slice(&bytes);
                    }
                }
                Ok(HttpStreamEvent::End) => {
                    let Some((status, headers)) = head.clone() else {
                        return RpcOutcome::Failure(client_error(
                            HttpClientError::Other("closed".to_string()),
                            false,
                        ));
                    };
                    if !(200..300).contains(&status) {
                        return RpcOutcome::Status {
                            status,
                            headers,
                            body: String::from_utf8_lossy(&body_bytes).into_owned(),
                        };
                    }
                    if status == 202 {
                        return RpcOutcome::Success {
                            result: Value::Null,
                            headers,
                        };
                    }
                    let Some(expected_id) = expected_id else {
                        return RpcOutcome::Success {
                            result: Value::Null,
                            headers,
                        };
                    };
                    if let Some(parser) = sse.as_mut() {
                        for data in parser.finish() {
                            if let Ok(value) = serde_json::from_str::<Value>(&data)
                                && let Some(Ok(mut outcome)) = self.handle_rpc_message(
                                    &value,
                                    expected_id,
                                    legacy_pair.as_ref(),
                                    bearer,
                                    Duration::from_secs(5),
                                )
                            {
                                if let RpcOutcome::Success {
                                    headers: response_headers,
                                    ..
                                } = &mut outcome
                                {
                                    *response_headers = headers.clone();
                                }
                                return outcome;
                            }
                        }
                        return RpcOutcome::Failure(HttpError::message(
                            HttpErrorKind::Closed,
                            MCP_CONNECTION_CLOSED_MESSAGE,
                        ));
                    }
                    let text = String::from_utf8_lossy(&body_bytes).into_owned();
                    if let Ok(value) = serde_json::from_str::<Value>(&text) {
                        if let Some(Ok(mut outcome)) = self.handle_rpc_message(
                            &value,
                            expected_id,
                            legacy_pair.as_ref(),
                            bearer,
                            Duration::from_secs(5),
                        ) {
                            if let RpcOutcome::Success {
                                headers: response_headers,
                                ..
                            } = &mut outcome
                            {
                                *response_headers = headers.clone();
                            }
                            return outcome;
                        }
                        // The answer may be a batch or an unrelated message.
                        return RpcOutcome::Failure(HttpError::message(
                            HttpErrorKind::Message,
                            "The server answered with something Grapple can't read.",
                        ));
                    }
                    // Some servers send SSE without the right content type.
                    let mut parser = SseParser::default();
                    let mut messages = parser.feed(&body_bytes);
                    messages.extend(parser.finish());
                    for data in messages {
                        if let Ok(value) = serde_json::from_str::<Value>(&data)
                            && let Some(Ok(outcome)) = self.handle_rpc_message(
                                &value,
                                expected_id,
                                legacy_pair.as_ref(),
                                bearer,
                                Duration::from_secs(5),
                            )
                        {
                            return outcome;
                        }
                    }
                    return RpcOutcome::Failure(HttpError::message(
                        HttpErrorKind::Closed,
                        MCP_CONNECTION_CLOSED_MESSAGE,
                    ));
                }
            }
        }
    }

    fn legacy_initialize(
        &self,
        proposed_version: &str,
        bearer: Option<&str>,
        cancel: Option<&AtomicBool>,
        limits: &HttpLimits,
    ) -> Result<(), HttpError> {
        let id = self.next_id();
        let headers = context_headers(&self.saved_headers, bearer);
        let body = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "initialize",
            "params": {
                "protocolVersion": proposed_version,
                "capabilities": {},
                "clientInfo": { "name": "Grapple", "version": APP_VERSION }
            }
        });
        match self.rpc_request(RpcRequest {
            body,
            expected_id: Some(id),
            headers,
            bearer,
            timeout: limits.start,
            cancel,
            legacy: None,
            limits,
        }) {
            RpcOutcome::Success { result, headers } => {
                let version = result
                    .get("protocolVersion")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if !crate::mcp::MCP_LEGACY_ACCEPTED.contains(&version) {
                    return Err(HttpError::plain(MCP_UNKNOWN_VERSION_MESSAGE));
                }
                let session_id = header_value(&headers, "mcp-session-id");
                let legacy = (version.to_string(), session_id.clone());
                {
                    let mut mode = self
                        .mode
                        .lock()
                        .map_err(|_| HttpError::plain("The server connection is unavailable."))?;
                    *mode = Some(Mode::Legacy {
                        version: version.to_string(),
                        session_id,
                    });
                }
                let notification = json!({
                    "jsonrpc": "2.0",
                    "method": "notifications/initialized",
                    "params": {}
                });
                let mut notify_headers = context_headers(&self.saved_headers, bearer);
                notify_headers.push(("MCP-Protocol-Version".to_string(), legacy.0.clone()));
                if let Some(session) = &legacy.1 {
                    notify_headers.push(("Mcp-Session-Id".to_string(), session.clone()));
                }
                // A notification has no id: send it and wait only for a 2xx.
                self.post_notification(
                    notification,
                    notify_headers,
                    bearer,
                    limits.start,
                    cancel,
                    limits,
                )?;
                Ok(())
            }
            RpcOutcome::Status {
                status: 400 | 404 | 405,
                ..
            } => Err(HttpError::plain(MCP_OLD_TRANSPORT_MESSAGE)),
            RpcOutcome::Status {
                status: status @ (401 | 403),
                headers,
                ..
            } => {
                let challenge = all_header_values(&headers, "www-authenticate").join(", ");
                Err(HttpError {
                    kind: HttpErrorKind::Unauthorized,
                    message: String::new(),
                    status: Some(status),
                    challenge: if challenge.is_empty() {
                        None
                    } else {
                        Some(challenge)
                    },
                })
            }
            RpcOutcome::Status { status, .. } if status >= 500 => Err(HttpError::plain(format!(
                "{MCP_PROCESS_FAILED_MESSAGE} HTTP {status}."
            ))),
            RpcOutcome::Status { status, .. } => Err(HttpError::plain(format!(
                "The server refused the request (HTTP {status})."
            ))),
            RpcOutcome::RpcError { message, .. } => Err(HttpError::plain(format!(
                "The server refused to start: {message}"
            ))),
            RpcOutcome::Failure(error) => Err(error),
        }
    }

    fn post_notification(
        &self,
        body: Value,
        headers: Vec<(String, String)>,
        bearer: Option<&str>,
        timeout: Duration,
        cancel: Option<&AtomicBool>,
        limits: &HttpLimits,
    ) -> Result<(), HttpError> {
        let outcome = self.rpc_request(RpcRequest {
            body,
            expected_id: None,
            headers,
            bearer,
            timeout,
            cancel,
            legacy: None,
            limits,
        });
        match outcome {
            RpcOutcome::Success { .. } => Ok(()),
            RpcOutcome::Status { status, .. } if (200..300).contains(&status) => Ok(()),
            RpcOutcome::Status { status, .. } => Err(HttpError::plain(format!(
                "The server refused the request (HTTP {status})."
            ))),
            RpcOutcome::RpcError { message, .. } => Err(HttpError::plain(message)),
            RpcOutcome::Failure(error) => Err(error),
        }
    }

    pub fn connect(
        &self,
        bearer: Option<&str>,
        cancel: Option<&AtomicBool>,
        limits: &HttpLimits,
    ) -> Result<(), HttpError> {
        self.remember_bearer(bearer);
        let id = self.next_id();
        let mut headers = context_headers(&self.saved_headers, bearer);
        headers.push(("MCP-Protocol-Version".to_string(), MCP_VERSION.to_string()));
        headers.push(("Mcp-Method".to_string(), "server/discover".to_string()));
        let body = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "server/discover",
            "params": add_modern_meta(json!({}))
        });
        let outcome = self.rpc_request(RpcRequest {
            body,
            expected_id: Some(id),
            headers,
            bearer,
            timeout: limits.start,
            cancel,
            legacy: None,
            limits,
        });
        match outcome {
            RpcOutcome::Success { .. } => {
                self.set_mode(Mode::Modern)?;
                Ok(())
            }
            RpcOutcome::Failure(error) => Err(error),
            RpcOutcome::RpcError {
                code,
                message,
                data,
            } => self.handle_discover_rpc(code, message, data, bearer, cancel, limits),
            RpcOutcome::Status {
                status,
                headers,
                body,
            } => {
                if matches!(status, 401 | 403) {
                    let challenge = all_header_values(&headers, "www-authenticate").join(", ");
                    return Err(HttpError {
                        kind: HttpErrorKind::Unauthorized,
                        message: String::new(),
                        status: Some(status),
                        challenge: if challenge.is_empty() {
                            None
                        } else {
                            Some(challenge)
                        },
                    });
                }
                if status >= 500 {
                    return Err(HttpError::plain(format!(
                        "{MCP_PROCESS_FAILED_MESSAGE} HTTP {status}."
                    )));
                }
                if (400..500).contains(&status) {
                    if let Ok(value) = serde_json::from_str::<Value>(&body)
                        && let Some(error) = value.get("error")
                    {
                        let code = error.get("code").and_then(Value::as_i64);
                        let message = error
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let data = error.get("data").cloned();
                        if matches!(code, Some(-32022) | Some(-32020) | Some(-32021)) {
                            return self
                                .handle_discover_rpc(code, message, data, bearer, cancel, limits);
                        }
                    }
                    return self.legacy_initialize(
                        crate::mcp::MCP_LEGACY_VERSION,
                        bearer,
                        cancel,
                        limits,
                    );
                }
                Err(HttpError::plain(format!(
                    "The server refused the request (HTTP {status})."
                )))
            }
        }
    }

    fn handle_discover_rpc(
        &self,
        code: Option<i64>,
        message: String,
        data: Option<Value>,
        bearer: Option<&str>,
        cancel: Option<&AtomicBool>,
        limits: &HttpLimits,
    ) -> Result<(), HttpError> {
        if code == Some(-32022) {
            let versions: Vec<String> = data
                .as_ref()
                .and_then(|data| data.get("supported"))
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(ToString::to_string)
                        .collect()
                })
                .unwrap_or_default();
            if versions.iter().any(|value| value == MCP_VERSION) {
                self.set_mode(Mode::Modern)?;
                return Ok(());
            }
            if let Some(chosen) = crate::mcp::MCP_LEGACY_ACCEPTED
                .iter()
                .find(|known| versions.iter().any(|value| value == *known))
            {
                return self.legacy_initialize(chosen, bearer, cancel, limits);
            }
            return Err(HttpError::plain(MCP_UNKNOWN_VERSION_MESSAGE));
        }
        if matches!(code, Some(-32020) | Some(-32021)) {
            return Err(HttpError::plain(message));
        }
        self.legacy_initialize(crate::mcp::MCP_LEGACY_VERSION, bearer, cancel, limits)
    }

    fn set_mode(&self, mode: Mode) -> Result<(), HttpError> {
        let mut slot = self
            .mode
            .lock()
            .map_err(|_| HttpError::plain("The server connection is unavailable."))?;
        *slot = Some(mode);
        Ok(())
    }

    fn current_mode(&self) -> Result<Mode, HttpError> {
        let slot = self
            .mode
            .lock()
            .map_err(|_| HttpError::plain("The server connection is unavailable."))?;
        slot.clone()
            .ok_or_else(|| HttpError::plain("The server connection is unavailable."))
    }

    fn map_status_failure(status: u16, headers: &[(String, String)], body: &str) -> HttpError {
        if status == 401 {
            let challenge = all_header_values(headers, "www-authenticate").join(", ");
            return HttpError {
                kind: HttpErrorKind::Unauthorized,
                message: String::new(),
                status: Some(status),
                challenge: if challenge.is_empty() {
                    None
                } else {
                    Some(challenge)
                },
            };
        }
        if status == 403 {
            let challenge = all_header_values(headers, "www-authenticate").join(", ");
            let lower = challenge.to_ascii_lowercase();
            if lower.contains("insufficient_scope") {
                return HttpError {
                    kind: HttpErrorKind::InsufficientScope,
                    message: crate::mcp_http::MCP_MORE_ACCESS_MESSAGE.to_string(),
                    status: Some(status),
                    challenge: if challenge.is_empty() {
                        None
                    } else {
                        Some(challenge)
                    },
                };
            }
            if let Ok(value) = serde_json::from_str::<Value>(body)
                && let Some(message) = value
                    .get("error")
                    .and_then(|error| error.get("message"))
                    .and_then(Value::as_str)
            {
                return HttpError::plain(message.to_string());
            }
            return HttpError::plain(format!("The server refused the request (HTTP {status})."));
        }
        if let Ok(value) = serde_json::from_str::<Value>(body)
            && let Some(message) = value
                .get("error")
                .and_then(|error| error.get("message"))
                .and_then(Value::as_str)
        {
            return HttpError::plain(message.to_string());
        }
        if status >= 500 {
            return HttpError::plain(format!("{MCP_PROCESS_FAILED_MESSAGE} HTTP {status}."));
        }
        HttpError::plain(format!("The server refused the request (HTTP {status})."))
    }

    fn rpc_with_mode(&self, call: ModeRpc) -> Result<Value, HttpError> {
        let ModeRpc {
            mode,
            method,
            params,
            tool_name,
            tool_schema,
            tool_arguments,
            bearer,
            timeout,
            cancel,
            limits,
        } = call;
        self.remember_bearer(bearer);
        let mut attempts = 0;
        let mut active_mode = mode.clone();
        loop {
            attempts += 1;
            let legacy_pair = match &active_mode {
                Mode::Legacy {
                    version,
                    session_id,
                } => Some((version.clone(), session_id.clone())),
                Mode::Modern => None,
            };
            let id = self.next_id();
            let (headers, params) = match &active_mode {
                Mode::Modern => {
                    let headers = if method == "tools/call" {
                        let name = tool_name.unwrap_or("");
                        self.modern_call_headers(
                            name,
                            tool_schema,
                            tool_arguments.unwrap_or(&Value::Null),
                            bearer,
                        )?
                    } else {
                        self.request_headers(&active_mode, method, None, None, bearer)?
                    };
                    (headers, add_modern_meta(params.clone()))
                }
                Mode::Legacy { .. } => {
                    let headers = self.request_headers(&active_mode, method, None, None, bearer)?;
                    (headers, params.clone())
                }
            };
            let body = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": method,
                "params": params
            });
            let outcome = self.rpc_request(RpcRequest {
                body,
                expected_id: Some(id),
                headers,
                bearer,
                timeout,
                cancel,
                legacy: legacy_pair,
                limits,
            });
            match outcome {
                RpcOutcome::Success { result, .. } => return Ok(result),
                RpcOutcome::RpcError { message, .. } => {
                    return Err(HttpError::plain(message));
                }
                RpcOutcome::Failure(error) => return Err(error),
                RpcOutcome::Status {
                    status,
                    headers,
                    body,
                } => {
                    if status == 404
                        && matches!(
                            &active_mode,
                            Mode::Legacy {
                                session_id: Some(_),
                                ..
                            }
                        )
                        && attempts == 1
                    {
                        let old = match &active_mode {
                            Mode::Legacy { session_id, .. } => session_id.clone(),
                            _ => None,
                        };
                        self.rehandshake_legacy(old, bearer, cancel, limits)?;
                        active_mode = self.current_mode()?;
                        continue;
                    }
                    return Err(Self::map_status_failure(status, &headers, &body));
                }
            }
        }
    }

    fn rehandshake_legacy(
        &self,
        old_session: Option<String>,
        bearer: Option<&str>,
        cancel: Option<&AtomicBool>,
        limits: &HttpLimits,
    ) -> Result<(), HttpError> {
        let _guard = self
            .handshake_lock
            .lock()
            .map_err(|_| HttpError::plain("The server connection is unavailable."))?;
        let mode = self.current_mode()?;
        if let Mode::Legacy {
            session_id: Some(current),
            ..
        } = &mode
            && old_session.as_deref() == Some(current.as_str())
        {
            let version = match &mode {
                Mode::Legacy { version, .. } => version.clone(),
                _ => crate::mcp::MCP_LEGACY_VERSION.to_string(),
            };
            self.legacy_initialize(&version, bearer, cancel, limits)?;
        }
        Ok(())
    }

    pub fn list_tools(
        &self,
        bearer: Option<&str>,
        cancel: Option<&AtomicBool>,
        limits: &HttpLimits,
    ) -> Result<Vec<McpToolDef>, HttpError> {
        let deadline = Instant::now() + limits.start;
        let mut tools: Vec<McpToolDef> = Vec::new();
        let mut cursor: Option<String> = None;
        let mut page = 0usize;
        while page < MCP_LIST_MAX_PAGES && tools.len() < MCP_LIST_MAX_TOOLS {
            let params = match &cursor {
                Some(cursor) => json!({ "cursor": cursor }),
                None => json!({}),
            };
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(HttpError::message(
                    HttpErrorKind::Timeout,
                    MCP_TIMEOUT_MESSAGE,
                ));
            }
            let mode = self.current_mode()?;
            let result = self.rpc_with_mode(ModeRpc {
                mode: &mode,
                method: "tools/list",
                params,
                tool_name: None,
                tool_schema: None,
                tool_arguments: None,
                bearer,
                timeout: remaining,
                cancel,
                limits,
            })?;
            let Some(array) = result.get("tools").and_then(Value::as_array) else {
                return Ok(tools);
            };
            for item in array {
                if tools.len() >= MCP_LIST_MAX_TOOLS {
                    break;
                }
                let Some(name) = item.get("name").and_then(Value::as_str) else {
                    continue;
                };
                if name.is_empty() {
                    continue;
                }
                let description = item
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let input_schema = item
                    .get("inputSchema")
                    .cloned()
                    .unwrap_or_else(|| json!({ "type": "object" }));
                tools.push(McpToolDef {
                    name: name.to_string(),
                    description,
                    input_schema,
                });
            }
            let next = result
                .get("nextCursor")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .map(ToString::to_string);
            cursor = next;
            page += 1;
            if cursor.is_none() {
                break;
            }
        }
        Ok(tools)
    }

    pub fn call_tool(
        &self,
        name: &str,
        arguments: &Value,
        input_schema: Option<&Value>,
        bearer: Option<&str>,
        cancel: &AtomicBool,
        limits: &HttpLimits,
    ) -> Result<ToolReply, HttpError> {
        let mode = self.current_mode()?;
        let result = self.rpc_with_mode(ModeRpc {
            mode: &mode,
            method: "tools/call",
            params: json!({ "name": name, "arguments": arguments }),
            tool_name: Some(name),
            tool_schema: input_schema,
            tool_arguments: Some(arguments),
            bearer,
            timeout: limits.call,
            cancel: Some(cancel),
            limits,
        })?;
        if result.get("resultType").and_then(Value::as_str) == Some("input_required") {
            return Err(HttpError::plain(
                "This tool asked for something Grapple can't give it yet.",
            ));
        }
        let content = match result.get("content") {
            Some(Value::Array(items)) => Value::Array(items.clone()),
            _ => json!([]),
        };
        Ok(ToolReply {
            content,
            structured_content: result.get("structuredContent").cloned(),
            is_error: result
                .get("isError")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        })
    }

    pub fn probe_challenge(&self, limits: &HttpLimits) -> Result<Option<String>, HttpError> {
        if let Err(error) = self.connect(None, None, limits) {
            if error.kind == HttpErrorKind::Unauthorized {
                return Ok(Some(error.challenge.unwrap_or_default()));
            }
            return Err(error);
        }
        match self.list_tools(None, None, limits) {
            Ok(_) => Ok(None),
            Err(error) if error.kind == HttpErrorKind::Unauthorized => {
                Ok(Some(error.challenge.unwrap_or_default()))
            }
            Err(error) => Err(error),
        }
    }

    pub fn shutdown(&self, limits: &HttpLimits) {
        let Ok(mode) = self.current_mode() else {
            return;
        };
        let Mode::Legacy {
            version,
            session_id: Some(session_id),
        } = mode
        else {
            return;
        };
        let bearer = self.last_bearer.lock().ok().and_then(|slot| slot.clone());
        let mut headers = context_headers(&self.saved_headers, bearer.as_deref());
        headers.push(("MCP-Protocol-Version".to_string(), version));
        headers.push(("Mcp-Session-Id".to_string(), session_id));
        let timeout_ms = limits.delete.as_millis().max(1).min(u128::from(u64::MAX)) as u64;
        if let Ok(stream) = send::start_http_request(
            "DELETE",
            &self.address,
            &headers,
            None,
            timeout_ms,
            limits.max_bytes,
        ) {
            let deadline = Instant::now() + limits.delete;
            while Instant::now() < deadline {
                match stream.recv_timeout(Duration::from_millis(25)) {
                    Ok(HttpStreamEvent::End) | Ok(HttpStreamEvent::Error(_)) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    _ => {}
                }
            }
            stream.abort();
        }
    }
}

enum RpcOutcome {
    Success {
        result: Value,
        headers: Vec<(String, String)>,
    },
    Status {
        status: u16,
        headers: Vec<(String, String)>,
        body: String,
    },
    RpcError {
        code: Option<i64>,
        message: String,
        data: Option<Value>,
    },
    Failure(HttpError),
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::Arc;
    use std::sync::atomic::AtomicUsize;

    #[derive(Clone, Debug)]
    struct Seen {
        headers: Vec<(String, String)>,
        body: String,
    }

    impl Seen {
        fn header(&self, name: &str) -> Option<String> {
            self.headers
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.clone())
        }

        fn json(&self) -> Value {
            serde_json::from_str(&self.body).unwrap_or(Value::Null)
        }
    }

    struct TestServer {
        origin: String,
        port: u16,
        seen: Arc<Mutex<Vec<Seen>>>,
        stop: Arc<AtomicBool>,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl Drop for TestServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Ok(mut stream) = std::net::TcpStream::connect(("127.0.0.1", self.port)) {
                let _ = stream.write_all(b"\r\n\r\n");
            }
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }

    fn read_http(stream: &mut TcpStream) -> Option<Seen> {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 1024];
        loop {
            match stream.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    buffer.extend_from_slice(&chunk[..read]);
                    if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                        break;
                    }
                }
            }
        }
        if buffer.is_empty() {
            return None;
        }
        let text = String::from_utf8_lossy(&buffer).into_owned();
        let (head, rest) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
        let mut lines = head.split("\r\n");
        let request_line = lines.next().unwrap_or("");
        let mut parts = request_line.split_whitespace();
        let _method = parts.next();
        let _path = parts.next();
        let mut headers = Vec::new();
        for line in lines {
            if let Some((name, value)) = line.split_once(':') {
                headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
            }
        }
        let length = headers
            .iter()
            .find(|(name, _)| name == "content-length")
            .and_then(|(_, value)| value.parse::<usize>().ok())
            .unwrap_or(0);
        let mut body_bytes = rest.as_bytes().to_vec();
        while body_bytes.len() < length {
            match stream.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => body_bytes.extend_from_slice(&chunk[..read]),
            }
        }
        let body =
            String::from_utf8_lossy(&body_bytes[..body_bytes.len().min(length.max(rest.len()))])
                .trim_end_matches('\r')
                .to_string();
        Some(Seen { headers, body })
    }

    fn start_server<F>(handler: F) -> TestServer
    where
        F: Fn(Seen, TcpStream) + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind server");
        let port = listener.local_addr().expect("addr").port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen_for_loop = Arc::clone(&seen);
        let stop = Arc::new(AtomicBool::new(false));
        let stop_for_loop = Arc::clone(&stop);
        let handle = std::thread::spawn(move || {
            while !stop_for_loop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let Some(request) = read_http(&mut stream) else {
                            continue;
                        };
                        seen_for_loop.lock().expect("seen").push(request.clone());
                        let outcome =
                            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                handler(request, stream);
                            }));
                        let _ = outcome;
                    }
                    Err(_) => {
                        std::thread::sleep(Duration::from_millis(2));
                    }
                }
            }
        });
        TestServer {
            origin: format!("http://127.0.0.1:{port}"),
            port,
            seen,
            stop,
            handle: Some(handle),
        }
    }

    fn respond(stream: &mut TcpStream, status: u16, headers: &[(&str, &str)], body: &str) {
        let reason = match status {
            200 => "OK",
            202 => "Accepted",
            302 => "Found",
            400 => "Bad Request",
            401 => "Unauthorized",
            403 => "Forbidden",
            404 => "Not Found",
            405 => "Method Not Allowed",
            500 => "Internal Server Error",
            _ => "Status",
        };
        let mut text = format!("HTTP/1.1 {status} {reason}\r\n");
        for (name, value) in headers {
            text.push_str(&format!("{name}: {value}\r\n"));
        }
        text.push_str(&format!(
            "Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        ));
        let _ = stream.write_all(text.as_bytes());
        let _ = stream.flush();
    }

    fn respond_json(stream: &mut TcpStream, status: u16, body: String) {
        respond(
            stream,
            status,
            &[("Content-Type", "application/json")],
            &body,
        );
    }

    fn respond_sse(stream: &mut TcpStream, body: &str) {
        respond(stream, 200, &[("Content-Type", "text/event-stream")], body);
    }

    fn ok_reply(request: &Seen, result: Value) -> String {
        let id = request.json().get("id").cloned().unwrap_or(Value::Null);
        json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string()
    }

    fn discover_result() -> Value {
        json!({
            "resultType": "complete",
            "supportedVersions": [MCP_VERSION],
            "capabilities": { "tools": {} },
            "_meta": { "io.modelcontextprotocol/serverInfo": { "name": "Fake", "version": "1" } }
        })
    }

    fn fast_limits() -> HttpLimits {
        HttpLimits {
            start: Duration::from_secs(5),
            call: Duration::from_secs(5),
            delete: Duration::from_millis(200),
            max_bytes: 1024 * 1024,
        }
    }

    fn standard_handler(request: Seen, mut stream: TcpStream) {
        let body = request.json();
        match body.get("method").and_then(Value::as_str).unwrap_or("") {
            "server/discover" => {
                respond_json(&mut stream, 200, ok_reply(&request, discover_result()))
            }
            "tools/list" => respond_json(
                &mut stream,
                200,
                ok_reply(
                    &request,
                    json!({ "tools": [
                        { "name": "search", "description": "Finds.", "inputSchema": { "type": "object" } }
                    ] }),
                ),
            ),
            "tools/call" => respond_json(
                &mut stream,
                200,
                ok_reply(
                    &request,
                    json!({ "content": [{ "type": "text", "text": "ok" }], "isError": false }),
                ),
            ),
            _ => respond(&mut stream, 202, &[], ""),
        }
    }

    #[test]
    fn stage87_protocol_current_server_json_headers_meta_and_tools() {
        let server = start_server(standard_handler);
        let address = format!("{}/mcp", server.origin);
        let session = HttpSession::new(&address, &BTreeMap::new()).expect("session");
        let limits = fast_limits();
        session.connect(None, None, &limits).expect("connect");
        let tools = session.list_tools(None, None, &limits).expect("list");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "search");
        let schema = json!({
            "type": "object",
            "properties": {
                "region": { "type": "string", "x-mcp-header": "Region" },
                "count": { "type": "integer", "x-mcp-header": "Count" },
                "flag": { "type": "boolean", "x-mcp-header": "Flag" },
                "nested": { "type": "object", "properties": {
                    "id": { "type": "string", "x-mcp-header": "Nested-Id" }
                } },
                "skip": { "type": "string" }
            }
        });
        let arguments = json!({
            "region": "us-west1",
            "count": 42,
            "flag": true,
            "nested": { "id": "n/1" },
            "skip": "x"
        });
        let reply = session
            .call_tool(
                "my tool/é",
                &arguments,
                Some(&schema),
                None,
                &AtomicBool::new(false),
                &limits,
            )
            .expect("call");
        assert_eq!(reply.content[0]["text"], "ok");

        let seen = server.seen.lock().expect("seen").clone();
        let discover = seen
            .iter()
            .find(|item| item.json()["method"] == "server/discover")
            .expect("discover");
        assert_eq!(
            discover.header("content-type").as_deref(),
            Some("application/json")
        );
        assert!(discover.header("accept").as_deref().is_some_and(|value| {
            value.contains("application/json") && value.contains("text/event-stream")
        }));
        assert!(
            discover
                .header("user-agent")
                .as_deref()
                .is_some_and(|value| value.starts_with("Grapple/"))
        );
        assert_eq!(
            discover.header("MCP-Protocol-Version").as_deref(),
            Some(MCP_VERSION)
        );
        assert_eq!(
            discover.header("Mcp-Method").as_deref(),
            Some("server/discover")
        );
        assert!(discover.header("cookie").is_none());
        let meta = &discover.json()["params"]["_meta"];
        assert_eq!(meta["io.modelcontextprotocol/protocolVersion"], MCP_VERSION);
        assert_eq!(
            meta["io.modelcontextprotocol/clientInfo"]["name"],
            "Grapple"
        );
        assert_eq!(
            meta["io.modelcontextprotocol/clientCapabilities"],
            json!({})
        );

        let list = seen
            .iter()
            .find(|item| item.json()["method"] == "tools/list")
            .expect("list");
        assert_eq!(list.header("Mcp-Method").as_deref(), Some("tools/list"));
        assert_eq!(
            list.json()["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"],
            MCP_VERSION
        );

        let call = seen
            .iter()
            .find(|item| item.json()["method"] == "tools/call")
            .expect("call");
        assert_eq!(call.header("Mcp-Method").as_deref(), Some("tools/call"));
        let expected_name = encode_mcp_header_value("my tool/é");
        assert!(expected_name.starts_with("=?base64?"));
        assert_eq!(
            call.header("Mcp-Name").as_deref(),
            Some(expected_name.as_str())
        );
        assert_eq!(call.header("Mcp-Param-Region").as_deref(), Some("us-west1"));
        assert_eq!(call.header("Mcp-Param-Count").as_deref(), Some("42"));
        assert_eq!(call.header("Mcp-Param-Flag").as_deref(), Some("true"));
        assert_eq!(call.header("Mcp-Param-Nested-Id").as_deref(), Some("n/1"));
        assert_eq!(call.json()["params"]["arguments"]["region"], "us-west1");
        assert_eq!(
            call.json()["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"],
            MCP_VERSION
        );
    }

    #[test]
    fn stage87_protocol_sse_split_comments_streaming_limit_and_redirect() {
        let mut parser = SseParser::default();
        let raw = b": comment\r\nevent: message\r\ndata: {\"jsonrpc\":\"2.0\",\r\ndata: \"id\":1,\"result\":{\"ok\":true}}\r\n\r\ndata: second\r\n\r\n";
        let mut messages = Vec::new();
        for byte in raw {
            messages.extend(parser.feed(&[*byte]));
        }
        messages.extend(parser.finish());
        assert_eq!(messages.len(), 2);
        let parsed: Value = serde_json::from_str(&messages[0]).expect("joined data lines");
        assert_eq!(parsed["result"]["ok"], true);
        assert!(messages[0].contains('\n'));

        let server = start_server(|request, mut stream| {
            let body = request.json();
            match body.get("method").and_then(Value::as_str).unwrap_or("") {
                "server/discover" => {
                    respond_json(&mut stream, 200, ok_reply(&request, discover_result()))
                }
                "tools/list" => respond_json(
                    &mut stream,
                    200,
                    ok_reply(
                        &request,
                        json!({ "tools": [
                        { "name": "search", "description": "Finds.", "inputSchema": { "type": "object" } }
                    ] }),
                    ),
                ),
                "tools/call" => {
                    let id = body.get("id").cloned().unwrap_or(Value::Null);
                    let text = format!(
                        ": keep-alive\ndata: {{\"jsonrpc\":\"2.0\",\ndata: \"id\":{id},\"result\":{{\"content\":[{{\"type\":\"text\",\"text\":\"from sse\"}}]}}}}\n\n"
                    );
                    respond_sse(&mut stream, &text);
                }
                _ => respond(&mut stream, 202, &[], ""),
            }
        });
        let address = format!("{}/mcp", server.origin);
        let session = HttpSession::new(&address, &BTreeMap::new()).expect("session");
        let limits = fast_limits();
        session.connect(None, None, &limits).expect("connect");
        session.list_tools(None, None, &limits).expect("list");
        let reply = session
            .call_tool(
                "search",
                &json!({}),
                Some(&json!({ "type": "object" })),
                None,
                &AtomicBool::new(false),
                &limits,
            )
            .expect("call");
        assert_eq!(reply.content[0]["text"], "from sse");

        let small = HttpLimits {
            max_bytes: 64,
            ..limits
        };
        let big_server = start_server(|request, mut stream| {
            let body = request.json();
            match body.get("method").and_then(Value::as_str).unwrap_or("") {
                "server/discover" => {
                    respond_json(&mut stream, 200, ok_reply(&request, discover_result()))
                }
                "tools/call" => {
                    let text = "x".repeat(500);
                    respond_json(
                        &mut stream,
                        200,
                        ok_reply(
                            &request,
                            json!({ "content": [{ "type": "text", "text": text }] }),
                        ),
                    );
                }
                _ => respond(&mut stream, 202, &[], ""),
            }
        });
        let big_address = format!("{}/mcp", big_server.origin);
        let big_session = HttpSession::new(&big_address, &BTreeMap::new()).expect("big session");
        big_session
            .connect(None, None, &limits)
            .expect("connect big");
        let error = big_session
            .call_tool(
                "search",
                &json!({}),
                None,
                None,
                &AtomicBool::new(false),
                &small,
            )
            .expect_err("too large");
        assert_eq!(error.kind, HttpErrorKind::TooLarge);
        assert_eq!(error.message, MCP_TOO_LARGE_MESSAGE);

        let redirect_server = start_server(|_request, mut stream| {
            respond(&mut stream, 302, &[("Location", "/somewhere-else")], "");
        });
        let redirect_address = format!("{}/mcp", redirect_server.origin);
        let redirect_session =
            HttpSession::new(&redirect_address, &BTreeMap::new()).expect("session");
        let error = redirect_session
            .connect(None, None, &limits)
            .expect_err("redirect");
        assert_eq!(error.kind, HttpErrorKind::Redirect);
        assert_eq!(error.message, MCP_REDIRECT_MESSAGE);
        assert_eq!(redirect_server.seen.lock().expect("seen").len(), 1);
    }

    #[test]
    fn stage87_protocol_legacy_initialize_session_ping_requests_and_lost_session() {
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_handler = Arc::clone(&calls);
        let server = start_server(move |request, mut stream| {
            let body = request.json();
            let method = body.get("method").and_then(Value::as_str).unwrap_or("");
            match method {
                "server/discover" => respond(&mut stream, 404, &[], ""),
                "initialize" => {
                    let version = body["params"]["protocolVersion"]
                        .as_str()
                        .unwrap_or("2025-11-25")
                        .to_string();
                    let result = ok_reply(
                        &request,
                        json!({
                            "protocolVersion": version,
                            "capabilities": { "tools": {} },
                            "serverInfo": { "name": "Old", "version": "1" }
                        }),
                    );
                    respond(
                        &mut stream,
                        200,
                        &[
                            ("Content-Type", "application/json"),
                            ("Mcp-Session-Id", "sess-1"),
                        ],
                        &result,
                    );
                }
                "notifications/initialized" => respond(&mut stream, 202, &[], ""),
                "tools/list" => {
                    let id = body.get("id").cloned().unwrap_or(Value::Null);
                    let sse = format!(
                        "data: {{\"jsonrpc\":\"2.0\",\"id\":\"srv-ping\",\"method\":\"ping\"}}\n\ndata: {{\"jsonrpc\":\"2.0\",\"id\":\"srv-unknown\",\"method\":\"roots/list\"}}\n\ndata: {{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{{\"tools\":[{{\"name\":\"search\",\"description\":\"Finds.\",\"inputSchema\":{{\"type\":\"object\"}}}}]}}}}\n\n"
                    );
                    respond_sse(&mut stream, &sse);
                }
                "tools/call" => {
                    let count = calls_handler.fetch_add(1, Ordering::SeqCst);
                    if count == 0 {
                        respond(&mut stream, 404, &[], "");
                    } else {
                        let body = format!(
                            "data: {}\n\n",
                            ok_reply(
                                &request,
                                json!({ "content": [{ "type": "text", "text": "found" }] }),
                            )
                        );
                        respond_sse(&mut stream, &body);
                    }
                }
                _ => respond(&mut stream, 202, &[], ""),
            }
        });
        let address = format!("{}/mcp", server.origin);
        let session = HttpSession::new(&address, &BTreeMap::new()).expect("session");
        let limits = fast_limits();
        session
            .connect(None, None, &limits)
            .expect("connect legacy");
        let tools = session
            .list_tools(None, None, &limits)
            .expect("list legacy");
        assert_eq!(tools[0].name, "search");
        let reply = session
            .call_tool(
                "search",
                &json!({}),
                None,
                None,
                &AtomicBool::new(false),
                &limits,
            )
            .expect("call after lost session");
        assert_eq!(reply.content[0]["text"], "found");
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        let seen = server.seen.lock().expect("seen").clone();
        let initializes: Vec<&Seen> = seen
            .iter()
            .filter(|item| item.json()["method"] == "initialize")
            .collect();
        assert_eq!(initializes.len(), 2, "session 404 re-handshakes");
        assert!(initializes[0].header("MCP-Protocol-Version").is_none());
        assert!(initializes[0].header("Mcp-Session-Id").is_none());
        let initialized: Vec<&Seen> = seen
            .iter()
            .filter(|item| item.json()["method"] == "notifications/initialized")
            .collect();
        assert_eq!(initialized.len(), 2);
        assert_eq!(
            initialized[0].header("MCP-Protocol-Version").as_deref(),
            Some("2025-11-25")
        );
        assert_eq!(
            initialized[0].header("Mcp-Session-Id").as_deref(),
            Some("sess-1")
        );
        let list = seen
            .iter()
            .find(|item| item.json()["method"] == "tools/list")
            .expect("list");
        assert_eq!(
            list.header("MCP-Protocol-Version").as_deref(),
            Some("2025-11-25")
        );
        assert_eq!(list.header("Mcp-Session-Id").as_deref(), Some("sess-1"));
        let ping_reply = seen
            .iter()
            .find(|item| item.json().get("id") == Some(&json!("srv-ping")))
            .expect("ping reply");
        assert_eq!(ping_reply.json()["result"], json!({}));
        assert_eq!(
            ping_reply.header("Mcp-Session-Id").as_deref(),
            Some("sess-1")
        );
        let unknown_reply = seen
            .iter()
            .find(|item| item.json().get("id") == Some(&json!("srv-unknown")))
            .expect("unknown reply");
        assert_eq!(unknown_reply.json()["error"]["code"], json!(-32601));
        let tool_posts: Vec<&Seen> = seen
            .iter()
            .filter(|item| item.json()["method"] == "tools/call")
            .collect();
        assert_eq!(tool_posts.len(), 2, "only the safe lost-session repeat");
    }

    #[test]
    fn stage87_protocol_current_never_answers_server_requests_and_drop_is_once() {
        let server = start_server(|request, mut stream| {
            let body = request.json();
            match body.get("method").and_then(Value::as_str).unwrap_or("") {
                "server/discover" => {
                    respond_json(&mut stream, 200, ok_reply(&request, discover_result()))
                }
                "tools/list" => {
                    respond_json(&mut stream, 200, ok_reply(&request, json!({ "tools": [] })))
                }
                "tools/call" => {
                    let id = body.get("id").cloned().unwrap_or(Value::Null);
                    let sse = format!(
                        "data: {{\"jsonrpc\":\"2.0\",\"id\":\"srv-1\",\"method\":\"ping\"}}\n\ndata: {{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{{\"content\":[]}}}}\n\n"
                    );
                    respond_sse(&mut stream, &sse);
                }
                _ => respond(&mut stream, 202, &[], ""),
            }
        });
        let address = format!("{}/mcp", server.origin);
        let session = HttpSession::new(&address, &BTreeMap::new()).expect("session");
        let limits = fast_limits();
        session.connect(None, None, &limits).expect("connect");
        session.list_tools(None, None, &limits).expect("list");
        session
            .call_tool(
                "search",
                &json!({}),
                None,
                None,
                &AtomicBool::new(false),
                &limits,
            )
            .expect("call");
        let seen = server.seen.lock().expect("seen").clone();
        assert!(
            !seen
                .iter()
                .any(|item| item.json().get("id") == Some(&json!("srv-1")))
        );

        let dropped = start_server(|request, mut stream| {
            let body = request.json();
            match body.get("method").and_then(Value::as_str).unwrap_or("") {
                "server/discover" => {
                    respond_json(&mut stream, 200, ok_reply(&request, discover_result()))
                }
                "tools/list" => {
                    respond_json(&mut stream, 200, ok_reply(&request, json!({ "tools": [] })))
                }
                "tools/call" => {
                    let _ = stream.write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n: open\ndata: {\"partial\":",
                    );
                    let _ = stream.flush();
                }
                _ => respond(&mut stream, 202, &[], ""),
            }
        });
        let dropped_address = format!("{}/mcp", dropped.origin);
        let dropped_session =
            HttpSession::new(&dropped_address, &BTreeMap::new()).expect("session");
        dropped_session
            .connect(None, None, &limits)
            .expect("connect");
        dropped_session
            .list_tools(None, None, &limits)
            .expect("list");
        let error = dropped_session
            .call_tool(
                "search",
                &json!({}),
                None,
                None,
                &AtomicBool::new(false),
                &limits,
            )
            .expect_err("dropped");
        assert_eq!(error.kind, HttpErrorKind::Closed);
        assert_eq!(error.message, MCP_CONNECTION_CLOSED_MESSAGE);
        let calls = dropped
            .seen
            .lock()
            .expect("seen")
            .iter()
            .filter(|item| item.json()["method"] == "tools/call")
            .count();
        assert_eq!(calls, 1, "never repeats a tool call");
    }

    #[test]
    fn stage87_protocol_stop_modern_drops_and_legacy_sends_cancelled() {
        // Modern
        let modern = start_server(|request, mut stream| {
            let body = request.json();
            match body.get("method").and_then(Value::as_str).unwrap_or("") {
                "server/discover" => {
                    respond_json(&mut stream, 200, ok_reply(&request, discover_result()))
                }
                "tools/list" => {
                    respond_json(&mut stream, 200, ok_reply(&request, json!({ "tools": [] })))
                }
                "tools/call" => {
                    let _ = stream.write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n: open\n",
                    );
                    let _ = stream.flush();
                    std::thread::sleep(Duration::from_millis(300));
                }
                _ => respond(&mut stream, 202, &[], ""),
            }
        });
        let modern_address = format!("{}/mcp", modern.origin);
        let modern_session =
            Arc::new(HttpSession::new(&modern_address, &BTreeMap::new()).expect("session"));
        let limits = fast_limits();
        modern_session
            .connect(None, None, &limits)
            .expect("connect");
        modern_session
            .list_tools(None, None, &limits)
            .expect("list");
        let cancel = Arc::new(AtomicBool::new(false));
        let session_for_call = Arc::clone(&modern_session);
        let cancel_for_call = Arc::clone(&cancel);
        let call_thread = std::thread::spawn(move || {
            session_for_call.call_tool("search", &json!({}), None, None, &cancel_for_call, &limits)
        });
        std::thread::sleep(Duration::from_millis(50));
        cancel.store(true, Ordering::SeqCst);
        let error = call_thread.join().expect("join").expect_err("stopped");
        assert_eq!(error.kind, HttpErrorKind::Stopped);
        assert_eq!(error.message, "Stopped.");
        let modern_seen = modern.seen.lock().expect("seen").clone();
        assert!(
            !modern_seen
                .iter()
                .any(|item| item.body.contains("notifications/cancelled"))
        );

        // Legacy
        let (started_tx, started_rx) = mpsc::channel();
        let (cancel_tx, cancel_rx) = mpsc::channel();
        let legacy = start_server(move |request, mut stream| {
            let body = request.json();
            let method = body.get("method").and_then(Value::as_str).unwrap_or("");
            if method == "notifications/cancelled" {
                let _ = cancel_tx.send(request.body.clone());
                respond(&mut stream, 202, &[], "");
                return;
            }
            match method {
                "server/discover" => respond(&mut stream, 404, &[], ""),
                "initialize" => {
                    let result = ok_reply(
                        &request,
                        json!({ "protocolVersion": "2025-11-25", "capabilities": {} }),
                    );
                    respond(
                        &mut stream,
                        200,
                        &[
                            ("Content-Type", "application/json"),
                            ("Mcp-Session-Id", "s1"),
                        ],
                        &result,
                    );
                }
                "notifications/initialized" => respond(&mut stream, 202, &[], ""),
                "tools/list" => {
                    respond_json(&mut stream, 200, ok_reply(&request, json!({ "tools": [] })))
                }
                "tools/call" => {
                    let _ = started_tx.send(());
                    let _ = stream.write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n: open\n",
                    );
                    let _ = stream.flush();
                    std::thread::sleep(Duration::from_millis(500));
                }
                _ => respond(&mut stream, 202, &[], ""),
            }
        });
        let legacy_address = format!("{}/mcp", legacy.origin);
        let legacy_session =
            Arc::new(HttpSession::new(&legacy_address, &BTreeMap::new()).expect("session"));
        legacy_session
            .connect(None, None, &limits)
            .expect("connect");
        legacy_session
            .list_tools(None, None, &limits)
            .expect("list");
        let cancel = Arc::new(AtomicBool::new(false));
        let session_for_call = Arc::clone(&legacy_session);
        let cancel_for_call = Arc::clone(&cancel);
        let call_thread = std::thread::spawn(move || {
            session_for_call.call_tool("search", &json!({}), None, None, &cancel_for_call, &limits)
        });
        started_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("call started");
        cancel.store(true, Ordering::SeqCst);
        let error = call_thread.join().expect("join").expect_err("stopped");
        assert_eq!(error.kind, HttpErrorKind::Stopped);
        let body = cancel_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("legacy cancelled notification");
        let value: Value = serde_json::from_str(&body).expect("cancel json");
        assert_eq!(value["method"], "notifications/cancelled");
        assert!(value["params"]["requestId"].as_u64().is_some());
    }

    #[test]
    fn stage87_protocol_first_contact_cases_and_network_errors() {
        let limits = fast_limits();

        // -32022 with a legacy version falls back with that version.
        let server = start_server(|request, mut stream| {
            let body = request.json();
            match body["method"].as_str() {
                Some("server/discover") => respond_json(
                    &mut stream,
                    200,
                    json!({
                        "jsonrpc": "2.0",
                        "id": body["id"],
                        "error": { "code": -32022, "message": "Unsupported", "data": { "supported": ["2025-11-25"] } }
                    })
                    .to_string(),
                ),
                Some("initialize") => {
                    let result = ok_reply(
                        &request,
                        json!({ "protocolVersion": "2025-11-25", "capabilities": {} }),
                    );
                    respond_json(&mut stream, 200, result);
                }
                _ => respond(&mut stream, 202, &[], ""),
            }
        });
        let session =
            HttpSession::new(&format!("{}/mcp", server.origin), &BTreeMap::new()).expect("session");
        session
            .connect(None, None, &limits)
            .expect("legacy via -32022");
        assert!(
            server
                .seen
                .lock()
                .expect("seen")
                .iter()
                .any(|item| item.json()["method"] == "initialize"
                    && item.json()["params"]["protocolVersion"] == "2025-11-25")
        );

        // -32022 with unknown versions fails plainly.
        for (code, message, supported, expected) in [
            (
                -32022,
                "Unsupported",
                json!([]),
                MCP_UNKNOWN_VERSION_MESSAGE,
            ),
            (-32020, "Header mismatch!", json!(null), "Header mismatch!"),
            (
                -32021,
                "Missing capability",
                json!(null),
                "Missing capability",
            ),
        ] {
            let server = start_server(move |request, mut stream| {
                let body = request.json();
                if body["method"] == "server/discover" {
                    respond_json(
                        &mut stream,
                        200,
                        json!({
                            "jsonrpc": "2.0",
                            "id": body["id"],
                            "error": { "code": code, "message": message, "data": if supported.is_null() { Value::Null } else { json!({ "supported": supported }) } }
                        })
                        .to_string(),
                    );
                } else {
                    respond(&mut stream, 202, &[], "");
                }
            });
            let session = HttpSession::new(&format!("{}/mcp", server.origin), &BTreeMap::new())
                .expect("session");
            let error = session.connect(None, None, &limits).expect_err("fails");
            assert_eq!(error.message, expected);
            assert!(
                !server
                    .seen
                    .lock()
                    .expect("seen")
                    .iter()
                    .any(|item| item.json()["method"] == "initialize")
            );
        }

        // Other JSON-RPC error falls back to legacy.
        let server = start_server(|request, mut stream| {
            let body = request.json();
            match body["method"].as_str() {
                Some("server/discover") => respond_json(
                    &mut stream,
                    200,
                    json!({
                        "jsonrpc": "2.0",
                        "id": body["id"],
                        "error": { "code": -32601, "message": "Method not found" }
                    })
                    .to_string(),
                ),
                Some("initialize") => {
                    let result = ok_reply(
                        &request,
                        json!({ "protocolVersion": "2025-11-25", "capabilities": {} }),
                    );
                    respond_json(&mut stream, 200, result);
                }
                _ => respond(&mut stream, 202, &[], ""),
            }
        });
        let session =
            HttpSession::new(&format!("{}/mcp", server.origin), &BTreeMap::new()).expect("session");
        session
            .connect(None, None, &limits)
            .expect("fallback legacy");

        // Initialize 400/404/405 means the oldest kind, or not MCP.
        for status in [400u16, 404, 405] {
            let server = start_server(move |request, mut stream| {
                let body = request.json();
                if matches!(
                    body["method"].as_str(),
                    Some("server/discover") | Some("initialize")
                ) {
                    respond(&mut stream, status, &[], "");
                } else {
                    respond(&mut stream, 202, &[], "");
                }
            });
            let session = HttpSession::new(&format!("{}/mcp", server.origin), &BTreeMap::new())
                .expect("session");
            let error = session
                .connect(None, None, &limits)
                .expect_err("old transport");
            assert_eq!(error.message, MCP_OLD_TRANSPORT_MESSAGE);
            assert_eq!(
                server
                    .seen
                    .lock()
                    .expect("seen")
                    .iter()
                    .filter(|item| item.json()["method"] == "initialize")
                    .count(),
                1
            );
        }

        // 5xx does not try the older way.
        let server = start_server(|_request, mut stream| {
            respond(&mut stream, 500, &[], "broken");
        });
        let session =
            HttpSession::new(&format!("{}/mcp", server.origin), &BTreeMap::new()).expect("session");
        let error = session.connect(None, None, &limits).expect_err("500");
        assert!(error.message.contains("500"));
        assert_eq!(server.seen.lock().expect("seen").len(), 1);

        // No connection.
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        drop(listener);
        let session = HttpSession::new(&format!("http://127.0.0.1:{port}/mcp"), &BTreeMap::new())
            .expect("session");
        let error = session
            .connect(None, None, &limits)
            .expect_err("no connection");
        assert_eq!(error.message, MCP_NO_CONNECTION_MESSAGE);

        // Bad certificate never offers a way around it.
        let plain = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = plain.local_addr().expect("addr").port();
        let accept = std::thread::spawn(move || {
            let _ = plain.accept();
        });
        let tls_session =
            HttpSession::new(&format!("https://127.0.0.1:{port}/mcp"), &BTreeMap::new())
                .expect("session");
        let error = tls_session
            .connect(None, None, &limits)
            .expect_err("bad certificate");
        let _ = accept.join();
        assert_eq!(error.message, MCP_BAD_CERTIFICATE_MESSAGE);
        assert!(!error.message.to_lowercase().contains("skip"));
    }

    #[test]
    fn stage87_keys_headers_addresses_and_header_rules() {
        let mut values = BTreeMap::new();
        values.insert("Authorization".to_string(), "sk-ant-TEST-0000".to_string());
        values.insert("X-Other".to_string(), "Bearer already".to_string());
        let headers = saved_headers(&values).expect("headers");
        assert_eq!(
            headers
                .iter()
                .find(|(name, _)| name == "Authorization")
                .map(|(_, value)| value.as_str()),
            Some("Bearer sk-ant-TEST-0000")
        );
        let mut typed = BTreeMap::new();
        typed.insert(
            "Authorization".to_string(),
            "Bearer sk-ant-TEST-0000".to_string(),
        );
        let headers = saved_headers(&typed).expect("typed");
        assert_eq!(headers[0].1, "Bearer sk-ant-TEST-0000");

        for name in [
            "Host",
            "content-length",
            "Content-Type",
            "Accept",
            "Connection",
            "Transfer-Encoding",
            "Cookie",
            "User-Agent",
            "Mcp-Name",
            "bad name",
            "bad:name",
            "",
        ] {
            assert!(validate_header_name(name).is_err(), "{name}");
        }
        assert_eq!(
            validate_header_name("Accept")
                .expect_err("accept")
                .message(),
            "Grapple sets Accept itself."
        );
        assert!(validate_header_value("line\nbreak").is_err());
        assert!(validate_header_value("line\rbreak").is_err());
        assert!(validate_header_value("fine").is_ok());

        // Addresses.
        let parsed =
            parse_address("https://mcp.linear.app/mcp?key=sk-ant-TEST-0000#frag").expect("address");
        assert_eq!(
            parsed.text,
            "https://mcp.linear.app/mcp?key=sk-ant-TEST-0000"
        );
        assert_eq!(parsed.display, "https://mcp.linear.app/mcp");
        assert!(parse_address("http://mcp.linear.app/mcp").is_err());
        assert_eq!(
            parse_address("http://mcp.linear.app/mcp")
                .expect_err("http")
                .message(),
            MCP_HTTPS_MESSAGE
        );
        assert!(parse_address("http://localhost:11434/mcp").is_ok());
        assert!(parse_address("http://127.0.0.1:1234/mcp").is_ok());
        assert!(parse_address("http://[::1]:1234/mcp").is_ok());
        assert!(parse_address("https://user:pass@example.com/mcp").is_err());
        assert!(same_origin(
            "https://a.example.com/mcp",
            "https://a.example.com/other?q=1"
        ));
        assert!(!same_origin(
            "https://a.example.com/mcp",
            "http://a.example.com/mcp"
        ));
        assert!(!same_origin(
            "https://a.example.com:8443/mcp",
            "https://a.example.com/mcp"
        ));

        // Server-provided addresses must be https and public unless the server is local.
        assert!(validate_provided_url("http://127.0.0.1:9/meta", false).is_err());
        assert!(validate_provided_url("https://10.0.0.1/meta", false).is_err());
        assert!(validate_provided_url("https://192.168.1.2/meta", false).is_err());
        assert!(validate_provided_url("https://example.com/meta", false).is_ok());
        assert!(validate_provided_url("http://127.0.0.1:9/meta", true).is_ok());

        // Encoding examples from the transport page.
        assert_eq!(encode_mcp_header_value("us-west1"), "us-west1");
        assert_eq!(
            encode_mcp_header_value("Hello, 世界"),
            "=?base64?SGVsbG8sIOS4lueVjA==?="
        );
        assert_eq!(
            encode_mcp_header_value(" padded "),
            "=?base64?IHBhZGRlZCA=?="
        );
        assert_eq!(
            encode_mcp_header_value("line1\nline2"),
            "=?base64?bGluZTEKbGluZTI=?="
        );
        assert_eq!(
            encode_mcp_header_value("=?base64?literal?="),
            "=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?="
        );

        // x-mcp-header rules.
        let valid = json!({
            "type": "object",
            "properties": {
                "region": { "type": "string", "x-mcp-header": "Region" },
                "nested": { "type": "object", "properties": {
                    "count": { "type": "integer", "x-mcp-header": "Count" }
                } }
            }
        });
        assert!(tool_header_problem(&valid).is_none());
        let extracted = extract_tool_headers(
            &valid,
            &json!({ "region": "us-west1", "nested": { "count": 42 } }),
        )
        .expect("extract");
        assert!(extracted.contains(&("Mcp-Param-Region".to_string(), "us-west1".to_string())));
        assert!(extracted.contains(&("Mcp-Param-Count".to_string(), "42".to_string())));
        assert_eq!(extracted.len(), 2);
        assert!(
            extract_tool_headers(&valid, &json!({ "region": null, "nested": {} }))
                .expect("omit")
                .is_empty()
        );
        let invalid_schemas = [
            json!({ "type": "object", "x-mcp-header": "Root" }),
            json!({ "type": "object", "properties": { "a": { "type": "string", "x-mcp-header": "" } } }),
            json!({ "type": "object", "properties": { "a": { "type": "string", "x-mcp-header": "bad name" } } }),
            json!({ "type": "object", "properties": { "a": { "type": "number", "x-mcp-header": "A" } } }),
            json!({ "type": "object", "properties": {
                "a": { "type": "string", "x-mcp-header": "A" },
                "b": { "type": "string", "x-mcp-header": "a" }
            } }),
            json!({ "type": "object", "properties": {
                "list": { "type": "array", "items": { "type": "string", "x-mcp-header": "Item" } }
            } }),
            json!({ "type": "object", "properties": {
                "one": { "oneOf": [{ "type": "string", "x-mcp-header": "One" }] }
            } }),
        ];
        for schema in invalid_schemas {
            assert_eq!(
                tool_header_problem(&schema).as_deref(),
                Some(MCP_PROBLEM_HEADER),
                "{schema}"
            );
            assert_eq!(
                extract_tool_headers(&schema, &json!({})).unwrap_err(),
                MCP_PROBLEM_HEADER
            );
        }
    }

    #[test]
    fn stage87_protocol_unauthorized_and_insufficient_scope_statuses() {
        let limits = fast_limits();
        let server = start_server(|_request, mut stream| {
            respond(
                &mut stream,
                401,
                &[(
                    "WWW-Authenticate",
                    "Bearer resource_metadata=\"https://example.com/meta\", scope=\"mcp:read\"",
                )],
                "",
            );
        });
        let address = format!("{}/mcp", server.origin);
        let session = HttpSession::new(&address, &BTreeMap::new()).expect("session");
        let error = session
            .connect(None, None, &limits)
            .expect_err("unauthorized");
        assert_eq!(error.kind, HttpErrorKind::Unauthorized);
        assert_eq!(error.status, Some(401));
        assert!(error.challenge.unwrap().contains("resource_metadata"));

        let scope_server = start_server(|request, mut stream| {
            let body = request.json();
            match body["method"].as_str() {
                Some("server/discover") => {
                    respond_json(&mut stream, 200, ok_reply(&request, discover_result()))
                }
                Some("tools/list") => {
                    respond_json(&mut stream, 200, ok_reply(&request, json!({ "tools": [] })))
                }
                Some("tools/call") => respond(
                    &mut stream,
                    403,
                    &[(
                        "WWW-Authenticate",
                        "Bearer error=\"insufficient_scope\", scope=\"files:write\"",
                    )],
                    "",
                ),
                _ => respond(&mut stream, 202, &[], ""),
            }
        });
        let session = HttpSession::new(&format!("{}/mcp", scope_server.origin), &BTreeMap::new())
            .expect("session");
        session.connect(None, None, &limits).expect("connect");
        let error = session
            .call_tool(
                "search",
                &json!({}),
                None,
                None,
                &AtomicBool::new(false),
                &limits,
            )
            .expect_err("scope");
        assert_eq!(error.kind, HttpErrorKind::InsufficientScope);
        assert_eq!(error.message, MCP_MORE_ACCESS_MESSAGE);
        assert!(error.challenge.unwrap().contains("files:write"));
    }

    #[test]
    fn stage88_legacy_initialize_and_tools_list_401_become_sign_in_challenges() {
        let challenge = "Bearer resource_metadata=\"https://mcp.example/meta\"";
        let legacy_challenge = challenge.to_string();
        let legacy = start_server(move |request, mut stream| {
            let method = request
                .json()
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            match method.as_str() {
                "server/discover" => respond(&mut stream, 404, &[], ""),
                "initialize" => respond(
                    &mut stream,
                    401,
                    &[("WWW-Authenticate", legacy_challenge.as_str())],
                    "",
                ),
                _ => respond(&mut stream, 200, &[], ""),
            }
        });
        let address = format!("{}/mcp", legacy.origin);
        let limits = fast_limits();
        let session = HttpSession::new(&address, &BTreeMap::new()).expect("session");
        let error = session.connect(None, None, &limits).expect_err("401");
        assert_eq!(error.kind, HttpErrorKind::Unauthorized);
        assert_eq!(error.challenge.as_deref(), Some(challenge));
        let probe = HttpSession::new(&address, &BTreeMap::new()).expect("probe session");
        assert_eq!(
            probe.probe_challenge(&limits).expect("probe"),
            Some(challenge.to_string())
        );

        let list_challenge = "Bearer resource_metadata=\"https://mcp.example/meta2\"";
        let list_challenge_owned = list_challenge.to_string();
        let listed = start_server(move |request, mut stream| {
            let method = request
                .json()
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            match method.as_str() {
                "server/discover" => {
                    respond_json(&mut stream, 200, ok_reply(&request, discover_result()))
                }
                "tools/list" => respond(
                    &mut stream,
                    401,
                    &[("WWW-Authenticate", list_challenge_owned.as_str())],
                    "",
                ),
                _ => respond(&mut stream, 200, &[], ""),
            }
        });
        let list_address = format!("{}/mcp", listed.origin);
        let list_session = HttpSession::new(&list_address, &BTreeMap::new()).expect("session");
        list_session.connect(None, None, &limits).expect("connect");
        let probe = HttpSession::new(&list_address, &BTreeMap::new()).expect("probe session");
        assert_eq!(
            probe.probe_challenge(&limits).expect("probe"),
            Some(list_challenge.to_string())
        );
    }

    #[test]
    fn stage88_a_dropped_connection_before_the_answer_says_connection_closed() {
        let server = start_server(|_request, stream| {
            drop(stream);
        });
        let error = match post_provided(
            &format!("{}/token", server.origin),
            true,
            &[],
            "x=1".to_string(),
            2_000,
            1024,
        ) {
            Err(error) => error,
            Ok(_) => panic!("expected a closed connection"),
        };
        assert_eq!(error.message(), MCP_CONNECTION_CLOSED_MESSAGE);
        assert_eq!(
            client_error_text(HttpClientError::Closed, false),
            MCP_CONNECTION_CLOSED_MESSAGE
        );
    }

    #[test]
    fn stage88_run_blocking_returns_an_error_when_its_thread_stops() {
        let result = run_blocking(|| -> usize { panic!("http task failed") });
        assert!(result.is_err());
        assert_eq!(run_blocking(|| 7usize).expect("value"), 7);
    }

    #[test]
    fn stage88_more_access_message_points_at_settings_sign_out() {
        assert_eq!(
            MCP_MORE_ACCESS_MESSAGE,
            "This tool needs more access. Sign out in Settings > MCP servers, then sign in again."
        );
    }
}
