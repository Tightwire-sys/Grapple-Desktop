use crate::error::AppError;
use crate::keys::KeyStore;
use serde::Serialize;
use tauri::State;
use tauri_plugin_opener::OpenerExt;

const LOCAL_TAGS_URL: &str = "http://127.0.0.1:11434/api/tags";
pub const SHOW_URL: &str = "http://127.0.0.1:11434/api/show";
const CLOUD_TAGS_URL: &str = "https://ollama.com/api/tags";
const KEYS_PAGE_URL: &str = "https://ollama.com/settings/keys";
const DOWNLOAD_URL: &str = "https://ollama.com/download";

const LOCAL_PROBE_MS: u64 = 1500;
const CLOUD_TIMEOUT_MS: u64 = 30_000;
const MAX_TAGS_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub struct TagsTarget {
    pub url: &'static str,
    pub timeout_ms: u64,
    pub uses_key: bool,
}

pub fn target_for(target: &str) -> Result<TagsTarget, AppError> {
    match target {
        "local" => Ok(TagsTarget {
            url: LOCAL_TAGS_URL,
            timeout_ms: LOCAL_PROBE_MS,
            uses_key: false,
        }),
        "cloud" => Ok(TagsTarget {
            url: CLOUD_TAGS_URL,
            timeout_ms: CLOUD_TIMEOUT_MS,
            uses_key: true,
        }),
        _ => Err(AppError::Internal("Unknown Ollama target.".to_string())),
    }
}

/// One fixed GET. The key, when there is one, only ever goes in the bearer header.
pub async fn fetch_tags(url: &str, timeout_ms: u64, key: Option<&str>) -> Result<String, AppError> {
    let (status, body) = crate::send::get_text_auth(url, MAX_TAGS_BYTES, timeout_ms, key).await?;
    if !(200..300).contains(&status) {
        // The body may name the problem, but never the key: Rust owns the key.
        return Err(AppError::Internal(format!(
            "Ollama returned HTTP {status} for its model list."
        )));
    }
    Ok(body)
}

async fn list_tags(target: &str, store: &dyn KeyStore) -> Result<String, AppError> {
    let plan = target_for(target)?;
    let key = if plan.uses_key {
        store.get("ollama-cloud")?
    } else {
        None
    };
    fetch_tags(plan.url, plan.timeout_ms, key.as_deref()).await
}

