use crate::error::AppError;
use crate::library;
use crate::send;
use base64::Engine;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::State;
use tauri::ipc::Channel;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

pub const DOWNLOAD_BASE: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";
const DOWNLOAD_IDLE_TIMEOUT_MS: u64 = 60_000;

/// Hugging Face's `resolve` URLs redirect to its CDN. Only these HTTPS hosts are followed.
const REDIRECT_HOSTS: &[send::RedirectHost] = &[
    send::RedirectHost {
        scheme: "https",
        host: "huggingface.co",
    },
    send::RedirectHost {
        scheme: "https",
        host: ".hf.co",
    },
    send::RedirectHost {
        scheme: "https",
        host: ".huggingface.co",
    },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModelSpec {
    pub id: &'static str,
    pub file: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
}

/// Mirrors WHISPER_MODELS in src/core/config.ts. A test keeps the two in sync.
pub const MODELS: &[ModelSpec] = &[
    ModelSpec {
        id: "base",
        file: "ggml-base.bin",
        bytes: 147_951_465,
        sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    },
    ModelSpec {
        id: "small",
        file: "ggml-small.bin",
        bytes: 487_601_967,
        sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
    },
];

pub fn spec_for(model: &str) -> Result<ModelSpec, AppError> {
    MODELS
        .iter()
        .find(|spec| spec.id == model)
        .copied()
        .ok_or_else(|| AppError::Voice("That Whisper model isn't available.".to_string()))
}

pub fn download_url(model: &str) -> Result<String, AppError> {
    Ok(format!("{DOWNLOAD_BASE}/{}", spec_for(model)?.file))
}

fn lock_error() -> AppError {
    AppError::Voice("Whisper is busy. Try again.".to_string())
}

fn hex_digest(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

#[derive(Serialize, Clone)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WhisperDownloadEvent {
    Progress { received: u64, total: u64 },
}

pub struct PendingDownload {
    handle: tauri::async_runtime::JoinHandle<()>,
    cancel: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct WhisperDownloadState {
    active: Mutex<HashMap<String, PendingDownload>>,
}

pub struct VoiceState {
    selected: Mutex<Option<String>>,
    contexts: Mutex<HashMap<String, Arc<WhisperContext>>>,
}

impl Default for VoiceState {
    fn default() -> Self {
        Self {
            selected: Mutex::new(None),
            contexts: Mutex::new(HashMap::new()),
        }
    }
}

impl VoiceState {
    fn select(&self, model: &str) -> Result<(), AppError> {
        spec_for(model)?;
        *self.selected.lock().map_err(|_| lock_error())? = Some(model.to_string());
        Ok(())
    }

    fn selected(&self) -> Result<String, AppError> {
        self.selected
            .lock()
            .map_err(|_| lock_error())?
            .clone()
            .ok_or_else(|| AppError::Voice("Choose a Whisper model in Settings first.".to_string()))
    }

    fn remove_context(&self, model: &str) {
        if let Ok(mut contexts) = self.contexts.lock() {
            contexts.remove(model);
        }
    }
}

fn decode_samples(samples: String) -> Result<Vec<f32>, AppError> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(samples.as_bytes())
        .map_err(|_| AppError::Voice("The voice recording was not valid audio.".to_string()))?;
    drop(samples);
    if raw.len() % 4 != 0 {
        return Err(AppError::Voice(
            "The voice recording was not valid audio.".to_string(),
        ));
    }
    let mut out = Vec::with_capacity(raw.len() / 4);
    for chunk in raw.as_chunks::<4>().0 {
        out.push(f32::from_le_bytes(*chunk));
    }
    Ok(out)
}

async fn run_download<F: Fn(WhisperDownloadEvent)>(
    spec: ModelSpec,
    url: &str,
    dir: &Path,
    cancel: &AtomicBool,
    redirect_hosts: &'static [send::RedirectHost],
    emit: F,
) -> Result<(), AppError> {
    let mut writer = library::whisper_create_temp(dir, spec.file)?;
    let temp_path = writer.temp_path().to_path_buf();
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;
    let outcome = send::stream_download(
        url,
        spec.bytes,
        DOWNLOAD_IDLE_TIMEOUT_MS,
        cancel,
        redirect_hosts,
        |chunk, total| {
            writer.write_all(chunk)?;
            hasher.update(chunk);
            received = total;
            emit(WhisperDownloadEvent::Progress {
                received: total,
                total: spec.bytes,
            });
            Ok(())
        },
    )
    .await;
    if let Err(error) = outcome {
        let _ = library::whisper_cleanup_temp(dir, &temp_path);
        return Err(error);
    }
    let digest = hex_digest(&hasher.finalize());
    if received != spec.bytes || digest != spec.sha256 {
        let _ = library::whisper_cleanup_temp(dir, &temp_path);
        return Err(AppError::Voice(
            "The Whisper download didn't match its checksum. Try again.".to_string(),
        ));
    }
    if let Err(error) = writer.finish() {
        let _ = library::whisper_cleanup_temp(dir, &temp_path);
        return Err(error);
    }
    Ok(())
}

fn load_with_gpu_fallback<T, E, F>(mut load: F) -> Result<T, E>
where
    F: FnMut(bool) -> Result<T, E>,
{
    load(true).or_else(|_| load(false))
}

fn load_context(
    cache: &mut HashMap<String, Arc<WhisperContext>>,
    model_id: &str,
    path: &Path,
) -> Result<Arc<WhisperContext>, AppError> {
    if let Some(context) = cache.get(model_id) {
        return Ok(Arc::clone(context));
    }
    let context = load_with_gpu_fallback(|use_gpu| {
        let mut params = WhisperContextParameters::default();
        params.use_gpu(use_gpu);
        WhisperContext::new_with_params(path, params)
    })
    .map_err(|error| AppError::Voice(format!("Whisper {model_id} could not be loaded: {error}")))?;
    let context = Arc::new(context);
    cache.insert(model_id.to_string(), Arc::clone(&context));
    Ok(context)
}

#[derive(Debug, PartialEq, Eq)]
struct TranscribeParams {
    language: &'static str,
    detect_language: bool,
    translate: bool,
    print_progress: bool,
    print_realtime: bool,
    print_timestamps: bool,
    no_timestamps: bool,
    threads: i32,
}

impl TranscribeParams {
    fn apply(self, params: &mut FullParams<'_, '_>) {
        params.set_language(Some(self.language));
        if self.detect_language {
            params.set_detect_language(true);
        }
        params.set_translate(self.translate);
        params.set_print_progress(self.print_progress);
        params.set_print_realtime(self.print_realtime);
        params.set_print_timestamps(self.print_timestamps);
        params.set_no_timestamps(self.no_timestamps);
        params.set_n_threads(self.threads);
    }
}

fn transcribe_params(threads: i32) -> TranscribeParams {
    TranscribeParams {
        language: "auto",
        detect_language: false,
        translate: false,
        print_progress: false,
        print_realtime: false,
        print_timestamps: false,
        no_timestamps: true,
        threads,
    }
}

fn transcribe_blocking(
    state: &VoiceState,
    dir: &Path,
    samples: Vec<f32>,
) -> Result<String, AppError> {
    let model_id = state.selected()?;
    let spec = spec_for(&model_id)?;
    if !library::whisper_file_exists(dir, spec.file)? {
        return Err(AppError::Voice(format!(
            "Whisper {model_id} isn't downloaded yet."
        )));
    }
    if samples.is_empty() {
        return Ok(String::new());
    }
    let path = library::whisper_file_path(dir, spec.file)?;
    let context = {
        let mut cache = state.contexts.lock().map_err(|_| lock_error())?;
        load_context(&mut cache, &model_id, &path)?
    };
    let mut whisper = context
        .create_state()
        .map_err(|error| AppError::Voice(format!("Whisper {model_id} could not start: {error}")))?;
    let threads = std::thread::available_parallelism()
        .map(|count| count.get().min(4))
        .unwrap_or(4) as i32;
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    transcribe_params(threads).apply(&mut params);
    whisper.full(params, &samples).map_err(|error| {
        AppError::Voice(format!(
            "Whisper could not transcribe the recording: {error}"
        ))
    })?;
    let mut parts = Vec::new();
    for segment in whisper.as_iter() {
        if let Ok(part) = segment.to_str_lossy() {
            parts.push(part.as_ref().to_string());
        }
    }
    Ok(parts.join("\n").trim().to_string())
}

#[tauri::command]
pub fn whisper_models(app: tauri::AppHandle) -> Result<Vec<String>, AppError> {
    let dir = library::whisper_dir(&app)?;
    let mut found = Vec::new();
    for spec in MODELS {
        if library::whisper_file_exists(&dir, spec.file)? {
            found.push(spec.id.to_string());
        }
    }
    Ok(found)
}

#[tauri::command]
pub async fn whisper_download(
    app: tauri::AppHandle,
    model: String,
    on_progress: Channel<WhisperDownloadEvent>,
    state: State<'_, Arc<WhisperDownloadState>>,
) -> Result<(), AppError> {
    let spec = spec_for(&model)?;
    let dir = library::whisper_dir(&app)?;
    if library::whisper_file_exists(&dir, spec.file)? {
        let _ = on_progress.send(WhisperDownloadEvent::Progress {
            received: spec.bytes,
            total: spec.bytes,
        });
        return Ok(());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    let url = download_url(&model)?;
    let (start_tx, mut start_rx) = tauri::async_runtime::channel::<()>(1);
    let (result_tx, mut result_rx) = tauri::async_runtime::channel::<Result<(), AppError>>(1);
    let task_cancel = Arc::clone(&cancel);
    {
        let mut active = state.active.lock().map_err(|_| lock_error())?;
        if active.contains_key(&model) {
            return Err(AppError::Voice(
                "The Whisper download is already running.".to_string(),
            ));
        }
        let handle = tauri::async_runtime::spawn(async move {
            let _ = start_rx.recv().await;
            let emit = |event: WhisperDownloadEvent| {
                let _ = on_progress.send(event);
            };
            let result =
                run_download(spec, &url, &dir, task_cancel.as_ref(), REDIRECT_HOSTS, emit).await;
            let _ = result_tx.send(result).await;
        });
        active.insert(model.clone(), PendingDownload { handle, cancel });
    }
    let _ = start_tx.send(()).await;
    let result = result_rx.recv().await.unwrap_or(Err(AppError::Cancelled));
    if let Ok(mut active) = state.active.lock() {
        active.remove(&model);
    }
    result
}

#[tauri::command]
pub fn whisper_download_cancel(
    model: String,
    state: State<'_, Arc<WhisperDownloadState>>,
) -> Result<(), AppError> {
    if let Ok(mut active) = state.active.lock()
        && let Some(pending) = active.remove(&model)
    {
        pending.cancel.store(true, Ordering::SeqCst);
        pending.handle.abort();
    }
    Ok(())
}

#[tauri::command]
pub fn whisper_remove(
    app: tauri::AppHandle,
    model: String,
    state: State<'_, Arc<VoiceState>>,
) -> Result<(), AppError> {
    let spec = spec_for(&model)?;
    let dir = library::whisper_dir(&app)?;
    library::whisper_remove_file(&dir, spec.file)?;
    state.remove_context(&model);
    Ok(())
}

#[tauri::command]
pub fn whisper_set_model(
    app: tauri::AppHandle,
    model: String,
    state: State<'_, Arc<VoiceState>>,
) -> Result<(), AppError> {
    let spec = spec_for(&model)?;
    let dir = library::whisper_dir(&app)?;
    if !library::whisper_file_exists(&dir, spec.file)? {
        return Err(AppError::Voice(format!(
            "Whisper {model} isn't downloaded yet."
        )));
    }
    state.select(&model)
}

#[tauri::command]
pub async fn whisper_transcribe(
    app: tauri::AppHandle,
    state: State<'_, Arc<VoiceState>>,
    samples: String,
) -> Result<String, AppError> {
    let voice = Arc::clone(state.inner());
    let dir = library::whisper_dir(&app)?;
    let samples = decode_samples(samples)?;
    tauri::async_runtime::spawn_blocking(move || transcribe_blocking(&voice, &dir, samples))
        .await
        .map_err(|error| AppError::Voice(format!("Whisper could not run: {error}")))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{Shutdown, TcpListener};
    use std::sync::atomic::AtomicU64;
    use std::thread;
    use std::time::Duration;

    static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "grapple-whisper-{name}-{}-{}",
            std::process::id(),
            NEXT_DIR.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn entries(dir: &Path) -> Vec<String> {
        std::fs::read_dir(dir)
            .expect("read dir")
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect()
    }

    fn serve_bytes(bytes: Vec<u8>, stall_ms: u64, chunk_size: usize) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0_u8; 1024];
                let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                let _ = stream.read(&mut request);
                let head = format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: application/octet-stream\r\ncontent-length: {}\r\n\r\n",
                    bytes.len()
                );
                if stream.write_all(head.as_bytes()).is_err() {
                    return;
                }
                for chunk in bytes.chunks(chunk_size.max(1)) {
                    if stream.write_all(chunk).is_err() {
                        return;
                    }
                    let _ = stream.flush();
                    if stall_ms > 0 {
                        thread::sleep(Duration::from_millis(stall_ms));
                    }
                }
                let _ = stream.shutdown(Shutdown::Both);
            }
        });
        port
    }

    fn test_spec(bytes: u64, sha256: &'static str) -> ModelSpec {
        ModelSpec {
            id: "base",
            file: "ggml-base.bin",
            bytes,
            sha256,
        }
    }

    const LOCAL_HTTP_HOST: &[send::RedirectHost] = &[send::RedirectHost {
        scheme: "http",
        host: "127.0.0.1",
    }];

    fn serve_redirect(location: String) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0_u8; 1024];
                let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                let _ = stream.read(&mut request);
                let head = format!(
                    "HTTP/1.1 302 Found\r\nlocation: {location}\r\ncontent-length: 0\r\n\r\n"
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.shutdown(Shutdown::Both);
            }
        });
        port
    }

    #[test]
    fn redirect_host_check_allows_only_trusted_hugging_face_hosts_over_https() {
        for allowed in [
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
            "https://cas-bridge.xethub.hf.co/xet-bridge-us/abc",
            "https://us.aws.cdn.hf.co/xet-bridge-us/abc",
        ] {
            assert!(
                send::is_allowed_redirect(allowed, REDIRECT_HOSTS),
                "{allowed} should be allowed"
            );
        }
        for refused in [
            "https://evil.com/ggml-base.bin",
            "https://hf.co.evil.com/ggml-base.bin",
            "http://huggingface.co/ggml-base.bin",
        ] {
            assert!(
                !send::is_allowed_redirect(refused, REDIRECT_HOSTS),
                "{refused} should be refused"
            );
        }
    }

    #[test]
    fn follows_a_trusted_redirect_and_downloads_the_file() {
        let bytes = b"model bytes through a redirect".to_vec();
        let digest = hex_digest(&Sha256::digest(&bytes));
        let target_port = serve_bytes(bytes.clone(), 0, 4);
        let redirect_port = serve_redirect(format!("http://127.0.0.1:{target_port}/ggml-base.bin"));
        let dir = temp_dir("redirect-ok");
        let cancel = AtomicBool::new(false);
        let url = format!("http://127.0.0.1:{redirect_port}/ggml-base.bin");
        let digest_static: &'static str = Box::leak(digest.into_boxed_str());
        tauri::async_runtime::block_on(run_download(
            test_spec(bytes.len() as u64, digest_static),
            &url,
            &dir,
            &cancel,
            LOCAL_HTTP_HOST,
            |_| {},
        ))
        .expect("redirected download");
        assert_eq!(
            std::fs::read(dir.join("ggml-base.bin")).expect("read"),
            bytes
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_a_redirect_to_an_untrusted_host() {
        let target_port = serve_bytes(b"should not arrive".to_vec(), 0, 4);
        let redirect_port = serve_redirect(format!("http://127.0.0.1:{target_port}/ggml-base.bin"));
        let dir = temp_dir("redirect-bad");
        let cancel = AtomicBool::new(false);
        let url = format!("http://127.0.0.1:{redirect_port}/ggml-base.bin");
        let result = tauri::async_runtime::block_on(run_download(
            test_spec(
                4,
                "0000000000000000000000000000000000000000000000000000000000000000",
            ),
            &url,
            &dir,
            &cancel,
            REDIRECT_HOSTS,
            |_| {},
        ));
        let error = result.expect_err("untrusted redirect must fail");
        assert_eq!(error.kind(), "voice");
        assert_eq!(
            error.message(),
            "The Whisper download was redirected somewhere Grapple doesn't trust."
        );
        assert_eq!(entries(&dir), Vec::<String>::new());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn transcribe_params_asks_for_auto_language_and_never_detect_only() {
        let params = transcribe_params(3);
        assert_eq!(params.language, "auto");
        assert!(!params.detect_language);
        assert!(!params.translate);
        assert_eq!(params.threads, 3);
    }

    #[test]
    fn a_failed_graphics_chip_load_falls_back_to_the_cpu() {
        let mut tries = Vec::new();
        let result: Result<&str, &str> = load_with_gpu_fallback(|use_gpu| {
            tries.push(use_gpu);
            if use_gpu { Err("no metal") } else { Ok("cpu") }
        });
        assert_eq!(tries, vec![true, false]);
        assert_eq!(result, Ok("cpu"));
    }

    #[test]
    fn a_graphics_chip_load_that_works_does_not_try_the_cpu() {
        let mut tries = Vec::new();
        let result: Result<&str, &str> = load_with_gpu_fallback(|use_gpu| {
            tries.push(use_gpu);
            Ok("metal")
        });
        assert_eq!(tries, vec![true]);
        assert_eq!(result, Ok("metal"));
    }

    #[test]
    fn accepts_only_the_two_config_models_and_builds_their_fixed_urls() {
        assert_eq!(
            download_url("base").expect("base url"),
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin"
        );
        assert_eq!(
            download_url("small").expect("small url"),
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin"
        );
        for bad in [
            "",
            "tiny",
            "https://evil.example/ggml-base.bin",
            "../ggml-small.bin",
            "base/../../secret",
        ] {
            assert_eq!(
                download_url(bad).expect_err("bad model").kind(),
                "voice",
                "model {bad:?}"
            );
        }
        assert_eq!(spec_for("base").expect("base").bytes, 147_951_465);
        assert_eq!(spec_for("small").expect("small").bytes, 487_601_967);
    }

    #[test]
    fn refuses_a_download_whose_hash_or_size_does_not_match_and_deletes_the_temp() {
        let bytes = b"not the real model".to_vec();
        let port = serve_bytes(bytes.clone(), 0, 4);
        let dir = temp_dir("hash");
        let cancel = AtomicBool::new(false);
        let url = format!("http://127.0.0.1:{port}/ggml-base.bin");
        let wrong: &'static str = Box::leak("0".repeat(64).into_boxed_str());
        let result = tauri::async_runtime::block_on(run_download(
            test_spec(bytes.len() as u64, wrong),
            &url,
            &dir,
            &cancel,
            REDIRECT_HOSTS,
            |_| {},
        ));
        let error = result.expect_err("checksum must fail");
        assert_eq!(error.kind(), "voice");
        assert!(error.message().contains("checksum"));
        assert_eq!(entries(&dir), Vec::<String>::new());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cancel_stops_the_download_and_deletes_the_temp_file() {
        let bytes = vec![7_u8; 40];
        let port = serve_bytes(bytes.clone(), 500, 4);
        let dir = temp_dir("cancel");
        let cancel = AtomicBool::new(false);
        let url = format!("http://127.0.0.1:{port}/ggml-base.bin");
        let wrong: &'static str = Box::leak("0".repeat(64).into_boxed_str());
        let result = tauri::async_runtime::block_on(run_download(
            test_spec(bytes.len() as u64, wrong),
            &url,
            &dir,
            &cancel,
            REDIRECT_HOSTS,
            |event| {
                let WhisperDownloadEvent::Progress { received, .. } = event;
                if received > 0 {
                    cancel.store(true, Ordering::SeqCst);
                }
            },
        ));
        assert_eq!(result.expect_err("cancel").kind(), "cancelled");
        assert_eq!(entries(&dir), Vec::<String>::new());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn decodes_float32_little_endian_samples_and_refuses_bad_audio() {
        let expected = [0.0_f32, 0.5, -0.25];
        let mut bytes = Vec::new();
        for sample in expected {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        let decoded = decode_samples(encoded).expect("decode");
        assert_eq!(decoded, expected);

        let silent = base64::engine::general_purpose::STANDARD.encode([0_u8; 12]);
        assert_eq!(decode_samples(silent).expect("silent"), vec![0.0, 0.0, 0.0]);

        assert_eq!(
            decode_samples("not base64!".to_string())
                .expect_err("bad base64")
                .kind(),
            "voice"
        );
        let short = base64::engine::general_purpose::STANDARD.encode([1_u8; 3]);
        assert_eq!(
            decode_samples(short).expect_err("short buffer").kind(),
            "voice"
        );
    }

    #[test]
    fn dropping_a_writer_removes_its_temp_file() {
        let dir = temp_dir("drop");
        let writer = library::whisper_create_temp(&dir, "ggml-base.bin").expect("temp");
        assert_eq!(entries(&dir).len(), 1);
        drop(writer);
        assert_eq!(entries(&dir), Vec::<String>::new());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_successful_download_writes_then_renames() {
        let bytes = b"model bytes".to_vec();
        let digest = hex_digest(&Sha256::digest(&bytes));
        let port = serve_bytes(bytes.clone(), 0, 3);
        let dir = temp_dir("ok");
        let cancel = AtomicBool::new(false);
        let url = format!("http://127.0.0.1:{port}/ggml-base.bin");
        let digest_static: &'static str = Box::leak(digest.into_boxed_str());
        tauri::async_runtime::block_on(run_download(
            test_spec(bytes.len() as u64, digest_static),
            &url,
            &dir,
            &cancel,
            REDIRECT_HOSTS,
            |_| {},
        ))
        .expect("download");
        assert_eq!(entries(&dir), vec!["ggml-base.bin".to_string()]);
        assert_eq!(
            std::fs::read(dir.join("ggml-base.bin")).expect("read"),
            bytes
        );
        assert!(library::whisper_file_exists(&dir, "ggml-base.bin").expect("exists"));
        assert_eq!(
            library::whisper_cleanup_temp(&dir, &dir.join("../outside.tmp"))
                .expect_err("outside")
                .kind(),
            "bad_path"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
