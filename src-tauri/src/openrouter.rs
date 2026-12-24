use crate::error::AppError;
use crate::keys::{KeyMarker, KeyStore, save_key_in};
use crate::text::{encode_component, percent_decode};
use base64::Engine;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Manager, State};
use tauri_plugin_opener::OpenerExt;

const AUTH_URL: &str = "https://openrouter.ai/auth";
const EXCHANGE_URL: &str = "https://openrouter.ai/api/v1/auth/keys";
const OPENROUTER_BASE: &str = "https://openrouter.ai";
/** Weekly tokens processed: OpenRouter's own popularity ranking. */
const MODELS_PATH: &str = "/api/v1/models?sort=top-weekly";
const KEYS_PAGE_URL: &str = "https://openrouter.ai/settings/keys";

const EXCHANGE_TIMEOUT_MS: u64 = 30_000;
const MODELS_TIMEOUT_MS: u64 = 30_000;
const MODELS_MAX_BYTES: usize = 10 * 1024 * 1024;

const SIGNED_PAGE: &str = "<!doctype html><html><head><meta charset=\"utf-8\"><title>Grapple</title></head><body><p>You're signed in. You can close this tab and go back to Grapple.</p></body></html>";
const CANCELLED_PAGE: &str = "<!doctype html><html><head><meta charset=\"utf-8\"><title>Grapple</title></head><body><p>Sign-in was cancelled.</p></body></html>";

#[derive(Default)]
pub struct SignInState {
    pending: Mutex<Option<Arc<AtomicBool>>>,
}

/*** PKCE ***/

pub fn code_challenge(verifier: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    let digest = hasher.finalize();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest)
}

fn random_token(bytes: usize) -> Result<String, AppError> {
    let mut value = vec![0u8; bytes];
    getrandom::fill(&mut value).map_err(|error| {
        AppError::Internal(format!("Grapple could not make a safe sign-in: {error}"))
    })?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(value))
}

/// The one auth URL. It is the only thing ever handed to the opener for sign-in.
pub fn auth_url(callback_url: &str, challenge: &str, state: &str) -> String {
    format!(
        "{AUTH_URL}?callback_url={}&code_challenge={}&code_challenge_method=S256&key_label=Grapple&state={}",
        encode_component(callback_url),
        encode_component(challenge),
        encode_component(state)
    )
}

/*** The callback ***/

#[derive(Debug, PartialEq, Eq)]
pub enum Callback {
    Code(String),
    WrongState,
    Cancelled,
    Other,
}

fn query_params(query: &str) -> HashMap<String, String> {
    let mut params = HashMap::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        params.insert(percent_decode(name), percent_decode(value));
    }
    params
}

/// The one parser for the browser's callback request line.
pub fn parse_callback(request_line: &str, expected_state: &str) -> Callback {
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if method != "GET" {
        return Callback::Other;
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if path != "/callback" {
        return Callback::Other;
    }

    let params = query_params(query);
    if params.contains_key("error") {
        return Callback::Cancelled;
    }
    let Some(code) = params.get("code").filter(|code| !code.is_empty()) else {
        return Callback::Cancelled;
    };
    match params.get("state") {
        Some(state) if state == expected_state => Callback::Code(code.clone()),
        _ => Callback::WrongState,
    }
}

fn http_page(status: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\ncontent-type: text/html; charset=utf-8\r\ncontent-security-policy: default-src 'none'\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    )
}

fn read_request_line(stream: &mut TcpStream) -> String {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut raw = Vec::new();
    let mut buffer = [0u8; 512];
    loop {
        match stream.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                raw.extend_from_slice(&buffer[..count]);
                if raw.windows(2).any(|window| window == b"\r\n") || raw.contains(&b'\n') {
                    break;
                }
                if raw.len() > 4096 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&raw);
    text.lines().next().unwrap_or("").trim().to_string()
}

fn answer(stream: &mut TcpStream, status: &str, body: &str) {
    let _ = stream.write_all(http_page(status, body).as_bytes());
    let _ = stream.flush();
}