#[tauri::command]
pub async fn ollama_models(
    target: String,
    store: State<'_, crate::keys::KeychainStore>,
) -> Result<String, AppError> {
    list_tags(&target, &*store).await
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowInfo {
    pub capabilities: Vec<String>,
    pub think_levels: Vec<String>,
    pub think_default: Option<String>,
}

pub fn parse_capabilities(body: &str) -> ShowInfo {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(body) else {
        return ShowInfo {
            capabilities: Vec::new(),
            think_levels: Vec::new(),
            think_default: None,
        };
    };
    let capabilities = value
        .get("capabilities")
        .and_then(|capabilities| capabilities.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let thinking = value.get("thinking");
    let think_levels = thinking
        .and_then(|info| info.get("values"))
        .and_then(|values| values.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let think_default = thinking
        .and_then(|info| info.get("default"))
        .and_then(|default| default.as_str())
        .map(str::to_string);
    ShowInfo {
        capabilities,
        think_levels,
        think_default,
    }
}

/// POST /api/show on the fixed local Ollama host. The TS layer caches the result per model.
#[tauri::command]
pub async fn ollama_show(model: String) -> Result<ShowInfo, AppError> {
    let body = serde_json::json!({ "model": model }).to_string();
    let (status, text) = crate::send::post_json(SHOW_URL, &body, LOCAL_PROBE_MS).await?;
    if !(200..300).contains(&status) {
        return Err(AppError::Internal(format!(
            "Ollama returned HTTP {status} for its model details."
        )));
    }
    Ok(parse_capabilities(&text))
}

#[tauri::command]
pub fn open_ollama_keys(app: tauri::AppHandle) -> Result<(), AppError> {
    app.opener()
        .open_url(KEYS_PAGE_URL, None::<&str>)
        .map_err(|error| AppError::Internal(error.to_string()))
}

#[tauri::command]
pub fn open_ollama_download(app: tauri::AppHandle) -> Result<(), AppError> {
    app.opener()
        .open_url(DOWNLOAD_URL, None::<&str>)
        .map_err(|error| AppError::Internal(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::MemoryStore;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    const KEY: &str = "ollama-TEST-0000";

    fn serve_once(response: String) -> (u16, Arc<Mutex<Vec<u8>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let task_recorded = Arc::clone(&recorded);
        std::thread::spawn(move || {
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
                                break;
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
    fn the_targets_are_fixed_and_only_the_cloud_uses_a_key() {
        assert_eq!(
            target_for("local").expect("local"),
            TagsTarget {
                url: "http://127.0.0.1:11434/api/tags",
                timeout_ms: LOCAL_PROBE_MS,
                uses_key: false,
            }
        );
        assert_eq!(
            target_for("cloud").expect("cloud"),
            TagsTarget {
                url: "https://ollama.com/api/tags",
                timeout_ms: CLOUD_TIMEOUT_MS,
                uses_key: true,
            }
        );
        assert!(target_for("elsewhere").is_err());
    }

    #[test]
    fn local_never_sends_an_authorization_header() {
        tauri::async_runtime::block_on(async {
            let response = http_json("200 OK", r#"{"models":[]}"#);
            let (port, recorded) = serve_once(response);
            let body = fetch_tags(&format!("http://127.0.0.1:{port}/api/tags"), 2000, None)
                .await
                .expect("tags");
            assert_eq!(body, r#"{"models":[]}"#);
            let raw = recorded.lock().expect("recorded").clone();
            assert!(
                !recorded_headers(&raw)
                    .iter()
                    .any(|(name, _)| name == "authorization"),
                "the local probe must carry no key"
            );
        });
    }

    #[test]
    fn cloud_sends_the_saved_key() {
        tauri::async_runtime::block_on(async {
            let response = http_json("200 OK", r#"{"models":[]}"#);
            let (port, recorded) = serve_once(response);
            let store = MemoryStore::default();
            store.set("ollama-cloud", KEY).expect("key");
            let key = store.get("ollama-cloud").expect("get");
            fetch_tags(
                &format!("http://127.0.0.1:{port}/api/tags"),
                2000,
                key.as_deref(),
            )
            .await
            .expect("tags");
            let raw = recorded.lock().expect("recorded").clone();
            assert_eq!(
                recorded_headers(&raw)
                    .into_iter()
                    .find(|(name, _)| name == "authorization")
                    .map(|(_, value)| value),
                Some(format!("Bearer {KEY}"))
            );
        });
    }

    #[test]
    fn a_tags_body_over_ten_megabytes_is_refused() {
        tauri::async_runtime::block_on(async {
            let response = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 11000000\r\n\r\n{}".to_string();
            let (port, _) = serve_once(response);
            let error = fetch_tags(&format!("http://127.0.0.1:{port}/api/tags"), 2000, None)
                .await
                .expect_err("must refuse");
            assert_eq!(error.kind(), "internal");
        });
    }

    #[test]
    fn a_refused_local_probe_is_ollama_not_running() {
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
            let port = listener.local_addr().expect("addr").port();
            drop(listener);
            let error = fetch_tags(&format!("http://127.0.0.1:{port}/api/tags"), 500, None)
                .await
                .expect_err("must fail");
            assert_eq!(error.kind(), "ollama_not_running");
        });
    }

    #[test]
    fn no_key_appears_in_an_error() {
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
            let port = listener.local_addr().expect("addr").port();
            drop(listener);
            let error = fetch_tags(&format!("http://127.0.0.1:{port}/api/tags"), 500, Some(KEY))
                .await
                .expect_err("must fail");
            assert!(!error.to_string().contains(KEY));
            assert!(!format!("{error:?}").contains(KEY));
        });
    }

    #[test]
    fn show_capabilities_are_read_from_the_show_reply() {
        let plain = parse_capabilities(r#"{"capabilities":["completion","vision","tools"]}"#);
        assert_eq!(plain.capabilities, vec!["completion", "vision", "tools"]);
        assert!(plain.think_levels.is_empty());
        assert_eq!(plain.think_default, None);
        let empty = parse_capabilities("{}");
        assert!(empty.capabilities.is_empty());
        assert!(empty.think_levels.is_empty());
        assert_eq!(empty.think_default, None);
        assert!(parse_capabilities("not json").capabilities.is_empty());
        assert_eq!(SHOW_URL, "http://127.0.0.1:11434/api/show");
        assert_eq!(DOWNLOAD_URL, "https://ollama.com/download");
    }

    #[test]
    fn show_thinking_values_and_default_are_read_from_the_show_reply() {
        let with_thinking = parse_capabilities(
            r#"{"capabilities":["completion"],"thinking":{"values":["low","medium","high",true],"default":"low"}}"#,
        );
        assert_eq!(with_thinking.capabilities, vec!["completion"]);
        assert_eq!(with_thinking.think_levels, vec!["low", "medium", "high"]);
        assert_eq!(with_thinking.think_default, Some("low".to_string()));

        let missing_default = parse_capabilities(
            r#"{"capabilities":["completion"],"thinking":{"values":[true,false]}}"#,
        );
        assert!(missing_default.think_levels.is_empty());
        assert_eq!(missing_default.think_default, None);
    }
}