pub struct SignInPlan {
    listeners: Vec<TcpListener>,
    pub verifier: String,
    pub state_expected: String,
    pub auth_url: String,
}

pub fn prepare_sign_in() -> Result<SignInPlan, AppError> {
    let verifier = random_token(32)?;
    let state = random_token(16)?;
    let challenge = code_challenge(&verifier);

    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|error| {
        AppError::Network(format!("Grapple could not listen for the sign-in: {error}"))
    })?;
    listener
        .set_nonblocking(true)
        .map_err(|error| AppError::Internal(error.to_string()))?;
    let port = listener
        .local_addr()
        .map_err(|error| AppError::Network(error.to_string()))?
        .port();

    let mut listeners = vec![listener];
    if let Ok(ipv6) = TcpListener::bind(("::1", port)) {
        let _ = ipv6.set_nonblocking(true);
        listeners.push(ipv6);
    }

    let callback = format!("http://localhost:{port}/callback");
    Ok(SignInPlan {
        listeners,
        auth_url: auth_url(&callback, &challenge, &state),
        verifier,
        state_expected: state,
    })
}

/// Polls the local callback listeners until a code, a denial, a cancel or the deadline.
pub fn wait_for_callback(
    listeners: &[TcpListener],
    expected_state: &str,
    deadline: Instant,
    cancel: &AtomicBool,
) -> Result<String, AppError> {
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(AppError::SignInCancelled);
        }
        if Instant::now() >= deadline {
            return Err(AppError::SignInTimedOut);
        }

        for listener in listeners {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let line = read_request_line(&mut stream);
                    match parse_callback(&line, expected_state) {
                        Callback::Code(code) => {
                            answer(&mut stream, "200 OK", SIGNED_PAGE);
                            return Ok(code);
                        }
                        Callback::Cancelled => {
                            answer(&mut stream, "200 OK", CANCELLED_PAGE);
                            return Err(AppError::SignInDenied);
                        }
                        Callback::WrongState => {
                            answer(&mut stream, "400 Bad Request", CANCELLED_PAGE);
                        }
                        Callback::Other => {
                            answer(&mut stream, "404 Not Found", CANCELLED_PAGE);
                        }
                    }
                }
                Err(ref error) if error.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(_) => {}
            }
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

/*** Exchange ***/

pub async fn exchange_code(
    code: &str,
    verifier: &str,
    exchange_url: &str,
    timeout_ms: u64,
) -> Result<String, AppError> {
    let body = serde_json::json!({
        "code": code,
        "code_verifier": verifier,
        "code_challenge_method": "S256",
    })
    .to_string();
    let (status, text) = crate::send::post_json(exchange_url, &body, timeout_ms).await?;
    if !(200..300).contains(&status) {
        return Err(AppError::SignInFailed { status });
    }
    let parsed: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| AppError::SignInFailed { status })?;
    let key = parsed
        .get("key")
        .and_then(|value| value.as_str())
        .filter(|key| !key.is_empty())
        .ok_or(AppError::SignInFailed { status })?;
    Ok(key.to_string())
}

pub async fn exchange_and_store(
    code: &str,
    verifier: &str,
    exchange_url: &str,
    timeout_ms: u64,
    store: &dyn KeyStore,
    marker: &dyn KeyMarker,
) -> Result<(), AppError> {
    let key = exchange_code(code, verifier, exchange_url, timeout_ms).await?;
    save_key_in(store, marker, "openrouter", &key)
}

/*** Commands ***/

#[tauri::command]
pub async fn openrouter_sign_in(
    app: tauri::AppHandle,
    timeout_ms: u64,
    state: State<'_, Arc<SignInState>>,
    store: State<'_, crate::keys::KeychainStore>,
) -> Result<(), AppError> {
    let plan = prepare_sign_in()?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut pending = state
            .pending
            .lock()
            .map_err(|_| AppError::Internal("The sign-in is unavailable.".to_string()))?;
        *pending = Some(Arc::clone(&cancel));
    }

    app.opener()
        .open_url(&plan.auth_url, None::<&str>)
        .map_err(|error| AppError::Internal(error.to_string()))?;

    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let listeners = plan.listeners;
    let expected = plan.state_expected.clone();
    let task_cancel = Arc::clone(&cancel);
    let waited = tauri::async_runtime::spawn_blocking(move || {
        wait_for_callback(&listeners, &expected, deadline, &task_cancel)
    })
    .await
    .map_err(|error| AppError::Internal(error.to_string()))?;

    let store = store.inner().clone();
    let marker = crate::library::FileKeyMarker::new(app.clone());
    let result = match waited {
        Ok(code) => {
            exchange_and_store(
                &code,
                &plan.verifier,
                EXCHANGE_URL,
                EXCHANGE_TIMEOUT_MS,
                &store,
                &marker,
            )
            .await
        }
        Err(error) => Err(error),
    };

    if let Ok(mut pending) = state.pending.lock() {
        *pending = None;
    }
    if let Some(window) = app.get_window("main") {
        let _ = window.set_focus();
    }
    result
}

#[tauri::command]
pub fn openrouter_sign_in_cancel(state: State<'_, Arc<SignInState>>) -> Result<(), AppError> {
    let pending = state
        .pending
        .lock()
        .map_err(|_| AppError::Internal("The sign-in is unavailable.".to_string()))?;
    if let Some(cancel) = pending.as_ref() {
        cancel.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[tauri::command]
pub fn open_openrouter_keys(app: tauri::AppHandle) -> Result<(), AppError> {
    app.opener()
        .open_url(KEYS_PAGE_URL, None::<&str>)
        .map_err(|error| AppError::Internal(error.to_string()))
}

pub async fn fetch_models(url: &str) -> Result<String, AppError> {
    let (status, body) = crate::send::get_text(url, MODELS_MAX_BYTES, MODELS_TIMEOUT_MS).await?;
    if !(200..300).contains(&status) {
        return Err(AppError::Internal(format!(
            "OpenRouter returned HTTP {status} for its model list."
        )));
    }
    Ok(body)
}

fn models_url(base: &str) -> String {
    format!("{base}{MODELS_PATH}")
}

#[tauri::command]
pub async fn openrouter_models() -> Result<String, AppError> {
    fetch_models(&models_url(OPENROUTER_BASE)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::{MemoryMarker, MemoryStore};
    use std::io::Read;
    use std::thread;

    fn listener_on_free_port() -> TcpListener {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        listener.set_nonblocking(true).expect("nonblocking");
        listener
    }

    fn serve_once(response: String) -> (u16, Arc<Mutex<Vec<u8>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let task_recorded = Arc::clone(&recorded);
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut raw = Vec::new();
                let mut buffer = [0u8; 2048];
                loop {
                    match stream.read(&mut buffer) {
                        Ok(0) => break,
                        Ok(count) => {
                            raw.extend_from_slice(&buffer[..count]);
                            if raw.windows(4).any(|window| window == b"\r\n\r\n") {
                                let head = String::from_utf8_lossy(&raw);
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
                                let split = raw
                                    .windows(4)
                                    .position(|window| window == b"\r\n\r\n")
                                    .unwrap_or(0);
                                if raw.len() >= split + 4 + length {
                                    break;
                                }
                            }
                        }
                        Err(_) => break,
                    }
                }
                *task_recorded.lock().expect("record") = raw;
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
            }
        });
        (port, recorded)
    }

    fn http_json(status: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        )
    }

    fn recorded_headers(raw: &[u8]) -> Vec<(String, String)> {
        let split = raw
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .unwrap_or(raw.len());
        String::from_utf8_lossy(&raw[..split])
            .lines()
            .enumerate()
            .filter(|(index, _)| *index > 0)
            .filter_map(|(_, line)| {
                let (name, value) = line.split_once(':')?;
                Some((name.trim().to_lowercase(), value.trim().to_string()))
            })
            .collect()
    }

    #[test]
    fn the_pkce_challenge_matches_the_brief() {
        assert_eq!(
            code_challenge("grapple-TEST-verifier-0123456789abcdefghijklmnop"),
            "VEf6qtwdqkBkEAA1wN4zUMJL7AcojBjJ-h30VAa1RFM"
        );
    }

    #[test]
    fn the_auth_url_carries_every_parameter_encoded() {
        let url = auth_url(
            "http://localhost:4321/callback",
            "abc_DEF-123",
            "state+value",
        );
        for expected in [
            "callback_url=http%3A%2F%2Flocalhost%3A4321%2Fcallback",
            "code_challenge=abc_DEF-123",
            "code_challenge_method=S256",
            "key_label=Grapple",
            "state=state%2Bvalue",
        ] {
            assert!(url.contains(expected), "missing {expected} in {url}");
        }
        assert!(url.starts_with("https://openrouter.ai/auth?"));
    }

    #[test]
    fn parse_callback_handles_every_case_in_the_brief() {
        assert_eq!(
            parse_callback("GET /callback?code=abc&state=right HTTP/1.1", "right"),
            Callback::Code("abc".to_string())
        );
        assert_eq!(
            parse_callback("GET /callback?code=abc&state=wrong HTTP/1.1", "right"),
            Callback::WrongState
        );
        assert_eq!(
            parse_callback(
                "GET /callback?error=access_denied&state=right HTTP/1.1",
                "right"
            ),
            Callback::Cancelled
        );
        assert_eq!(
            parse_callback("GET /favicon.ico HTTP/1.1", "right"),
            Callback::Other
        );
        assert_eq!(
            parse_callback("POST /callback?code=abc&state=right HTTP/1.1", "right"),
            Callback::Other
        );
        assert_eq!(
            parse_callback("GET /callback?state=right HTTP/1.1", "right"),
            Callback::Cancelled
        );
    }

    #[test]
    fn the_signed_in_page_has_no_scripts() {
        assert!(!SIGNED_PAGE.contains("<script"));
        let page = http_page("200 OK", SIGNED_PAGE);
        assert!(
            page.contains("Content-Security-Policy: default-src 'none'")
                || page.contains("content-security-policy: default-src 'none'")
        );
    }

    #[test]
    fn a_wait_times_out_and_a_cancel_wins() {
        let listener = listener_on_free_port();
        let deadline = Instant::now() + Duration::from_millis(80);
        let cancel = AtomicBool::new(false);
        assert_eq!(
            wait_for_callback(&[listener], "state", deadline, &cancel)
                .map_err(|error| error.kind()),
            Err("sign_in_timed_out")
        );

        let listener = listener_on_free_port();
        let cancel = AtomicBool::new(true);
        assert_eq!(
            wait_for_callback(
                &[listener],
                "state",
                Instant::now() + Duration::from_secs(5),
                &cancel
            )
            .map_err(|error| error.kind()),
            Err("sign_in_cancelled")
        );
    }

    #[test]
    fn a_successful_exchange_stores_the_key() {
        tauri::async_runtime::block_on(async {
            let response = http_json("200 OK", r#"{"key":"sk-or-TEST-0000"}"#);
            let (port, _) = serve_once(response);
            let store = MemoryStore::default();
            let marker = MemoryMarker::default();

            exchange_and_store(
                "the-code",
                "the-verifier",
                &format!("http://127.0.0.1:{port}/api/v1/auth/keys"),
                2000,
                &store,
                &marker,
            )
            .await
            .expect("exchange");

            assert_eq!(
                store.get("openrouter").expect("get"),
                Some("sk-or-TEST-0000".to_string())
            );
            assert!(marker.get("openrouter").expect("marker"));
        });
    }

    #[test]
    fn a_403_is_a_sign_in_failure() {
        tauri::async_runtime::block_on(async {
            let response = http_json("403 Forbidden", r#"{"error":"bad code"}"#);
            let (port, _) = serve_once(response);
            let store = MemoryStore::default();
            let marker = MemoryMarker::default();

            let error = exchange_and_store(
                "the-code",
                "the-verifier",
                &format!("http://127.0.0.1:{port}/api/v1/auth/keys"),
                2000,
                &store,
                &marker,
            )
            .await
            .expect_err("must fail");

            assert_eq!(error.kind(), "sign_in_failed");
            assert_eq!(
                serde_json::to_value(&error).expect("json")["message"],
                "OpenRouter didn't accept the sign-in (status 403). Try again."
            );
        });
    }

    #[test]
    fn a_redirect_is_not_followed() {
        tauri::async_runtime::block_on(async {
            let target = listener_on_free_port();
            let target_port = target.local_addr().expect("addr").port();
            let connected = Arc::new(AtomicBool::new(false));
            let task_connected = Arc::clone(&connected);
            thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_millis(300);
                while Instant::now() < deadline {
                    match target.accept() {
                        Ok(_) => task_connected.store(true, Ordering::SeqCst),
                        Err(ref error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(_) => break,
                    }
                }
            });

            let response = format!(
                "HTTP/1.1 307 Temporary Redirect\r\nlocation: http://127.0.0.1:{target_port}/\r\ncontent-length: 0\r\n\r\n"
            );
            let (port, _) = serve_once(response);
            let error = exchange_code(
                "the-code",
                "the-verifier",
                &format!("http://127.0.0.1:{port}/api/v1/auth/keys"),
                2000,
            )
            .await
            .expect_err("must fail");
            assert_eq!(error.kind(), "sign_in_failed");
            thread::sleep(Duration::from_millis(100));
            assert!(
                !connected.load(Ordering::SeqCst),
                "the redirect was followed to {target_port}"
            );
        });
    }

    #[test]
    fn the_key_never_appears_in_an_error() {
        tauri::async_runtime::block_on(async {
            let secret = "sk-or-TEST-SECRET-9999";
            let response = http_json("200 OK", &format!(r#"{{"not_key":"{secret}"}}"#));
            let (port, _) = serve_once(response);
            let error = exchange_code(
                "the-code",
                "the-verifier",
                &format!("http://127.0.0.1:{port}/api/v1/auth/keys"),
                2000,
            )
            .await
            .expect_err("must fail");
            assert!(!error.to_string().contains(secret));
            assert!(!format!("{error:?}").contains(secret));
        });
    }

    #[test]
    fn models_are_fetched_without_an_authorization_header() {
        tauri::async_runtime::block_on(async {
            let response = http_json("200 OK", r#"{"data":[]}"#);
            let (port, recorded) = serve_once(response);
            let body = fetch_models(&models_url(&format!("http://127.0.0.1:{port}")))
                .await
                .expect("models");
            assert_eq!(body, r#"{"data":[]}"#);
            let raw = recorded.lock().expect("recorded").clone();
            let headers = recorded_headers(&raw);
            assert!(
                !headers
                    .iter()
                    .any(|(name, _)| name.eq_ignore_ascii_case("authorization")),
                "the models list must not carry a key"
            );
        });
    }

    #[test]
    fn the_models_command_asks_for_the_weekly_ranking() {
        tauri::async_runtime::block_on(async {
            let response = http_json("200 OK", r#"{"data":[]}"#);
            let (port, recorded) = serve_once(response);
            fetch_models(&models_url(&format!("http://127.0.0.1:{port}")))
                .await
                .expect("models");
            let raw = recorded.lock().expect("recorded").clone();
            let request_line = String::from_utf8_lossy(&raw)
                .lines()
                .next()
                .unwrap_or("")
                .to_string();
            assert_eq!(
                request_line, "GET /api/v1/models?sort=top-weekly HTTP/1.1",
                "the picker ranks OpenRouter by its weekly ranking"
            );
        });
    }

    #[test]
    fn a_model_list_over_ten_megabytes_is_refused() {
        tauri::async_runtime::block_on(async {
            let response = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 11000000\r\n\r\n{}".to_string();
            let (port, _) = serve_once(response);
            let error = fetch_models(&format!("http://127.0.0.1:{port}/api/v1/models"))
                .await
                .expect_err("must refuse");
            assert_eq!(error.kind(), "internal");
        });
    }
}
