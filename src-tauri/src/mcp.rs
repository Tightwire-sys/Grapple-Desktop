use crate::error::AppError;
use crate::keys::{self, KeyStore, KeychainStore};
use crate::library;
use crate::mcp_auth::{self, McpAuthPublic, McpSignInEntry, TokenError, TokenGate};
use crate::mcp_http::{self, HttpError, HttpErrorKind, HttpLimits, HttpSession};
use crate::text::{now_ms, percent_decode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};
use tauri::Manager as TauriManager;

pub const MCP_VERSION: &str = "2026-07-28";
pub const MCP_LEGACY_VERSION: &str = "2025-11-25";
pub const MCP_LEGACY_ACCEPTED: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
pub const MCP_START_TIMEOUT_MS: u64 = 60_000;
pub const MCP_CALL_TIMEOUT_MS: u64 = 300_000;
pub const MCP_DISCOVER_TIMEOUT_MS: u64 = 5_000;
pub const MCP_STOP_WAIT_MS: u64 = 2_000;
pub const MCP_LIST_MAX_PAGES: usize = 20;
pub const MCP_LIST_MAX_TOOLS: usize = 500;
pub const MCP_LINE_MAX_BYTES: usize = 16 * 1024 * 1024;
pub const MCP_BAD_LINES_MAX: usize = 100;
pub const MCP_LOG_MAX_LINES: usize = 200;
pub const NOT_MCP_MESSAGE: &str = "This program started, but it didn't answer as an MCP server. Check the command on the server's own page. A setup or install command won't work here.";

fn strip_terminal_codes(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(next) = chars.next() {
                        if next == '\u{7}' {
                            break;
                        }
                        if next == '\u{1b}' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                Some('(') | Some(')') | Some('*') | Some('+') => {
                    chars.next();
                    let _ = chars.next();
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
        } else if ch == '\u{9b}' {
            for next in chars.by_ref() {
                if ('@'..='~').contains(&next) {
                    break;
                }
            }
        } else {
            out.push(ch);
        }
    }
    out
}

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const ENV_ALLOWED: [&str; 7] = ["HOME", "USER", "LOGNAME", "SHELL", "LANG", "TMPDIR", "PATH"];
const PATH_EXTRAS: [&str; 3] = ["/opt/homebrew/bin", "/usr/local/bin", ".local/bin"];

#[derive(Clone, Copy, Debug)]
pub struct Timeouts {
    pub discover: Duration,
    pub start: Duration,
    pub call: Duration,
    pub stop_close: Duration,
    pub stop_term: Duration,
    pub shell: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            discover: Duration::from_millis(MCP_DISCOVER_TIMEOUT_MS),
            start: Duration::from_millis(MCP_START_TIMEOUT_MS),
            call: Duration::from_millis(MCP_CALL_TIMEOUT_MS),
            stop_close: Duration::from_millis(MCP_STOP_WAIT_MS),
            stop_term: Duration::from_millis(MCP_STOP_WAIT_MS),
            shell: Duration::from_millis(5_000),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpToolDef {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "empty_schema")]
    pub input_schema: Value,
}

fn empty_schema() -> Value {
    json!({ "type": "object" })
}

fn default_true() -> bool {
    true
}

fn is_zero(value: &u64) -> bool {
    *value == 0
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub program: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(default = "default_true")]
    pub on: bool,
    #[serde(default)]
    pub values: Vec<String>,
    #[serde(default)]
    pub tools_off: Vec<String>,
    #[serde(default)]
    pub tools: Vec<McpToolDef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accepted: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth: Option<McpAuthPublic>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub auth_version: u64,
}

impl McpServerConfig {
    fn online(&self) -> bool {
        self.address.is_some()
    }

    fn display_address(&self) -> Option<String> {
        self.address.as_deref().map(mcp_http::display_address)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpFile {
    pub version: u32,
    pub servers: Vec<McpServerConfig>,
}

fn parse_config(text: Option<&str>) -> Result<McpFile, AppError> {
    let Some(text) = text else {
        return Ok(McpFile {
            version: 1,
            servers: Vec::new(),
        });
    };
    let parsed: McpFile = serde_json::from_str(text).map_err(|_| {
        AppError::Internal(
            "mcp.json couldn't be read. Fix it or remove it before adding a server.".to_string(),
        )
    })?;
    if parsed.version != 1 {
        return Err(AppError::Internal(
            "mcp.json couldn't be read. Fix it or remove it before adding a server.".to_string(),
        ));
    }
    Ok(parsed)
}

fn serialize_config(file: &McpFile) -> Result<String, AppError> {
    serde_json::to_string_pretty(file)
        .map_err(|error| AppError::Internal(format!("mcp.json couldn't be saved: {error}")))
}

fn read_config(app: &tauri::AppHandle) -> Result<McpFile, AppError> {
    let text = library::read_mcp_config(app)?;
    parse_config(text.as_deref())
}

fn write_config(app: &tauri::AppHandle, file: &McpFile) -> Result<(), AppError> {
    let text = serialize_config(file)?;
    library::write_mcp_config(app, &text)
}

fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// What the person agreed to run: program, arguments and the names of its values.
pub fn command_signature(program: &str, args: &[String], value_names: &[String]) -> String {
    sha256_hex(&format!(
        "{program}\0{}\0{}",
        args.join("\0"),
        value_names.join("\0")
    ))
}

fn config_signature(config: &McpServerConfig) -> String {
    if let Some(address) = &config.address {
        sha256_hex(&format!("url\0{address}\0{}", config.values.join("\0")))
    } else {
        command_signature(&config.program, &config.args, &config.values)
    }
}

fn tool_signature(config: &McpServerConfig, tool: &McpToolDef) -> String {
    let definition = serde_json::to_string(&json!({
        "name": config.name,
        "program": config.program,
        "args": config.args,
        "address": config.address,
        "authVersion": if config.online() { Some(config.auth_version) } else { None },
        "values": config.values,
        "tool": tool,
    }))
    .unwrap_or_default();
    sha256_hex(&definition)
}

#[derive(Clone, Debug, PartialEq)]
pub struct DialogRequest {
    pub name: String,
    pub command: String,
    pub value_names: Vec<String>,
}

impl DialogRequest {
    pub fn message(&self) -> String {
        let mut out = format!("{}\n\n{}", self.name, self.command);
        if !self.value_names.is_empty() {
            out.push_str(&format!("\n\nValues: {}", self.value_names.join(", ")));
        }
        out.push_str("\n\nIt will have the same access to this Mac as you do.");
        out
    }
}

pub trait ConfirmRun: Send + Sync {
    fn confirm(&self, request: &DialogRequest) -> bool;
}

/// The real Mac dialog, from Rust only.
pub struct TauriConfirm {
    app: tauri::AppHandle,
}

impl ConfirmRun for TauriConfirm {
    fn confirm(&self, request: &DialogRequest) -> bool {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let mut builder = self
            .app
            .dialog()
            .message(request.message())
            .title("Run this program?")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Run it".to_string(),
                "Cancel".to_string(),
            ));
        if let Some(window) = self.app.get_window("main") {
            builder = builder.parent(&window);
        }
        builder.blocking_show()
    }
}

pub fn dialog_request(config: &McpServerConfig) -> DialogRequest {
    DialogRequest {
        name: config.name.clone(),
        command: format_command(&config.program, &config.args),
        value_names: config.values.clone(),
    }
}

pub fn confirmation_needed(
    existing: Option<&McpServerConfig>,
    candidate: &McpServerConfig,
) -> bool {
    if candidate.online() {
        return false;
    }
    match existing {
        None => true,
        Some(old) => old.accepted.as_deref() != Some(config_signature(candidate).as_str()),
    }
}

/// Runs the dialog stand-in and, only on yes, calls `apply`. A cancel changes nothing.
pub fn guarded_save<T, F>(
    existing: Option<&McpServerConfig>,
    candidate: &McpServerConfig,
    confirm: &dyn ConfirmRun,
    apply: F,
) -> Result<Option<T>, AppError>
where
    F: FnOnce() -> Result<T, AppError>,
{
    if confirmation_needed(existing, candidate) && !confirm.confirm(&dialog_request(candidate)) {
        return Ok(None);
    }
    apply().map(Some)
}

pub fn format_command(program: &str, args: &[String]) -> String {
    fn quote(word: &str) -> String {
        if !word.is_empty()
            && word
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_@%+=:,./~-".contains(&byte))
        {
            word.to_string()
        } else {
            format!("'{}'", word.replace('\'', "'\\''"))
        }
    }
    let mut parts = vec![quote(program)];
    parts.extend(args.iter().map(|arg| quote(arg)));
    parts.join(" ")
}

// ---------- Environment, supplied by tests and the app ----------

pub fn expand_tilde(arg: &str, home: &str) -> String {
    if arg == "~" {
        return home.to_string();
    }
    if let Some(rest) = arg.strip_prefix("~/") {
        return format!("{}/{}", home.trim_end_matches('/'), rest);
    }
    arg.to_string()
}

pub fn build_server_env(
    home: &str,
    path_env: &str,
    saved_values: &BTreeMap<String, String>,
    source_env: &HashMap<String, String>,
) -> HashMap<String, String> {
    let mut env = HashMap::new();
    for key in ENV_ALLOWED {
        if let Some(value) = source_env.get(key) {
            env.insert(key.to_string(), value.clone());
        }
    }
    env.insert("HOME".to_string(), home.to_string());
    env.insert("PATH".to_string(), path_env.to_string());
    for (key, value) in saved_values {
        env.insert(key.clone(), value.clone());
    }
    env
}

pub fn join_path(path_env: &str, home: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for part in path_env.split(':').filter(|part| !part.is_empty()) {
        if !parts.iter().any(|seen| seen == part) {
            parts.push(part.to_string());
        }
    }
    for extra in PATH_EXTRAS {
        let full = if extra.starts_with('/') {
            extra.to_string()
        } else {
            format!("{}/{}", home.trim_end_matches('/'), extra)
        };
        if !parts.iter().any(|seen| seen == &full) {
            parts.push(full);
        }
    }
    parts.join(":")
}

/// Ask the person's login shell for its PATH, with markers and a time limit.
pub fn login_shell_path(shell: &str, timeout: Duration) -> Option<String> {
    let script = "printf '\\n__GRAPPLE_PATH_BEGIN__%s__GRAPPLE_PATH_END__\\n' \"$PATH\"";
    let mut child = Command::new(shell)
        .arg("-ilc")
        .arg(script)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    let reader = thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        let _ = tx.send(text);
    });
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    // Never join the reader: a startup program can hold the pipe open.
                    drop(reader);
                    return None;
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                drop(reader);
                return None;
            }
        }
    }
    let remaining = deadline.saturating_duration_since(Instant::now());
    let text = rx
        .recv_timeout(remaining.max(Duration::from_millis(50)))
        .ok()?;
    let _ = reader.join();
    let begin = "__GRAPPLE_PATH_BEGIN__";
    let end = "__GRAPPLE_PATH_END__";
    let start = text.find(begin)? + begin.len();
    let rest = &text[start..];
    let stop = rest.find(end)?;
    let path = rest[..stop].trim();
    if path.is_empty() {
        None
    } else {
        Some(path.to_string())
    }
}

fn missing_program(program: &str) -> AppError {
    AppError::Internal(format!(
        "Couldn't start: there's no program called {program} on this Mac."
    ))
}

pub fn resolve_program(program: &str, path_env: &str, home: &str) -> Result<PathBuf, AppError> {
    let expanded = expand_tilde(program, home);
    if expanded.contains('/') {
        let path = PathBuf::from(&expanded);
        if path.is_file() {
            return Ok(path);
        }
        return Err(missing_program(program));
    }
    for dir in path_env.split(':').filter(|dir| !dir.is_empty()) {
        let candidate = Path::new(dir).join(&expanded);
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err(missing_program(program))
}

// ---------- Process and streams ----------

trait LineWriter: Send {
    fn write_line(&mut self, line: &str) -> std::io::Result<()>;
    fn close(&mut self) {}
}

struct ProcessInput {
    stdin: Option<ChildStdin>,
}

impl LineWriter for ProcessInput {
    fn write_line(&mut self, line: &str) -> std::io::Result<()> {
        let Some(stdin) = self.stdin.as_mut() else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "closed",
            ));
        };
        stdin.write_all(line.as_bytes())?;
        stdin.write_all(b"\n")?;
        stdin.flush()
    }

    fn close(&mut self) {
        self.stdin.take();
    }
}

impl LineWriter for std::io::PipeWriter {
    fn write_line(&mut self, line: &str) -> std::io::Result<()> {
        self.write_all(line.as_bytes())?;
        self.write_all(b"\n")?;
        self.flush()
    }
}

struct ExitFlag {
    done: Mutex<bool>,
    cv: Condvar,
}

impl ExitFlag {
    fn new() -> Self {
        Self {
            done: Mutex::new(false),
            cv: Condvar::new(),
        }
    }

    fn set(&self) {
        if let Ok(mut guard) = self.done.lock() {
            *guard = true;
            self.cv.notify_all();
        }
    }

    fn wait(&self, timeout: Duration) -> bool {
        let Ok(guard) = self.done.lock() else {
            return true;
        };
        if *guard {
            return true;
        }
        let Ok((guard, _)) = self.cv.wait_timeout(guard, timeout) else {
            return true;
        };
        *guard
    }
}

struct SpawnedProcess {
    pid: u32,
    input: Box<dyn LineWriter>,
    stdout: Box<dyn BufRead + Send>,
    stderr: Arc<Mutex<VecDeque<String>>>,
    exited: Arc<ExitFlag>,
}

fn spawn_process(
    program: &Path,
    args: &[String],
    home: &str,
    env: &HashMap<String, String>,
) -> Result<SpawnedProcess, AppError> {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(home)
        .env_clear()
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .spawn()
        .map_err(|error| AppError::Internal(format!("Couldn't start: {error}")))?;
    let pid = child.id();
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| AppError::Internal("The server's input couldn't be opened.".to_string()))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::Internal("The server's output couldn't be opened.".to_string()))?;
    let stderr_pipe = child.stderr.take().ok_or_else(|| {
        AppError::Internal("The server's error output couldn't be opened.".to_string())
    })?;
    let stderr: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
    let stderr_clone = Arc::clone(&stderr);
    thread::spawn(move || {
        let mut reader = BufReader::new(stderr_pipe);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let raw = String::from_utf8_lossy(&buf);
                    let line = strip_terminal_codes(raw.trim_end_matches(['\r', '\n']));
                    if let Ok(mut lines) = stderr_clone.lock() {
                        lines.push_back(line);
                        while lines.len() > MCP_LOG_MAX_LINES {
                            lines.pop_front();
                        }
                    }
                }
            }
        }
    });
    let exited = Arc::new(ExitFlag::new());
    let exited_clone = Arc::clone(&exited);
    thread::spawn(move || {
        let _ = child.wait();
        exited_clone.set();
    });
    Ok(SpawnedProcess {
        pid,
        input: Box::new(ProcessInput { stdin: Some(stdin) }),
        stdout: Box::new(BufReader::new(stdout)),
        stderr,
        exited,
    })
}

fn signal_group(pid: u32, signal: &str) -> bool {
    #[cfg(unix)]
    {
        Command::new("/bin/kill")
            .arg(format!("-{signal}"))
            .arg(format!("-{pid}"))
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        let _ = (pid, signal);
        false
    }
}

fn group_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        Command::new("/bin/kill")
            .arg("-0")
            .arg(format!("-{pid}"))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

fn terminate_process(pid: u32, close_input: impl FnOnce(), exited: &ExitFlag, timeouts: Timeouts) {
    close_input();
    let exited_early = exited.wait(timeouts.stop_close);
    if exited_early && !group_alive(pid) {
        return;
    }
    let _ = signal_group(pid, "TERM");
    let deadline = Instant::now() + timeouts.stop_term;
    while group_alive(pid) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    if group_alive(pid) {
        let _ = signal_group(pid, "KILL");
        let kill_deadline = Instant::now() + Duration::from_millis(500);
        while group_alive(pid) && Instant::now() < kill_deadline {
            thread::sleep(Duration::from_millis(10));
        }
    }
    if !exited_early {
        let _ = exited.wait(Duration::from_millis(500));
    }
}

// ---------- Protocol ----------

#[derive(Clone, Debug, PartialEq)]
struct RpcError {
    code: Option<i64>,
    message: String,
    data: Option<Value>,
}

impl RpcError {
    fn plain(message: impl Into<String>) -> Self {
        Self {
            code: None,
            message: message.into(),
            data: None,
        }
    }
}

#[derive(Clone, Debug)]
enum SessionEvent {
    ToolsChanged,
    Closed(String),
}

struct SessionLimits {
    line_max: usize,
    bad_max: usize,
}

impl Default for SessionLimits {
    fn default() -> Self {
        Self {
            line_max: MCP_LINE_MAX_BYTES,
            bad_max: MCP_BAD_LINES_MAX,
        }
    }
}

type PendingMap = Arc<Mutex<HashMap<u64, mpsc::Sender<(u64, Result<Value, RpcError>)>>>>;

struct Session {
    writer: Arc<Mutex<Box<dyn LineWriter>>>,
    pending: PendingMap,
    next_id: AtomicU64,
    modern: Arc<AtomicBool>,
    legacy: Arc<AtomicBool>,
    contact_done: Arc<AtomicBool>,
    stdout_noise: Arc<Mutex<VecDeque<String>>>,
    protocol_version: Mutex<String>,
    dead: Arc<Mutex<Option<String>>>,
}

struct SessionInner {
    writer: Arc<Mutex<Box<dyn LineWriter>>>,
    pending: PendingMap,
    legacy: Arc<AtomicBool>,
    contact_done: Arc<AtomicBool>,
    stdout_noise: Arc<Mutex<VecDeque<String>>>,
    dead: Arc<Mutex<Option<String>>>,
    events: mpsc::Sender<SessionEvent>,
    limits: SessionLimits,
}

fn read_limited(reader: &mut dyn BufRead, max: usize) -> std::io::Result<Option<Vec<u8>>> {
    let mut out = Vec::new();
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            if out.is_empty() {
                return Ok(None);
            }
            return Ok(Some(out));
        }
        if let Some(pos) = buf.iter().position(|byte| *byte == b'\n') {
            let take = pos + 1;
            if out.len() + take > max {
                reader.consume(take);
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "line too long",
                ));
            }
            out.extend_from_slice(&buf[..take]);
            reader.consume(take);
            return Ok(Some(out));
        }
        let take = buf.len();
        if out.len() + take > max {
            reader.consume(take);
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "line too long",
            ));
        }
        out.extend_from_slice(buf);
        reader.consume(take);
    }
}

impl SessionInner {
    fn fail_all(&self, message: &str) {
        if let Ok(mut dead) = self.dead.lock()
            && dead.is_none()
        {
            *dead = Some(message.to_string());
        }
        if let Ok(mut pending) = self.pending.lock() {
            let senders: Vec<_> = pending.drain().collect();
            for (id, sender) in senders {
                let _ = sender.send((id, Err(RpcError::plain(message.to_string()))));
            }
        }
    }

    fn write_value(&self, value: &Value) -> Result<(), RpcError> {
        let line = serde_json::to_string(value)
            .map_err(|_| RpcError::plain("The server message couldn't be written."))?;
        let mut writer = self
            .writer
            .lock()
            .map_err(|_| RpcError::plain("The server input is unavailable."))?;
        writer
            .write_line(&line)
            .map_err(|_| RpcError::plain("The server stopped."))
    }

    fn read_loop(&self, mut reader: Box<dyn BufRead + Send>) {
        let mut bad_lines = 0usize;
        loop {
            let line = match read_limited(&mut reader, self.limits.line_max) {
                Ok(Some(line)) => line,
                Ok(None) => {
                    let message = "The server stopped.".to_string();
                    self.fail_all(&message);
                    let _ = self.events.send(SessionEvent::Closed(message));
                    return;
                }
                Err(error) if error.kind() == std::io::ErrorKind::InvalidData => {
                    let message = "The server sent a line that is too long.".to_string();
                    self.fail_all(&message);
                    let _ = self.events.send(SessionEvent::Closed(message));
                    return;
                }
                Err(_) => {
                    let message = "The server stopped.".to_string();
                    self.fail_all(&message);
                    let _ = self.events.send(SessionEvent::Closed(message));
                    return;
                }
            };
            let text = String::from_utf8_lossy(&line);
            let trimmed = text.trim();
            if trimmed.is_empty() {
                continue;
            }
            let parsed: Value = match serde_json::from_str(trimmed) {
                Ok(value) => value,
                Err(_) => {
                    if !self.contact_done.load(Ordering::SeqCst) {
                        let cleaned = strip_terminal_codes(text.trim_end_matches(['\r', '\n']));
                        if let Ok(mut lines) = self.stdout_noise.lock() {
                            lines.push_back(cleaned);
                            while lines.len() > MCP_LOG_MAX_LINES {
                                lines.pop_front();
                            }
                        }
                    }
                    bad_lines += 1;
                    if bad_lines >= self.limits.bad_max {
                        let message = "The server kept sending output that isn't MCP.".to_string();
                        self.fail_all(&message);
                        let _ = self.events.send(SessionEvent::Closed(message));
                        return;
                    }
                    continue;
                }
            };
            bad_lines = 0;
            let Some(object) = parsed.as_object() else {
                continue;
            };
            if let Some(method) = object.get("method").and_then(Value::as_str) {
                let request_id = object.get("id").cloned().filter(|value| !value.is_null());
                if let Some(request_id) = request_id {
                    if !self.legacy.load(Ordering::SeqCst) {
                        // A current server never gets a reply from Grapple.
                        continue;
                    }
                    let response = if method == "ping" {
                        json!({ "jsonrpc": "2.0", "id": request_id, "result": {} })
                    } else {
                        json!({
                            "jsonrpc": "2.0",
                            "id": request_id,
                            "error": { "code": -32601, "message": "Method not found" }
                        })
                    };
                    let _ = self.write_value(&response);
                } else if method == "notifications/tools/list_changed"
                    && self.legacy.load(Ordering::SeqCst)
                {
                    let _ = self.events.send(SessionEvent::ToolsChanged);
                }
                continue;
            }
            if let Some(response_id) = object.get("id").and_then(Value::as_u64) {
                let result = if let Some(error) = object.get("error") {
                    let code = error.get("code").and_then(Value::as_i64);
                    let message = error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("The server returned an error.")
                        .to_string();
                    Err(RpcError {
                        code,
                        message,
                        data: error.get("data").cloned(),
                    })
                } else {
                    Ok(object.get("result").cloned().unwrap_or(Value::Null))
                };
                let sender = self
                    .pending
                    .lock()
                    .ok()
                    .and_then(|mut pending| pending.remove(&response_id));
                if let Some(sender) = sender {
                    let _ = sender.send((response_id, result));
                }
            }
        }
    }
}

impl Session {
    fn new(
        reader: Box<dyn BufRead + Send>,
        writer: Box<dyn LineWriter>,
        limits: SessionLimits,
    ) -> (Arc<Self>, mpsc::Receiver<SessionEvent>) {
        let (events, events_rx) = mpsc::channel();
        let writer = Arc::new(Mutex::new(writer));
        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let modern = Arc::new(AtomicBool::new(false));
        let legacy = Arc::new(AtomicBool::new(false));
        let contact_done = Arc::new(AtomicBool::new(false));
        let stdout_noise: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
        let dead: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let inner = Arc::new(SessionInner {
            writer: Arc::clone(&writer),
            pending: Arc::clone(&pending),
            legacy: Arc::clone(&legacy),
            contact_done: Arc::clone(&contact_done),
            stdout_noise: Arc::clone(&stdout_noise),
            dead: Arc::clone(&dead),
            events: events.clone(),
            limits,
        });
        let loop_inner = Arc::clone(&inner);
        thread::spawn(move || {
            loop_inner.read_loop(reader);
        });
        let session = Arc::new(Self {
            writer,
            pending,
            next_id: AtomicU64::new(1),
            modern,
            legacy,
            contact_done,
            stdout_noise,
            protocol_version: Mutex::new(MCP_VERSION.to_string()),
            dead,
        });
        let _ = inner;
        (session, events_rx)
    }

    fn close_input(&self) {
        if let Ok(mut writer) = self.writer.lock() {
            writer.close();
        }
    }

    fn dead_message(&self) -> Option<String> {
        self.dead.lock().ok().and_then(|dead| dead.clone())
    }

    fn stdout_noise_lines(&self) -> Vec<String> {
        self.stdout_noise
            .lock()
            .map(|lines| lines.iter().cloned().collect())
            .unwrap_or_default()
    }

    fn mark_contact_done(&self) {
        self.contact_done.store(true, Ordering::SeqCst);
    }

    fn next_request_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::SeqCst)
    }

    fn register(&self, id: u64, sender: &mpsc::Sender<(u64, Result<Value, RpcError>)>) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.insert(id, sender.clone());
        }
    }

    fn unregister(&self, id: u64) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&id);
        }
    }

    fn send_request(
        &self,
        id: u64,
        method: &str,
        params: Value,
        modern_meta: bool,
    ) -> Result<(), RpcError> {
        let params = if modern_meta {
            add_modern_meta(params)
        } else {
            params
        };
        let message = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        if let Ok(mut writer) = self.writer.lock() {
            let line = serde_json::to_string(&message)
                .map_err(|_| RpcError::plain("The server message couldn't be written."))?;
            writer
                .write_line(&line)
                .map_err(|_| RpcError::plain("The server stopped."))
        } else {
            Err(RpcError::plain("The server input is unavailable."))
        }
    }

    fn send_notification(&self, method: &str, params: Value) {
        let message = json!({ "jsonrpc": "2.0", "method": method, "params": params });
        if let Ok(line) = serde_json::to_string(&message)
            && let Ok(mut writer) = self.writer.lock()
        {
            let _ = writer.write_line(&line);
        }
    }

    fn cancel(&self, id: u64, reason: &str) {
        self.unregister(id);
        self.send_notification(
            "notifications/cancelled",
            json!({ "requestId": id, "reason": reason }),
        );
    }

    fn handshake(&self, timeouts: Timeouts) -> Result<(), String> {
        let deadline = Instant::now() + timeouts.start;
        let (tx, rx) = mpsc::channel();
        let discover_id = self.next_request_id();
        self.register(discover_id, &tx);
        self.send_request(discover_id, "server/discover", json!({}), true)
            .map_err(|error| error.message)?;
        let first_wait = timeouts
            .discover
            .min(deadline.saturating_duration_since(Instant::now()));
        let first = rx.recv_timeout(first_wait);
        let mut legacy_version = MCP_LEGACY_VERSION.to_string();
        let fallback: bool;
        match first {
            Ok((id, Ok(_))) if id == discover_id => {
                self.modern.store(true, Ordering::SeqCst);
                if let Ok(mut version) = self.protocol_version.lock() {
                    *version = MCP_VERSION.to_string();
                }
                self.mark_contact_done();
                return Ok(());
            }
            Ok((id, Err(error))) if id == discover_id => {
                if error.code == Some(-32022) {
                    if let Some(supported) = error
                        .data
                        .as_ref()
                        .and_then(|data| data.get("supported"))
                        .and_then(Value::as_array)
                    {
                        let versions: Vec<String> = supported
                            .iter()
                            .filter_map(Value::as_str)
                            .map(ToString::to_string)
                            .collect();
                        if versions.iter().any(|v| v == MCP_VERSION) {
                            self.modern.store(true, Ordering::SeqCst);
                            self.mark_contact_done();
                            return Ok(());
                        }
                        if let Some(chosen) = MCP_LEGACY_ACCEPTED
                            .iter()
                            .find(|known| versions.iter().any(|v| v == *known))
                        {
                            legacy_version = (*chosen).to_string();
                            fallback = true;
                        } else {
                            return Err(
                                "This server uses a version of MCP that Grapple doesn't know."
                                    .to_string(),
                            );
                        }
                    } else {
                        return Err(
                            "This server uses a version of MCP that Grapple doesn't know."
                                .to_string(),
                        );
                    }
                } else {
                    fallback = true;
                }
            }
            Ok((_id, Ok(_))) | Ok((_id, Err(_))) => {
                fallback = true;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                fallback = true;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("The server stopped.".to_string());
            }
        }
        if !fallback {
            return Err("The server stopped.".to_string());
        }
        if let Some(message) = self.dead_message() {
            return Err(message);
        }
        let init_id = self.next_request_id();
        self.register(init_id, &tx);
        let init_params = json!({
            "protocolVersion": legacy_version,
            "capabilities": {},
            "clientInfo": { "name": "Grapple", "version": APP_VERSION },
        });
        self.send_request(init_id, "initialize", init_params, false)
            .map_err(|error| error.message)?;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                self.unregister(discover_id);
                self.unregister(init_id);
                return Err("The server didn't start in time.".to_string());
            }
            match rx.recv_timeout(remaining) {
                Ok((id, Ok(_))) if id == discover_id => {
                    self.unregister(init_id);
                    self.modern.store(true, Ordering::SeqCst);
                    self.mark_contact_done();
                    return Ok(());
                }
                Ok((id, Ok(value))) if id == init_id => {
                    self.unregister(discover_id);
                    let version = value
                        .get("protocolVersion")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if !MCP_LEGACY_ACCEPTED.contains(&version) {
                        return Err(
                            "This server uses a version of MCP that Grapple doesn't know."
                                .to_string(),
                        );
                    }
                    if let Ok(mut current) = self.protocol_version.lock() {
                        *current = version.to_string();
                    }
                    self.legacy.store(true, Ordering::SeqCst);
                    self.send_notification("notifications/initialized", json!({}));
                    self.mark_contact_done();
                    return Ok(());
                }
                Ok((id, Err(error))) if id == init_id => {
                    self.unregister(discover_id);
                    return Err(format!("The server refused to start: {}", error.message));
                }
                Ok(_) => continue,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    self.unregister(discover_id);
                    self.unregister(init_id);
                    return Err("The server didn't start in time.".to_string());
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("The server stopped.".to_string());
                }
            }
        }
    }

    fn request_cancellable(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
        cancel: Option<&AtomicBool>,
    ) -> Result<Value, RpcError> {
        if let Some(message) = self.dead_message() {
            return Err(RpcError::plain(message));
        }
        let id = self.next_request_id();
        let (tx, rx) = mpsc::channel();
        self.register(id, &tx);
        let modern = self.modern.load(Ordering::SeqCst);
        if let Err(error) = self.send_request(id, method, params, modern) {
            self.unregister(id);
            return Err(error);
        }
        let deadline = Instant::now() + timeout;
        loop {
            if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
                self.cancel(id, "Stopped by the person.");
                return Err(RpcError::plain("Stopped."));
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                self.cancel(id, "Timed out.");
                return Err(RpcError::plain("The server didn't answer in time."));
            }
            let wait = remaining.min(Duration::from_millis(25));
            match rx.recv_timeout(wait) {
                Ok((answer_id, result)) if answer_id == id => return result,
                Ok(_) => continue,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(RpcError::plain("The server stopped."));
                }
            }
        }
    }

    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, RpcError> {
        self.request_cancellable(method, params, timeout, None)
    }

    fn list_tools(&self, deadline: Instant) -> Result<Vec<McpToolDef>, RpcError> {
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
                return Err(RpcError::plain("The server didn't start in time."));
            }
            let result = self.request("tools/list", params, remaining)?;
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
                    .unwrap_or_else(empty_schema);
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

    fn call_tool(
        &self,
        name: &str,
        arguments: &Value,
        timeout: Duration,
        cancel: &AtomicBool,
    ) -> Result<McpCallReply, RpcError> {
        let result = self.request_cancellable(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
            timeout,
            Some(cancel),
        )?;
        if result.get("resultType").and_then(Value::as_str) == Some("input_required") {
            return Err(RpcError::plain(
                "This tool asked for something Grapple can't give it yet.",
            ));
        }
        let content = match result.get("content") {
            Some(Value::Array(items)) => Value::Array(items.clone()),
            _ => json!([]),
        };
        Ok(McpCallReply {
            content,
            structured_content: result.get("structuredContent").cloned(),
            is_error: result
                .get("isError")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        })
    }
}

fn add_modern_meta(params: Value) -> Value {
    let meta = json!({
        "io.modelcontextprotocol/protocolVersion": MCP_VERSION,
        "io.modelcontextprotocol/clientInfo": { "name": "Grapple", "version": APP_VERSION },
        "io.modelcontextprotocol/clientCapabilities": {},
    });
    let mut object = params.as_object().cloned().unwrap_or_default();
    object.insert("_meta".to_string(), meta);
    Value::Object(object)
}

#[derive(Clone, Debug)]
struct McpCallReply {
    content: Value,
    structured_content: Option<Value>,
    is_error: bool,
}

// ---------- Public views and manager ----------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpToolView {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
    pub on: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpServerView {
    pub id: String,
    pub name: String,
    pub program: String,
    pub args: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_address: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub online: bool,
    pub on: bool,
    pub values: Vec<String>,
    pub tools: Vec<McpToolView>,
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_site: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpListResponse {
    pub servers: Vec<McpServerView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub declined: Option<bool>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpValueInput {
    pub name: String,
    #[serde(default)]
    pub value: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpSaveInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub address: Option<String>,
    #[serde(default)]
    pub values: Vec<McpValueInput>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpServerReady {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpCallResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<McpCallPayload>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpCallPayload {
    pub content: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub structured_content: Option<Value>,
    pub is_error: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpImportCandidate {
    pub import_id: String,
    pub name: String,
    pub program: String,
    pub args: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_address: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub online: bool,
    pub value_names: Vec<String>,
    pub from: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpImportList {
    pub candidates: Vec<McpImportCandidate>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpImportResult {
    pub list: McpListResponse,
}

#[derive(Clone)]
struct PendingImport {
    name: String,
    program: String,
    args: Vec<String>,
    address: Option<String>,
    values: BTreeMap<String, String>,
}

enum RunningConnection {
    Local {
        session: Arc<Session>,
        pid: u32,
        exited: Arc<ExitFlag>,
        stderr: Arc<Mutex<VecDeque<String>>>,
    },
    Online {
        session: Arc<HttpSession>,
    },
}

struct RunningServer {
    connection: RunningConnection,
    stopping: Arc<AtomicBool>,
    values: BTreeMap<String, String>,
}

impl RunningServer {
    fn local_session(&self) -> Option<&Arc<Session>> {
        match &self.connection {
            RunningConnection::Local { session, .. } => Some(session),
            RunningConnection::Online { .. } => None,
        }
    }

    fn http_session(&self) -> Option<&Arc<HttpSession>> {
        match &self.connection {
            RunningConnection::Online { session } => Some(session),
            RunningConnection::Local { .. } => None,
        }
    }

    fn log_lines(&self) -> Vec<String> {
        match &self.connection {
            RunningConnection::Local {
                session, stderr, ..
            } => combined_lines(session, stderr),
            RunningConnection::Online { .. } => Vec::new(),
        }
    }

    fn terminate(&self, timeouts: Timeouts) {
        match &self.connection {
            RunningConnection::Local {
                session,
                pid,
                exited,
                ..
            } => {
                let close = Arc::clone(session);
                terminate_process(*pid, move || close.close_input(), exited, timeouts);
            }
            RunningConnection::Online { session } => {
                let limits = HttpLimits {
                    delete: timeouts.stop_close,
                    ..HttpLimits::default()
                };
                session.shutdown(&limits);
            }
        }
    }
}

struct StartProc {
    pid: u32,
    session: Arc<Session>,
    exited: Arc<ExitFlag>,
}

struct StartJob {
    stop: Arc<AtomicBool>,
    proc: Mutex<Option<StartProc>>,
    result: Mutex<Option<Result<(), String>>>,
    cv: Condvar,
}

impl StartJob {
    fn new() -> Self {
        Self {
            stop: Arc::new(AtomicBool::new(false)),
            proc: Mutex::new(None),
            result: Mutex::new(None),
            cv: Condvar::new(),
        }
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    fn set_proc(&self, pid: u32, session: Arc<Session>, exited: Arc<ExitFlag>) {
        if let Ok(mut slot) = self.proc.lock() {
            *slot = Some(StartProc {
                pid,
                session,
                exited,
            });
        }
    }

    fn finish(&self, outcome: Result<(), String>) {
        if let Ok(mut result) = self.result.lock() {
            if result.is_none() {
                *result = Some(outcome);
            }
            self.cv.notify_all();
        }
    }

    fn wait(&self, cancel: Option<&AtomicBool>) -> Option<Result<(), String>> {
        let Ok(mut result) = self.result.lock() else {
            return Some(Err("The server stopped.".to_string()));
        };
        loop {
            if let Some(outcome) = result.clone() {
                return Some(outcome);
            }
            if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
                return None;
            }
            let Ok((next, _)) = self.cv.wait_timeout(result, Duration::from_millis(10)) else {
                return Some(Err("The server stopped.".to_string()));
            };
            result = next;
        }
    }
}

struct StartFailure {
    message: String,
    log: Vec<String>,
}

fn stopped_failure() -> StartFailure {
    StartFailure {
        message: "Stopped.".to_string(),
        log: Vec::new(),
    }
}

struct McpManager {
    running: HashMap<String, Arc<RunningServer>>,
    starting: HashMap<String, Arc<StartJob>>,
    errors: HashMap<String, String>,
    last_logs: HashMap<String, Vec<String>>,
    calls: HashMap<String, Arc<AtomicBool>>,
    imports: Vec<(String, PendingImport)>,
    gates: HashMap<String, Arc<TokenGate>>,
    signins: HashMap<String, Arc<AtomicBool>>,
    next_id: AtomicU64,
}

impl Default for McpManager {
    fn default() -> Self {
        Self {
            running: HashMap::new(),
            starting: HashMap::new(),
            errors: HashMap::new(),
            last_logs: HashMap::new(),
            calls: HashMap::new(),
            imports: Vec::new(),
            gates: HashMap::new(),
            signins: HashMap::new(),
            next_id: AtomicU64::new(1),
        }
    }
}

#[derive(Default, Clone)]
pub struct McpState {
    inner: Arc<Mutex<McpManager>>,
    file_lock: Arc<Mutex<()>>,
    shell_path: Arc<Mutex<Option<String>>>,
}

impl McpState {
    fn lock_manager(&self) -> Result<std::sync::MutexGuard<'_, McpManager>, AppError> {
        self.inner
            .lock()
            .map_err(|_| AppError::Internal("MCP servers are unavailable.".to_string()))
    }

    fn lock_file(&self) -> Result<std::sync::MutexGuard<'_, ()>, AppError> {
        self.file_lock
            .lock()
            .map_err(|_| AppError::Internal("MCP servers are unavailable.".to_string()))
    }

    fn gate_for(&self, id: &str) -> Result<Arc<TokenGate>, AppError> {
        let mut manager = self.lock_manager()?;
        Ok(manager
            .gates
            .entry(id.to_string())
            .or_insert_with(|| Arc::new(TokenGate::default()))
            .clone())
    }

    fn cancel_signin(&self, id: &str) {
        if let Ok(manager) = self.lock_manager()
            && let Some(flag) = manager.signins.get(id)
        {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

fn redact(text: &str, values: &BTreeMap<String, String>) -> String {
    let mut out = text.to_string();
    for value in values.values() {
        if value.chars().count() >= 4 {
            out = out.replace(value, "[hidden]");
        }
    }
    strip_terminal_codes(&out)
}

fn redact_value(value: &mut Value, values: &BTreeMap<String, String>) {
    match value {
        Value::String(text) => {
            *text = redact(text, values);
        }
        Value::Array(items) => {
            for item in items {
                redact_value(item, values);
            }
        }
        Value::Object(map) => {
            let keys: Vec<String> = map.keys().cloned().collect();
            let mut next = serde_json::Map::new();
            for key in keys {
                if let Some(mut item) = map.remove(&key) {
                    redact_value(&mut item, values);
                    next.insert(redact(&key, values), item);
                }
            }
            *map = next;
        }
        _ => {}
    }
}

fn redact_reply(mut reply: McpCallReply, values: &BTreeMap<String, String>) -> McpCallReply {
    redact_value(&mut reply.content, values);
    if let Some(mut structured) = reply.structured_content.take() {
        redact_value(&mut structured, values);
        reply.structured_content = Some(structured);
    }
    reply
}

fn redact_lines(lines: &[String], values: &BTreeMap<String, String>) -> Vec<String> {
    lines.iter().map(|line| redact(line, values)).collect()
}

fn sanitize_saved_values(
    existing: &BTreeMap<String, String>,
    inputs: &[McpValueInput],
) -> Result<BTreeMap<String, String>, AppError> {
    let mut values = BTreeMap::new();
    for item in inputs {
        let name = item.name.trim();
        if name.is_empty() || name.contains(['=', '\0', '\n', '\r']) || name.len() > 128 {
            return Err(AppError::Internal(
                "A value name must be one short name without spaces or '='.".to_string(),
            ));
        }
        let value = match &item.value {
            Some(value) => value.clone(),
            None => existing.get(name).cloned().unwrap_or_default(),
        };
        values.insert(name.to_string(), value);
    }
    Ok(values)
}

fn next_server_id(manager: &McpManager) -> String {
    let count = manager.next_id.fetch_add(1, Ordering::SeqCst);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!("mcp-{nanos:x}-{count:x}")
}

fn home_and_shell(app: &tauri::AppHandle) -> Result<(String, String), AppError> {
    let home = app.path().home_dir().map_err(|error| {
        AppError::Internal(format!("The home folder could not be found: {error}"))
    })?;
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "/bin/zsh".to_string());
    Ok((home.to_string_lossy().into_owned(), shell))
}

fn path_for_run(state: &McpState, home: &str, shell: &str, timeouts: Timeouts) -> String {
    let Ok(mut cache) = state.shell_path.lock() else {
        return join_path("", home);
    };
    if let Some(found) = cache.as_ref() {
        return found.clone();
    }
    let found = login_shell_path(shell, timeouts.shell).unwrap_or_default();
    let joined = join_path(&found, home);
    *cache = Some(joined.clone());
    joined
}

fn stderr_lines(stderr: &Arc<Mutex<VecDeque<String>>>) -> Vec<String> {
    stderr
        .lock()
        .map(|lines| lines.iter().cloned().collect())
        .unwrap_or_default()
}

fn combined_lines(session: &Session, stderr: &Arc<Mutex<VecDeque<String>>>) -> Vec<String> {
    let mut lines = session.stdout_noise_lines();
    lines.extend(stderr_lines(stderr));
    if lines.len() > MCP_LOG_MAX_LINES {
        let skip = lines.len() - MCP_LOG_MAX_LINES;
        lines.drain(0..skip);
    }
    lines
}

fn is_not_mcp_handshake_error(message: &str) -> bool {
    matches!(
        message,
        "The server stopped."
            | "The server didn't start in time."
            | "The server kept sending output that isn't MCP."
    )
}

fn auth_limits(timeouts: Timeouts) -> mcp_auth::AuthLimits {
    mcp_auth::AuthLimits {
        http: timeouts.start.min(Duration::from_secs(30)),
        ..mcp_auth::AuthLimits::default()
    }
}

fn http_limits(timeouts: Timeouts) -> HttpLimits {
    HttpLimits {
        start: timeouts.start,
        call: timeouts.call,
        delete: timeouts.stop_close,
        max_bytes: MCP_LINE_MAX_BYTES,
    }
}

fn redaction_values(
    values: &BTreeMap<String, String>,
    entry: Option<&McpSignInEntry>,
) -> BTreeMap<String, String> {
    let mut out = values.clone();
    if let Some(entry) = entry {
        if let Some(token) = &entry.access_token {
            out.insert("__access".to_string(), token.clone());
        }
        if let Some(token) = &entry.refresh_token {
            out.insert("__refresh".to_string(), token.clone());
        }
        if let Some(secret) = &entry.client_secret {
            out.insert("__secret".to_string(), secret.clone());
        }
    }
    out
}

fn add_secret(values: &mut BTreeMap<String, String>, name: &str, secret: &str) {
    if !secret.is_empty() {
        values.insert(name.to_string(), secret.to_string());
    }
}

fn add_address_secrets(values: &mut BTreeMap<String, String>, address: &str) {
    let Some((_, query)) = address.split_once('?') else {
        return;
    };
    let query = query.split('#').next().unwrap_or(query);
    for (index, pair) in query.split('&').enumerate() {
        let Some((_, value)) = pair.split_once('=') else {
            continue;
        };
        if value.is_empty() {
            continue;
        }
        add_secret(values, &format!("__query_raw_{index}"), value);
        let decoded = percent_decode(value);
        if decoded != value {
            add_secret(values, &format!("__query_decoded_{index}"), &decoded);
        }
    }
}

/// The online server whose sign-in is being stored, kept together for the guarded writes.
struct OnlineAuth<'a> {
    app: &'a tauri::AppHandle,
    state: &'a McpState,
    keys: &'a dyn KeyStore,
    id: &'a str,
    expected_url: &'a str,
}

/// Saves or deletes one sign-in only while the server still exists with the same origin.
/// Refresh writes also check that the saved entry still holds the refresh token it used.
fn store_entry_checked(
    auth: &OnlineAuth<'_>,
    require_refresh: Option<&str>,
    cancel: Option<&AtomicBool>,
    entry: Option<&McpSignInEntry>,
) -> Result<bool, AppError> {
    if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
        return Err(AppError::SignInCancelled);
    }
    let _guard = auth.state.lock_file()?;
    let file = read_config(auth.app)?;
    if !entry_save_allowed(
        &file,
        auth.id,
        auth.expected_url,
        auth.keys,
        require_refresh,
    )? {
        return Ok(false);
    }
    match entry {
        Some(value) => mcp_auth::save_entry(auth.keys, auth.id, value)?,
        None => mcp_auth::delete_entry(auth.keys, auth.id)?,
    }
    Ok(true)
}

fn entry_save_allowed(
    file: &McpFile,
    id: &str,
    expected_url: &str,
    keys: &dyn KeyStore,
    require_refresh: Option<&str>,
) -> Result<bool, AppError> {
    let Some(server) = file.servers.iter().find(|item| item.id == id) else {
        return Ok(false);
    };
    let Some(address) = server.address.as_deref() else {
        return Ok(false);
    };
    if !mcp_http::same_origin(address, expected_url) {
        return Ok(false);
    }
    if let Some(used) = require_refresh {
        let current = mcp_auth::load_entry(keys, id)?;
        if current
            .as_ref()
            .and_then(|item| item.refresh_token.as_deref())
            != Some(used)
        {
            return Ok(false);
        }
    }
    Ok(true)
}

fn clear_tokens_checked(
    app: &tauri::AppHandle,
    state: &McpState,
    keys: &dyn KeyStore,
    id: &str,
    expected_url: &str,
) -> Result<bool, AppError> {
    let _guard = state.lock_file()?;
    let file = read_config(app)?;
    let Some(server) = file.servers.iter().find(|item| item.id == id) else {
        return Ok(false);
    };
    let Some(address) = server.address.as_deref() else {
        return Ok(false);
    };
    if !mcp_http::same_origin(address, expected_url) {
        return Ok(false);
    }
    let Some(mut entry) = mcp_auth::load_entry(keys, id)? else {
        return Ok(false);
    };
    entry.access_token = None;
    entry.refresh_token = None;
    entry.expires_at_ms = None;
    mcp_auth::save_entry(keys, id, &entry)?;
    Ok(true)
}

impl mcp_auth::TokenStoreGuard for OnlineAuth<'_> {
    fn save(&self, entry: &McpSignInEntry) -> Result<bool, AppError> {
        store_entry_checked(self, None, None, Some(entry))
    }

    fn save_refresh(&self, entry: &McpSignInEntry, used_refresh: &str) -> Result<bool, AppError> {
        store_entry_checked(self, Some(used_refresh), None, Some(entry))
    }

    fn delete(&self, used_refresh: &str) -> Result<bool, AppError> {
        store_entry_checked(self, Some(used_refresh), None, None)
    }
}

fn update_auth_public(
    app: &tauri::AppHandle,
    state: &McpState,
    id: &str,
    signature: &str,
    auth: Option<McpAuthPublic>,
    bump_version: bool,
) -> bool {
    let Ok(_guard) = state.file_lock.lock() else {
        return false;
    };
    let Ok(mut file) = read_config(app) else {
        return false;
    };
    let Some(entry) = file.servers.iter_mut().find(|item| item.id == id) else {
        return false;
    };
    if config_signature(entry) != signature {
        return false;
    }
    let changed = entry.auth != auth;
    if !changed && !bump_version {
        return false;
    }
    entry.auth = auth;
    if bump_version {
        entry.auth_version = entry.auth_version.wrapping_add(1);
    }
    write_config(app, &file).is_ok()
}

fn bump_auth_version(app: &tauri::AppHandle, state: &McpState, id: &str, signature: &str) {
    let Ok(_guard) = state.file_lock.lock() else {
        return;
    };
    let Ok(mut file) = read_config(app) else {
        return;
    };
    if let Some(entry) = file.servers.iter_mut().find(|item| item.id == id)
        && config_signature(entry) == signature
    {
        entry.auth_version = entry.auth_version.wrapping_add(1);
        let _ = write_config(app, &file);
    }
}

fn start_failure_from_http(error: &HttpError, values: &BTreeMap<String, String>) -> StartFailure {
    let message = match error.kind {
        HttpErrorKind::Redirect => mcp_http::MCP_REDIRECT_MESSAGE.to_string(),
        HttpErrorKind::Timeout => mcp_http::MCP_TIMEOUT_MESSAGE.to_string(),
        HttpErrorKind::Closed => mcp_http::MCP_CONNECTION_CLOSED_MESSAGE.to_string(),
        HttpErrorKind::TooLarge => mcp_http::MCP_TOO_LARGE_MESSAGE.to_string(),
        HttpErrorKind::Stopped => "Stopped.".to_string(),
        HttpErrorKind::InsufficientScope => mcp_http::MCP_MORE_ACCESS_MESSAGE.to_string(),
        _ => error.message.clone(),
    };
    StartFailure {
        message: redact(&message, values),
        log: Vec::new(),
    }
}

fn quiet_failure() -> StartFailure {
    StartFailure {
        message: String::new(),
        log: Vec::new(),
    }
}

#[derive(Clone, Copy)]
struct StartContext<'a> {
    app: &'a tauri::AppHandle,
    state: &'a McpState,
    config: &'a McpServerConfig,
    saved_values: &'a BTreeMap<String, String>,
    signature: &'a str,
    timeouts: Timeouts,
    keys: &'a dyn KeyStore,
    verify: Option<&'a (dyn Fn() -> bool + Send + Sync)>,
}

fn start_online_once(ctx: &StartContext, job: &StartJob) -> Result<RunningServer, StartFailure> {
    let StartContext {
        app,
        state,
        config,
        saved_values,
        signature,
        timeouts,
        keys,
        verify,
    } = *ctx;
    if job.stopped() || verify.is_some_and(|check| !check()) {
        return Err(stopped_failure());
    }
    let Some(address) = config.address.as_deref() else {
        return Err(StartFailure {
            message: "Add an address.".to_string(),
            log: Vec::new(),
        });
    };
    let parsed = mcp_http::parse_address(address).map_err(|error| StartFailure {
        message: error.message(),
        log: Vec::new(),
    })?;
    let server_is_local = mcp_http::address_is_local(&parsed.text);
    let limits = http_limits(timeouts);
    let limits_auth = auth_limits(timeouts);
    let gate = state.gate_for(&config.id).map_err(|error| StartFailure {
        message: error.message(),
        log: Vec::new(),
    })?;
    let saved_headers = mcp_http::saved_headers(saved_values).map_err(|error| StartFailure {
        message: error.message(),
        log: Vec::new(),
    })?;
    let _ = saved_headers;
    let session = HttpSession::new(&parsed.text, saved_values).map_err(|error| StartFailure {
        message: error.message(),
        log: Vec::new(),
    })?;
    let session = Arc::new(session);
    let entry = mcp_auth::load_entry(keys, &config.id).unwrap_or(None);
    let mut redact_values = redaction_values(saved_values, entry.as_ref());
    add_address_secrets(&mut redact_values, &parsed.text);
    let has_key = mcp_http::has_authorization_header(saved_values);
    let auth = OnlineAuth {
        app,
        state,
        keys,
        id: &config.id,
        expected_url: &parsed.text,
    };
    let token_request = mcp_auth::TokenRequest {
        store: keys,
        id: &config.id,
        server_url: &parsed.text,
        now: now_ms(),
        failed_token: None,
        gate: &gate,
        limits: &limits_auth,
    };
    let mut bearer: Option<String> =
        match mcp_auth::token_for_request_with_saver(&token_request, &auth) {
            Ok(token) => token,
            Err(TokenError::SignInAgain) => {
                bump_auth_version(app, state, &config.id, signature);
                return Err(quiet_failure());
            }
            Err(error) => {
                return Err(StartFailure {
                    message: redact(&error.message(), &redact_values),
                    log: Vec::new(),
                });
            }
        };
    if let Some(token) = &bearer {
        add_secret(&mut redact_values, "__access_live", token);
    }
    let mut refreshed = false;
    let result: Result<Vec<McpToolDef>, HttpError> = (|| loop {
        let connect = session.connect(bearer.as_deref(), Some(&job.stop), &limits);
        if let Err(error) = connect {
            if error.kind == HttpErrorKind::Unauthorized {
                if has_key {
                    return Err(HttpError::plain(mcp_http::MCP_KEY_REFUSED_MESSAGE));
                }
                if bearer.is_some() && !refreshed {
                    switch_refresh(&auth, &mut bearer, &gate, &limits_auth, &mut redact_values)?;
                    refreshed = true;
                    continue;
                }
                return Err(error);
            }
            return Err(error);
        }
        let listed = session.list_tools(bearer.as_deref(), Some(&job.stop), &limits);
        match listed {
            Ok(tools) => return Ok(tools),
            Err(error)
                if error.kind == HttpErrorKind::Unauthorized && bearer.is_some() && !refreshed =>
            {
                switch_refresh(&auth, &mut bearer, &gate, &limits_auth, &mut redact_values)?;
                refreshed = true;
                continue;
            }
            Err(error) => return Err(error),
        }
    })();
    let tools = match result {
        Ok(tools) => tools,
        Err(error) if error.kind == HttpErrorKind::Unauthorized => {
            if has_key {
                return Err(StartFailure {
                    message: mcp_http::MCP_KEY_REFUSED_MESSAGE.to_string(),
                    log: Vec::new(),
                });
            }
            if bearer.is_some() {
                let _ = clear_tokens_checked(app, state, keys, &config.id, &parsed.text);
                bump_auth_version(app, state, &config.id, signature);
                return Err(quiet_failure());
            }
            let latest_entry = mcp_auth::load_entry(keys, &config.id).unwrap_or(None);
            let discovery = mcp_auth::discover_auth(
                &parsed.text,
                error.challenge.as_deref(),
                server_is_local,
                config.auth.as_ref(),
                latest_entry.as_ref(),
                &limits_auth,
            );
            match discovery {
                Ok(discovery) => {
                    update_auth_public(
                        app,
                        state,
                        &config.id,
                        signature,
                        Some(discovery.public),
                        true,
                    );
                    return Err(quiet_failure());
                }
                Err(mcp_auth::DiscoveryError::NotSupported) => {
                    return Err(StartFailure {
                        message: mcp_http::MCP_WANTS_KEY_MESSAGE.to_string(),
                        log: Vec::new(),
                    });
                }
                Err(mcp_auth::DiscoveryError::Message(message)) => {
                    return Err(StartFailure {
                        message: redact(&message, &redact_values),
                        log: Vec::new(),
                    });
                }
            }
        }
        Err(error) => return Err(start_failure_from_http(&error, &redact_values)),
    };
    if job.stopped() || verify.is_some_and(|check| !check()) {
        session.shutdown(&limits);
        return Err(stopped_failure());
    }
    if let Ok(_guard) = state.file_lock.lock()
        && let Ok(mut file) = read_config(app)
        && let Some(entry) = file.servers.iter_mut().find(|item| item.id == config.id)
        && config_signature(entry) == signature
    {
        entry.tools = tools;
        let _ = write_config(app, &file);
    }
    Ok(RunningServer {
        connection: RunningConnection::Online { session },
        stopping: Arc::new(AtomicBool::new(false)),
        values: saved_values.clone(),
    })
}

fn switch_refresh(
    auth: &OnlineAuth<'_>,
    bearer: &mut Option<String>,
    gate: &TokenGate,
    limits: &mcp_auth::AuthLimits,
    redact_values: &mut BTreeMap<String, String>,
) -> Result<(), HttpError> {
    let failed = bearer.clone();
    let request = mcp_auth::TokenRequest {
        store: auth.keys,
        id: auth.id,
        server_url: auth.expected_url,
        now: now_ms(),
        failed_token: failed.as_deref(),
        gate,
        limits,
    };
    match mcp_auth::token_for_request_with_saver(&request, auth) {
        Ok(Some(current)) => {
            add_secret(redact_values, "__access_live", &current);
            *bearer = Some(current);
            Ok(())
        }
        Ok(None) => {
            *bearer = None;
            Ok(())
        }
        Err(TokenError::SignInAgain) => Err(HttpError::message(
            HttpErrorKind::Unauthorized,
            "Sign in again to use its tools.",
        )),
        Err(error) => Err(HttpError::plain(error.message())),
    }
}

/// Start a server once: resolve program, spawn in its own group, handshake, list tools.
fn start_running_once(ctx: &StartContext, job: &StartJob) -> Result<RunningServer, StartFailure> {
    let StartContext {
        app,
        state,
        config,
        saved_values,
        signature,
        timeouts,
        keys: _,
        verify,
    } = *ctx;
    if job.stopped() || verify.is_some_and(|check| !check()) {
        return Err(stopped_failure());
    }
    if config.online() {
        return start_online_once(ctx, job);
    }
    let (home, shell) = match home_and_shell(app) {
        Ok(pair) => pair,
        Err(error) => {
            return Err(StartFailure {
                message: error.message(),
                log: Vec::new(),
            });
        }
    };
    let path_env = path_for_run(state, &home, &shell, timeouts);
    if job.stopped() {
        return Err(stopped_failure());
    }
    let resolved = match resolve_program(&config.program, &path_env, &home) {
        Ok(path) => path,
        Err(error) => {
            return Err(StartFailure {
                message: redact(&error.message(), saved_values),
                log: Vec::new(),
            });
        }
    };
    let args: Vec<String> = config
        .args
        .iter()
        .map(|arg| expand_tilde(arg, &home))
        .collect();
    let source_env: HashMap<String, String> = std::env::vars().collect();
    let env = build_server_env(&home, &path_env, saved_values, &source_env);
    if job.stopped() || verify.is_some_and(|check| !check()) {
        return Err(stopped_failure());
    }
    let spawned = match spawn_process(&resolved, &args, &home, &env) {
        Ok(spawned) => spawned,
        Err(error) => {
            return Err(StartFailure {
                message: redact(&error.message(), saved_values),
                log: Vec::new(),
            });
        }
    };
    let SpawnedProcess {
        pid,
        input,
        stdout,
        stderr,
        exited,
    } = spawned;
    let (session, events_rx) = Session::new(stdout, input, SessionLimits::default());
    job.set_proc(pid, Arc::clone(&session), Arc::clone(&exited));
    if job.stopped() {
        let close = Arc::clone(&session);
        terminate_process(pid, move || close.close_input(), &exited, timeouts);
        return Err(stopped_failure());
    }
    let deadline = Instant::now() + timeouts.start;
    let handshake = session.handshake(timeouts);
    if let Err(error) = handshake {
        let lines = combined_lines(&session, &stderr);
        let close = Arc::clone(&session);
        terminate_process(pid, move || close.close_input(), &exited, timeouts);
        if job.stopped() {
            return Err(stopped_failure());
        }
        let message = if is_not_mcp_handshake_error(&error) {
            NOT_MCP_MESSAGE.to_string()
        } else {
            error
        };
        return Err(StartFailure {
            message: redact(&message, saved_values),
            log: redact_lines(&lines, saved_values),
        });
    }
    let tools_result = session.list_tools(deadline);
    let tools = match tools_result {
        Ok(tools) => tools,
        Err(error) => {
            let lines = combined_lines(&session, &stderr);
            let close = Arc::clone(&session);
            terminate_process(pid, move || close.close_input(), &exited, timeouts);
            if job.stopped() {
                return Err(stopped_failure());
            }
            return Err(StartFailure {
                message: redact(&error.message, saved_values),
                log: redact_lines(&lines, saved_values),
            });
        }
    };
    if job.stopped() || verify.is_some_and(|check| !check()) {
        let close = Arc::clone(&session);
        terminate_process(pid, move || close.close_input(), &exited, timeouts);
        return Err(stopped_failure());
    }
    // Save the newest tool list, preserving the tools the person turned off.
    if let Ok(_guard) = state.file_lock.lock()
        && let Ok(mut file) = read_config(app)
        && let Some(entry) = file.servers.iter_mut().find(|item| item.id == config.id)
        && config_signature(entry) == signature
    {
        entry.tools = tools;
        let _ = write_config(app, &file);
    }
    let running = RunningServer {
        connection: RunningConnection::Local {
            session: Arc::clone(&session),
            pid,
            exited: Arc::clone(&exited),
            stderr: Arc::clone(&stderr),
        },
        stopping: Arc::new(AtomicBool::new(false)),
        values: saved_values.clone(),
    };
    let monitor_app = app.clone();
    let runtime_state = state.clone();
    let id = config.id.clone();
    let stopping = Arc::clone(&running.stopping);
    let values_for_monitor = saved_values.clone();
    let monitor_exited = Arc::clone(&exited);
    let monitor_session = Arc::clone(&session);
    let monitor_signature = signature.to_string();
    thread::spawn(move || {
        while let Ok(event) = events_rx.recv() {
            match event {
                SessionEvent::ToolsChanged => {
                    if stopping.load(Ordering::SeqCst) {
                        return;
                    }
                    let deadline = Instant::now() + timeouts.start;
                    if let Ok(tools) = monitor_session.list_tools(deadline)
                        && let Ok(_guard) = runtime_state.file_lock.lock()
                        && let Ok(mut file) = read_config(&monitor_app)
                        && let Some(entry) = file.servers.iter_mut().find(|item| item.id == id)
                        && config_signature(entry) == monitor_signature
                    {
                        entry.tools = tools;
                        let _ = write_config(&monitor_app, &file);
                    }
                }
                SessionEvent::Closed(message) => {
                    if stopping.load(Ordering::SeqCst) {
                        return;
                    }
                    let redacted = redact(&message, &values_for_monitor);
                    if let Ok(mut manager) = runtime_state.lock_manager() {
                        if let Some(server) = manager.running.remove(&id) {
                            let log = redact_lines(&server.log_lines(), &values_for_monitor);
                            manager.last_logs.insert(id.clone(), log);
                        }
                        manager.errors.insert(id.clone(), redacted);
                    }
                    // Stop a server whose output broke the protocol instead of leaving it behind.
                    let stop_session = Arc::clone(&monitor_session);
                    terminate_process(
                        pid,
                        move || stop_session.close_input(),
                        &monitor_exited,
                        timeouts,
                    );
                    return;
                }
            }
        }
    });
    Ok(running)
}

fn stop_running(state: &McpState, id: &str, timeouts: Timeouts, keep_log: bool) {
    let removed = state
        .lock_manager()
        .ok()
        .and_then(|mut manager| manager.running.remove(id));
    let Some(server) = removed else {
        return;
    };
    server.stopping.store(true, Ordering::SeqCst);
    let lines = server.log_lines();
    let redacted = redact_lines(&lines, &server.values);
    server.terminate(timeouts);
    if keep_log
        && !redacted.is_empty()
        && let Ok(mut manager) = state.lock_manager()
    {
        manager.last_logs.insert(id.to_string(), redacted);
    }
}

fn stop_starting(state: &McpState, id: &str, timeouts: Timeouts) {
    let job = state
        .lock_manager()
        .ok()
        .and_then(|mut manager| manager.starting.remove(id));
    let Some(job) = job else {
        return;
    };
    job.stop.store(true, Ordering::SeqCst);
    job.finish(Err("Stopped.".to_string()));
    let proc = job.proc.lock().ok().and_then(|mut slot| slot.take());
    if let Some(proc) = proc {
        let session = Arc::clone(&proc.session);
        terminate_process(
            proc.pid,
            move || session.close_input(),
            &proc.exited,
            timeouts,
        );
    }
}

fn stop_server_now(state: &McpState, id: &str, timeouts: Timeouts) {
    stop_starting(state, id, timeouts);
    stop_running(state, id, timeouts, true);
}

fn ensure_running_with<F>(
    state: &McpState,
    id: &str,
    values: &BTreeMap<String, String>,
    cancel: Option<&AtomicBool>,
    timeouts: Timeouts,
    verify: Option<Arc<dyn Fn() -> bool + Send + Sync>>,
    start: F,
) -> Result<Arc<RunningServer>, AppError>
where
    F: FnOnce(&StartJob) -> Result<RunningServer, StartFailure> + Send + 'static,
{
    let mut starter = Some(start);
    loop {
        enum Next {
            Ready(Arc<RunningServer>),
            Wait(Arc<StartJob>),
            Spawn(Arc<StartJob>),
        }
        let next = {
            let mut manager = state.lock_manager()?;
            if let Some(server) = manager.running.get(id).cloned() {
                if &server.values == values {
                    Next::Ready(server)
                } else {
                    manager.running.remove(id);
                    drop(manager);
                    server.terminate(timeouts);
                    continue;
                }
            } else if let Some(job) = manager.starting.get(id) {
                Next::Wait(Arc::clone(job))
            } else {
                let job = Arc::new(StartJob::new());
                manager.starting.insert(id.to_string(), Arc::clone(&job));
                Next::Spawn(job)
            }
        };
        let job = match next {
            Next::Ready(server) => return Ok(server),
            Next::Wait(job) => job,
            Next::Spawn(job) => {
                let Some(starter) = starter.take() else {
                    return Err(AppError::Internal("The server stopped.".to_string()));
                };
                let thread_state = state.clone();
                let thread_job = Arc::clone(&job);
                let thread_id = id.to_string();
                let thread_verify = verify.clone();
                thread::spawn(move || {
                    let result = starter(&thread_job);
                    let stopped = thread_job.stopped()
                        || thread_verify.as_ref().is_some_and(|check| !check());
                    match result {
                        Ok(server) if !stopped => {
                            let mut leftover = None;
                            let inserted = match thread_state.lock_manager() {
                                Ok(mut manager)
                                    if manager.starting.get(&thread_id).is_some_and(
                                        |current| Arc::ptr_eq(current, &thread_job),
                                    ) =>
                                {
                                    manager.starting.remove(&thread_id);
                                    manager.errors.remove(&thread_id);
                                    manager.last_logs.remove(&thread_id);
                                    manager.running.insert(thread_id.clone(), Arc::new(server));
                                    true
                                }
                                _ => {
                                    leftover = Some(server);
                                    false
                                }
                            };
                            if let Some(server) = leftover {
                                server.terminate(timeouts);
                            }
                            thread_job.finish(if inserted {
                                Ok(())
                            } else {
                                Err("Stopped.".to_string())
                            });
                        }
                        Ok(server) => {
                            server.terminate(timeouts);
                            if let Ok(mut manager) = thread_state.lock_manager()
                                && manager
                                    .starting
                                    .get(&thread_id)
                                    .is_some_and(|current| Arc::ptr_eq(current, &thread_job))
                            {
                                manager.starting.remove(&thread_id);
                            }
                            thread_job.finish(Err("Stopped.".to_string()));
                        }
                        Err(failure) => {
                            let message = if stopped {
                                "Stopped.".to_string()
                            } else {
                                failure.message
                            };
                            if let Ok(mut manager) = thread_state.lock_manager()
                                && manager
                                    .starting
                                    .get(&thread_id)
                                    .is_some_and(|current| Arc::ptr_eq(current, &thread_job))
                            {
                                manager.starting.remove(&thread_id);
                                if !stopped && !message.is_empty() {
                                    manager.errors.insert(thread_id.clone(), message.clone());
                                    manager.last_logs.insert(thread_id.clone(), failure.log);
                                }
                            }
                            thread_job.finish(Err(message));
                        }
                    }
                });
                job
            }
        };
        match job.wait(cancel) {
            None => return Err(AppError::Internal("Stopped.".to_string())),
            Some(Ok(())) => {
                if let Ok(manager) = state.lock_manager()
                    && let Some(server) = manager.running.get(id).cloned()
                {
                    return Ok(server);
                }
            }
            Some(Err(message)) => return Err(AppError::Internal(message)),
        }
    }
}

fn config_allows_run(file: &McpFile, id: &str, signature: &str) -> bool {
    file.servers
        .iter()
        .find(|item| item.id == id)
        .is_some_and(|entry| entry.on && config_signature(entry) == signature)
}

fn config_is_current(app: &tauri::AppHandle, state: &McpState, id: &str, signature: &str) -> bool {
    let Ok(_guard) = state.file_lock.lock() else {
        return false;
    };
    let Ok(file) = read_config(app) else {
        return false;
    };
    config_allows_run(&file, id, signature)
}

fn ensure_actual_start(
    app: &tauri::AppHandle,
    state: &McpState,
    config: &McpServerConfig,
    values: &BTreeMap<String, String>,
    keys: &KeychainStore,
    cancel: Option<&AtomicBool>,
    timeouts: Timeouts,
) -> Result<Arc<RunningServer>, AppError> {
    let signature = config_signature(config);
    let app_clone = app.clone();
    let config_clone = config.clone();
    let values_clone = values.clone();
    let state_clone = state.clone();
    let keys_clone = keys.clone();
    let verify_app = app.clone();
    let verify_state = state.clone();
    let verify_id = config.id.clone();
    let verify_signature = signature.clone();
    let verify: Option<Arc<dyn Fn() -> bool + Send + Sync>> = Some(Arc::new(move || {
        config_is_current(&verify_app, &verify_state, &verify_id, &verify_signature)
    }));
    let verify_in_start = verify.clone();
    ensure_running_with(
        state,
        &config.id,
        values,
        cancel,
        timeouts,
        verify,
        move |job| {
            let ctx = StartContext {
                app: &app_clone,
                state: &state_clone,
                config: &config_clone,
                saved_values: &values_clone,
                signature: &signature,
                timeouts,
                keys: &keys_clone,
                verify: verify_in_start.as_ref().map(|item| item.as_ref()),
            };
            start_running_once(&ctx, job)
        },
    )
}

fn check_server_now(
    app: &tauri::AppHandle,
    state: &McpState,
    config: &McpServerConfig,
    values: &BTreeMap<String, String>,
    keys: &KeychainStore,
    timeouts: Timeouts,
) -> Result<(), AppError> {
    let new_signature = config_signature(config);
    if !config.online() && config.accepted.as_deref() != Some(new_signature.as_str()) {
        return Err(AppError::Internal(
            "Grapple hasn't been allowed to run this command yet.".to_string(),
        ));
    }
    ensure_actual_start(app, state, config, values, keys, None, timeouts).map(|_| ())
}

fn record_error(state: &McpState, id: &str, values: &BTreeMap<String, String>, message: &str) {
    if message.is_empty() || message == "Stopped." {
        return;
    }
    let redacted = redact(message, values);
    if let Ok(mut manager) = state.lock_manager() {
        manager.errors.insert(id.to_string(), redacted);
    }
}

fn update_config<T, F>(app: &tauri::AppHandle, state: &McpState, change: F) -> Result<T, AppError>
where
    F: FnOnce(&mut McpFile) -> Result<T, AppError>,
{
    let _guard = state.lock_file()?;
    let mut file = read_config(app)?;
    let value = change(&mut file)?;
    write_config(app, &file)?;
    Ok(value)
}

fn server_view(
    config: &McpServerConfig,
    running: Option<&RunningServer>,
    error: Option<&str>,
    log: Option<&str>,
    entry: Option<&McpSignInEntry>,
) -> McpServerView {
    let off: std::collections::HashSet<&str> =
        config.tools_off.iter().map(String::as_str).collect();
    let online = config.online();
    let has_key = config
        .values
        .iter()
        .any(|name| name.eq_ignore_ascii_case("authorization"));
    let auth_state = if online {
        mcp_auth::auth_state_for(config.auth.as_ref(), entry, has_key).map(ToString::to_string)
    } else {
        None
    };
    let auth_site = if online {
        mcp_auth::authorization_server_host(config.auth.as_ref(), entry)
    } else {
        None
    };
    McpServerView {
        id: config.id.clone(),
        name: config.name.clone(),
        program: config.program.clone(),
        args: config.args.clone(),
        address: config.address.clone(),
        display_address: config.display_address(),
        online,
        on: config.on,
        values: config.values.clone(),
        tools: config
            .tools
            .iter()
            .map(|tool| McpToolView {
                name: tool.name.clone(),
                description: tool.description.clone(),
                input_schema: tool.input_schema.clone(),
                on: !off.contains(tool.name.as_str()),
            })
            .collect(),
        running: running.is_some(),
        auth_state,
        auth_site,
        error: error.map(ToString::to_string),
        log: log.map(ToString::to_string),
    }
}

fn list_from_config(
    file: &McpFile,
    state: &McpState,
    keys: &dyn KeyStore,
) -> Result<McpListResponse, AppError> {
    let mut entries: HashMap<String, McpSignInEntry> = HashMap::new();
    for config in &file.servers {
        if config.online()
            && let Ok(Some(entry)) = mcp_auth::load_entry(keys, &config.id)
        {
            entries.insert(config.id.clone(), entry);
        }
    }
    let manager = state.lock_manager()?;
    let mut servers = Vec::new();
    for config in &file.servers {
        let running = manager.running.get(&config.id);
        let live_log = running.filter(|_| !config.online()).map(|server| {
            let lines = redact_lines(&server.log_lines(), &server.values);
            lines.join("\n")
        });
        let stored_log = if config.online() {
            None
        } else {
            manager
                .last_logs
                .get(&config.id)
                .map(|lines| lines.join("\n"))
        };
        let log = live_log.or(stored_log).filter(|text| !text.is_empty());
        let error = manager.errors.get(&config.id).cloned();
        servers.push(server_view(
            config,
            running.map(|server| server.as_ref()),
            error.as_deref(),
            log.as_deref(),
            entries.get(&config.id),
        ));
    }
    Ok(McpListResponse {
        servers,
        config_error: None,
        declined: None,
    })
}

fn list_servers(
    app: &tauri::AppHandle,
    state: &McpState,
    keys: &dyn KeyStore,
) -> Result<McpListResponse, AppError> {
    let file = match read_config(app) {
        Ok(file) => file,
        Err(error) => {
            return Ok(McpListResponse {
                servers: Vec::new(),
                config_error: Some(error.message()),
                declined: None,
            });
        }
    };
    list_from_config(&file, state, keys)
}

// ---------- Commands ----------

async fn blocking<T, F>(task: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| AppError::Internal(format!("The MCP task failed: {error}")))?
}

fn online_signature(address: &str, value_names: &[String]) -> String {
    sha256_hex(&format!("url\0{address}\0{}", value_names.join("\0")))
}

fn sanitize_header_values(
    existing: &BTreeMap<String, String>,
    inputs: &[McpValueInput],
) -> Result<BTreeMap<String, String>, AppError> {
    let mut values = BTreeMap::new();
    let mut seen = std::collections::HashSet::new();
    for item in inputs {
        let name = item.name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::Internal("Add a name for each value.".to_string()));
        }
        mcp_http::validate_header_name(&name)?;
        if !seen.insert(name.to_ascii_lowercase()) {
            return Err(AppError::Internal(format!(
                "There are two values named {name}."
            )));
        }
        let value = match &item.value {
            Some(value) => value.clone(),
            None => match existing.get(&name) {
                Some(previous) => previous.clone(),
                None => continue,
            },
        };
        mcp_http::validate_header_value(&value)?;
        values.insert(name, value);
    }
    Ok(values)
}

#[tauri::command]
pub async fn mcp_list(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
    store: tauri::State<'_, KeychainStore>,
) -> Result<McpListResponse, AppError> {
    let state = state.inner().clone();
    let keys = store.inner().clone();
    blocking(move || list_servers(&app, &state, &keys)).await
}

#[tauri::command]
pub async fn mcp_save_server(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
    store: tauri::State<'_, KeychainStore>,
    input: McpSaveInput,
) -> Result<McpListResponse, AppError> {
    let state = state.inner().clone();
    let keys = store.inner().clone();
    blocking(move || {
        let file = read_config(&app)?;
        let existing_index = input
            .id
            .as_ref()
            .and_then(|id| file.servers.iter().position(|item| item.id == *id));
        let existing = existing_index.map(|index| file.servers[index].clone());
        let name = input.name.trim().to_string();
        if name.is_empty() || name.chars().count() > 40 {
            return Err(AppError::Internal(
                "Use a name of 1 to 40 characters.".to_string(),
            ));
        }
        if file
            .servers
            .iter()
            .any(|item| item.name == name && Some(&item.id) != existing.as_ref().map(|old| &old.id))
        {
            return Err(AppError::Internal(format!(
                "There's already a server named {name}."
            )));
        }
        let online_input = input
            .address
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let wants_online = online_input.is_some();
        if let Some(old) = &existing
            && old.online() != wants_online
        {
            return Err(AppError::Internal("Add a new server for that.".to_string()));
        }
        let (program, args, address, parsed_address, display_address) =
            if let Some(raw) = online_input {
                if raw.len() > 4096 {
                    return Err(AppError::Internal("That address is too long.".to_string()));
                }
                let parsed = mcp_http::parse_address(raw)?;
                (
                    String::new(),
                    Vec::new(),
                    Some(parsed.text.clone()),
                    Some(parsed.text.clone()),
                    Some(parsed.display.clone()),
                )
            } else {
                let program = input.program.trim().to_string();
                if program.is_empty() {
                    return Err(AppError::Internal("Add the program to run.".to_string()));
                }
                if input.args.iter().any(|arg| arg.len() > 4096) || program.len() > 4096 {
                    return Err(AppError::Internal("That command is too long.".to_string()));
                }
                (program, input.args.clone(), None, None, None)
            };
        let origin_changed = existing
            .as_ref()
            .filter(|old| old.online())
            .is_some_and(|old| {
                let old_address = old.address.as_deref().unwrap_or("");
                let new_address = parsed_address.as_deref().unwrap_or("");
                !mcp_http::same_origin(old_address, new_address)
            });
        let same_origin_existing = existing
            .as_ref()
            .filter(|old| old.online() && !origin_changed);
        let existing_values = if origin_changed {
            BTreeMap::new()
        } else {
            existing
                .as_ref()
                .map(|old| keys::mcp_values_get(&keys, &old.id))
                .transpose()?
                .unwrap_or_default()
        };
        let values = if wants_online {
            sanitize_header_values(&existing_values, &input.values)?
        } else {
            sanitize_saved_values(&existing_values, &input.values)?
        };
        let value_names: Vec<String> = values.keys().cloned().collect();
        let signature = if wants_online {
            online_signature(parsed_address.as_deref().unwrap_or(""), &value_names)
        } else {
            command_signature(&program, &args, &value_names)
        };
        let id = match &existing {
            Some(old) => old.id.clone(),
            None => {
                let guard = state.lock_manager()?;
                next_server_id(&guard)
            }
        };
        let keep_tools = existing
            .as_ref()
            .is_some_and(|old| config_signature(old) == signature);
        let candidate = McpServerConfig {
            id: id.clone(),
            name: name.clone(),
            program: program.clone(),
            args: args.clone(),
            address: address.clone(),
            on: existing.as_ref().map(|old| old.on).unwrap_or(true),
            values: value_names.clone(),
            tools_off: existing
                .as_ref()
                .map(|old| old.tools_off.clone())
                .unwrap_or_default(),
            tools: if keep_tools {
                existing
                    .as_ref()
                    .map(|old| old.tools.clone())
                    .unwrap_or_default()
            } else {
                Vec::new()
            },
            accepted: if wants_online {
                None
            } else {
                Some(signature.clone())
            },
            auth: if wants_online {
                same_origin_existing.and_then(|old| old.auth.clone())
            } else {
                None
            },
            auth_version: if wants_online {
                if origin_changed {
                    existing
                        .as_ref()
                        .map(|old| old.auth_version.wrapping_add(1))
                        .unwrap_or(0)
                } else {
                    existing.as_ref().map(|old| old.auth_version).unwrap_or(0)
                }
            } else {
                existing.as_ref().map(|old| old.auth_version).unwrap_or(0)
            },
        };
        let previous_auth_raw = if origin_changed {
            keys::mcp_auth_get(&keys, &id)?
        } else {
            None
        };
        let confirm = TauriConfirm { app: app.clone() };
        let outcome = guarded_save(existing.as_ref(), &candidate, &confirm, || {
            let _guard = state.lock_file()?;
            let mut fresh = read_config(&app)?;
            let fresh_index = match &existing {
                Some(old) => Some(
                    fresh
                        .servers
                        .iter()
                        .position(|item| item.id == old.id)
                        .ok_or_else(|| AppError::Internal("That server is gone.".to_string()))?,
                ),
                None => None,
            };
            if fresh.servers.iter().any(|item| {
                item.name == name && Some(&item.id) != existing.as_ref().map(|old| &old.id)
            }) {
                return Err(AppError::Internal(format!(
                    "There's already a server named {name}."
                )));
            }
            let mut candidate = candidate.clone();
            let fresh_existing = fresh_index.map(|index| fresh.servers[index].clone());
            candidate.on = fresh_existing.as_ref().map(|old| old.on).unwrap_or(true);
            candidate.tools_off = fresh_existing
                .as_ref()
                .map(|old| old.tools_off.clone())
                .unwrap_or_default();
            candidate.tools = if fresh_existing
                .as_ref()
                .is_some_and(|old| config_signature(old) == signature)
            {
                fresh_existing
                    .as_ref()
                    .map(|old| old.tools.clone())
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            store_saved_credentials(&keys, &id, &values, origin_changed)?;
            match fresh_index {
                Some(index) => fresh.servers[index] = candidate.clone(),
                None => fresh.servers.push(candidate.clone()),
            }
            if let Err(error) = write_config(&app, &fresh) {
                let _ = matching_values_store(&keys, &id, &existing_values);
                if origin_changed {
                    if let Some(raw) = &previous_auth_raw {
                        let _ = keys::mcp_auth_set(&keys, &id, raw);
                    } else {
                        let _ = keys::mcp_auth_delete(&keys, &id);
                    }
                }
                return Err(error);
            }
            Ok(candidate)
        })?;
        let declined = outcome.is_none();
        if let Some(candidate) = outcome {
            let timeouts = Timeouts::default();
            state.cancel_signin(&id);
            stop_server_now(&state, &id, timeouts);
            if candidate.on
                && let Err(error) =
                    check_server_now(&app, &state, &candidate, &values, &keys, timeouts)
            {
                record_error(&state, &id, &values, &error.message());
            }
        }
        let _ = display_address;
        let list = list_servers(&app, &state, &keys)?;
        if declined {
            Ok(McpListResponse {
                declined: Some(true),
                ..list
            })
        } else {
            Ok(list)
        }
    })
    .await
}

fn matching_values_store(
    keys: &dyn KeyStore,
    id: &str,
    previous: &BTreeMap<String, String>,
) -> Result<(), AppError> {
    if previous.is_empty() {
        keys::mcp_values_delete(keys, id)
    } else {
        keys::mcp_values_set(keys, id, previous)
    }
}

fn store_saved_credentials(
    keys: &dyn KeyStore,
    id: &str,
    values: &BTreeMap<String, String>,
    origin_changed: bool,
) -> Result<(), AppError> {
    if values.is_empty() {
        keys::mcp_values_delete(keys, id)?;
    } else {
        keys::mcp_values_set(keys, id, values)?;
    }
    if origin_changed {
        keys::mcp_auth_delete(keys, id)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn mcp_toggle_server(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
    store: tauri::State<'_, KeychainStore>,
    id: String,
    on: bool,
) -> Result<McpListResponse, AppError> {
    let state = state.inner().clone();
    let keys = store.inner().clone();
    blocking(move || {
        let config = update_config(&app, &state, |file| {
            let Some(entry) = file.servers.iter_mut().find(|item| item.id == id) else {
                return Err(AppError::Internal("That server is gone.".to_string()));
            };
            entry.on = on;
            Ok(entry.clone())
        })?;
        let timeouts = Timeouts::default();
        if !on {
            state.cancel_signin(&id);
            stop_starting(&state, &id, timeouts);
            stop_running(&state, &id, timeouts, true);
            if let Ok(mut manager) = state.lock_manager() {
                manager.errors.remove(&id);
            }
        } else {
            let values = keys::mcp_values_get(&keys, &id)?;
            if let Err(error) = check_server_now(&app, &state, &config, &values, &keys, timeouts) {
                record_error(&state, &id, &values, &error.message());
            }
        }
        list_servers(&app, &state, &keys)
    })
    .await
}

#[tauri::command]
pub async fn mcp_toggle_tool(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
    store: tauri::State<'_, KeychainStore>,
    id: String,
    tool: String,
    on: bool,
) -> Result<McpListResponse, AppError> {
    let state = state.inner().clone();
    let keys = store.inner().clone();
    blocking(move || {
        update_config(&app, &state, |file| {
            let Some(entry) = file.servers.iter_mut().find(|item| item.id == id) else {
                return Err(AppError::Internal("That server is gone.".to_string()));
            };
            entry.tools_off.retain(|name| name != &tool);
            if !on {
                entry.tools_off.push(tool.clone());
            }
            Ok(())
        })?;
        list_servers(&app, &state, &keys)
    })
    .await
}

#[tauri::command]
pub async fn mcp_remove_server(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
    store: tauri::State<'_, KeychainStore>,
    id: String,
) -> Result<McpListResponse, AppError> {
    let state = state.inner().clone();
    let keys = store.inner().clone();
    blocking(move || {
        state.cancel_signin(&id);
        {
            let _guard = state.lock_file()?;
            let mut file = read_config(&app)?;
            file.servers.retain(|item| item.id != id);
            write_config(&app, &file)?;
            keys::mcp_values_delete(&keys, &id)?;
            keys::mcp_auth_delete(&keys, &id)?;
        }
        let timeouts = Timeouts::default();
        stop_starting(&state, &id, timeouts);
        stop_running(&state, &id, timeouts, false);
        if let Ok(mut manager) = state.lock_manager() {
            manager.errors.remove(&id);
            manager.last_logs.remove(&id);
            manager.gates.remove(&id);
            manager.signins.remove(&id);
        }
        list_servers(&app, &state, &keys)
    })
    .await
}

#[tauri::command]
pub async fn mcp_check_server(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
    store: tauri::State<'_, KeychainStore>,
    id: String,
) -> Result<McpListResponse, AppError> {
    let state = state.inner().clone();
    let keys = store.inner().clone();
    blocking(move || {
        let file = read_config(&app)?;
        let Some(config) = file.servers.iter().find(|item| item.id == id).cloned() else {
            return Err(AppError::Internal("That server is gone.".to_string()));
        };
        let values = keys::mcp_values_get(&keys, &id)?;
        let timeouts = Timeouts::default();
        stop_server_now(&state, &id, timeouts);
        if let Err(error) = check_server_now(&app, &state, &config, &values, &keys, timeouts) {
            record_error(&state, &id, &values, &error.message());
        }
        list_servers(&app, &state, &keys)
    })
    .await
}

#[tauri::command]
pub async fn mcp_server_ready(
    app: tauri::AppHandle,
    server_id: String,
    tool: String,
    store: tauri::State<'_, KeychainStore>,
) -> Result<McpServerReady, AppError> {
    let keys = store.inner().clone();
    blocking(move || {
        let file = read_config(&app)?;
        let Some(config) = file.servers.iter().find(|item| item.id == server_id) else {
            return Ok(McpServerReady {
                ok: false,
                signature: None,
                error: Some("That server was removed.".to_string()),
            });
        };
        if !config.on {
            return Ok(McpServerReady {
                ok: false,
                signature: None,
                error: Some("That server is turned off.".to_string()),
            });
        }
        let new_signature = config_signature(config);
        if !config.online() && config.accepted.as_deref() != Some(new_signature.as_str()) {
            return Ok(McpServerReady {
                ok: false,
                signature: None,
                error: Some("Grapple hasn't been allowed to run this command yet.".to_string()),
            });
        }
        if config.online() {
            let has_key = config
                .values
                .iter()
                .any(|name| name.eq_ignore_ascii_case("authorization"));
            if !has_key {
                let entry = mcp_auth::load_entry(&keys, &server_id)?;
                let state_now =
                    mcp_auth::auth_state_for(config.auth.as_ref(), entry.as_ref(), false);
                if matches!(
                    state_now,
                    Some("sign_in") | Some("sign_in_again") | Some("needs_client_id")
                ) {
                    let message = if state_now == Some("sign_in_again") {
                        format!(
                            "Sign in to {} again in Settings > MCP servers.",
                            config.name
                        )
                    } else {
                        format!("Sign in to {} in Settings > MCP servers.", config.name)
                    };
                    return Ok(McpServerReady {
                        ok: false,
                        signature: None,
                        error: Some(message),
                    });
                }
            }
        }
        let Some(tool_def) = config.tools.iter().find(|item| item.name == tool) else {
            return Ok(McpServerReady {
                ok: false,
                signature: None,
                error: Some("That tool is gone.".to_string()),
            });
        };
        if config.tools_off.iter().any(|name| name == &tool) {
            return Ok(McpServerReady {
                ok: false,
                signature: None,
                error: Some("That tool is turned off.".to_string()),
            });
        }
        Ok(McpServerReady {
            ok: true,
            signature: Some(tool_signature(config, tool_def)),
            error: None,
        })
    })
    .await
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpCallRequest {
    pub call_id: String,
    pub server_id: String,
    pub tool: String,
    pub arguments: Value,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

fn http_error_message(error: &HttpError) -> String {
    match error.kind {
        HttpErrorKind::Redirect => mcp_http::MCP_REDIRECT_MESSAGE.to_string(),
        HttpErrorKind::Timeout => mcp_http::MCP_TIMEOUT_MESSAGE.to_string(),
        HttpErrorKind::Closed => mcp_http::MCP_CONNECTION_CLOSED_MESSAGE.to_string(),
        HttpErrorKind::TooLarge => mcp_http::MCP_TOO_LARGE_MESSAGE.to_string(),
        HttpErrorKind::Stopped => "Stopped.".to_string(),
        HttpErrorKind::InsufficientScope => mcp_http::MCP_MORE_ACCESS_MESSAGE.to_string(),
        HttpErrorKind::Unauthorized => error.message.clone(),
        _ => error.message.clone(),
    }
}

fn record_step_up_scopes(
    app: &tauri::AppHandle,
    state: &McpState,
    id: &str,
    challenge: Option<&str>,
) {
    let Some(challenge) = challenge else {
        return;
    };
    let parsed = mcp_auth::parse_challenge(challenge);
    let Some(scope_text) = parsed.scope else {
        return;
    };
    let extra = mcp_auth::scopes_from_text(&scope_text);
    if extra.is_empty() {
        return;
    }
    let Ok(_guard) = state.file_lock.lock() else {
        return;
    };
    let Ok(mut file) = read_config(app) else {
        return;
    };
    if let Some(entry) = file.servers.iter_mut().find(|item| item.id == id)
        && let Some(auth) = entry.auth.as_mut()
    {
        for scope in extra {
            if !auth.scopes.contains(&scope) {
                auth.scopes.push(scope);
            }
        }
        let _ = write_config(app, &file);
    }
}

#[tauri::command]
pub async fn mcp_call(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
    store: tauri::State<'_, KeychainStore>,
    request: McpCallRequest,
) -> Result<McpCallResponse, AppError> {
    let state = state.inner().clone();
    let keys = store.inner().clone();
    blocking(move || {
        let McpCallRequest {
            call_id,
            server_id,
            tool,
            arguments,
            timeout_ms,
        } = request;
        if !arguments.is_object() {
            return Ok(McpCallResponse {
                ok: false,
                reply: None,
                error: Some("The input must be an object.".to_string()),
            });
        }
        let file = read_config(&app)?;
        let Some(config) = file
            .servers
            .iter()
            .find(|item| item.id == server_id)
            .cloned()
        else {
            return Ok(McpCallResponse {
                ok: false,
                reply: None,
                error: Some("That server was removed.".to_string()),
            });
        };
        if !config.on {
            return Ok(McpCallResponse {
                ok: false,
                reply: None,
                error: Some("That server is turned off.".to_string()),
            });
        }
        if !config.online()
            && config.accepted.as_deref() != Some(config_signature(&config).as_str())
        {
            return Ok(McpCallResponse {
                ok: false,
                reply: None,
                error: Some("Grapple hasn't been allowed to run this command yet.".to_string()),
            });
        }
        let values = keys::mcp_values_get(&keys, &server_id)?;
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut manager = state.lock_manager()?;
            manager.calls.insert(call_id.clone(), Arc::clone(&cancel));
        }
        let timeouts = Timeouts::default();
        let running = match ensure_actual_start(
            &app,
            &state,
            &config,
            &values,
            &keys,
            Some(&cancel),
            timeouts,
        ) {
            Ok(running) => running,
            Err(error) => {
                if let Ok(mut manager) = state.lock_manager() {
                    manager.calls.remove(&call_id);
                }
                let raw = error.message();
                let message = if raw.is_empty() {
                    format!(
                        "Sign in to {} again in Settings > MCP servers.",
                        config.name
                    )
                } else {
                    redact(&raw, &values)
                };
                return Ok(McpCallResponse {
                    ok: false,
                    reply: None,
                    error: Some(message),
                });
            }
        };
        let timeout = timeout_ms
            .map(|ms| Duration::from_millis(ms.clamp(1_000, MCP_CALL_TIMEOUT_MS)))
            .unwrap_or(Duration::from_millis(MCP_CALL_TIMEOUT_MS));
        let entry = if config.online() {
            mcp_auth::load_entry(&keys, &server_id).unwrap_or(None)
        } else {
            None
        };
        let mut redact_values = redaction_values(&values, entry.as_ref());
        if config.online()
            && let Some(address) = config.address.as_deref()
        {
            add_address_secrets(&mut redact_values, address);
        }
        let sign_in_again = format!(
            "Sign in to {} again in Settings > MCP servers.",
            config.name
        );
        let outcome: Result<McpCallReply, String> = if let Some(http) = running.http_session() {
            (|| -> Result<McpCallReply, String> {
                let address = config.address.clone().unwrap_or_default();
                let limits = http_limits(timeouts);
                let auth_limits = auth_limits(timeouts);
                let gate = state
                    .gate_for(&server_id)
                    .map_err(|error| error.message())?;
                let schema = config
                    .tools
                    .iter()
                    .find(|item| item.name == tool)
                    .map(|item| item.input_schema.clone());
                let auth = OnlineAuth {
                    app: &app,
                    state: &state,
                    keys: &keys,
                    id: &server_id,
                    expected_url: &address,
                };
                let token_request = mcp_auth::TokenRequest {
                    store: &keys,
                    id: &server_id,
                    server_url: &address,
                    now: now_ms(),
                    failed_token: None,
                    gate: &gate,
                    limits: &auth_limits,
                };
                let mut bearer = match mcp_auth::token_for_request_with_saver(&token_request, &auth)
                {
                    Ok(token) => token,
                    Err(TokenError::SignInAgain) => {
                        bump_auth_version(&app, &state, &server_id, &config_signature(&config));
                        return Err(sign_in_again.clone());
                    }
                    Err(error) => {
                        return Err(redact(&error.message(), &redact_values));
                    }
                };
                if let Some(token) = &bearer {
                    add_secret(&mut redact_values, "__access_call", token);
                }
                let call_limits = HttpLimits {
                    call: timeout,
                    ..limits
                };
                let mut replied = http.call_tool(
                    &tool,
                    &arguments,
                    schema.as_ref(),
                    bearer.as_deref(),
                    &cancel,
                    &call_limits,
                );
                if let Err(error) = &replied
                    && error.kind == HttpErrorKind::Unauthorized
                    && bearer.is_some()
                {
                    let refresh_request = mcp_auth::TokenRequest {
                        store: &keys,
                        id: &server_id,
                        server_url: &address,
                        now: now_ms(),
                        failed_token: bearer.as_deref(),
                        gate: &gate,
                        limits: &auth_limits,
                    };
                    match mcp_auth::token_for_request_with_saver(&refresh_request, &auth) {
                        Ok(Some(fresh)) => {
                            add_secret(&mut redact_values, "__access_refresh", &fresh);
                            bearer = Some(fresh.clone());
                            replied = http.call_tool(
                                &tool,
                                &arguments,
                                schema.as_ref(),
                                Some(&fresh),
                                &cancel,
                                &call_limits,
                            );
                        }
                        Ok(None) => {
                            replied = Err(HttpError::plain(sign_in_again.clone()));
                        }
                        Err(TokenError::SignInAgain) => {
                            bump_auth_version(&app, &state, &server_id, &config_signature(&config));
                            replied = Err(HttpError::plain(sign_in_again.clone()));
                        }
                        Err(error) => {
                            replied =
                                Err(HttpError::plain(redact(&error.message(), &redact_values)));
                        }
                    }
                }
                match replied {
                    Ok(reply) => Ok(McpCallReply {
                        content: reply.content,
                        structured_content: reply.structured_content,
                        is_error: reply.is_error,
                    }),
                    Err(error) if error.kind == HttpErrorKind::InsufficientScope => {
                        record_step_up_scopes(&app, &state, &server_id, error.challenge.as_deref());
                        Err(mcp_http::MCP_MORE_ACCESS_MESSAGE.to_string())
                    }
                    Err(error) if error.kind == HttpErrorKind::Unauthorized => {
                        if mcp_http::has_authorization_header(&values) {
                            Err(mcp_http::MCP_KEY_REFUSED_MESSAGE.to_string())
                        } else {
                            if bearer.is_some() {
                                let _ =
                                    clear_tokens_checked(&app, &state, &keys, &server_id, &address);
                                bump_auth_version(
                                    &app,
                                    &state,
                                    &server_id,
                                    &config_signature(&config),
                                );
                            }
                            Err(sign_in_again.clone())
                        }
                    }
                    Err(error) => Err(redact(&http_error_message(&error), &redact_values)),
                }
            })()
        } else if let Some(session) = running.local_session() {
            session
                .call_tool(&tool, &arguments, timeout, &cancel)
                .map_err(|error| redact(&error.message, &values))
        } else {
            Err("The server isn't available.".to_string())
        };
        if let Ok(mut manager) = state.lock_manager() {
            manager.calls.remove(&call_id);
        }
        match outcome {
            Ok(reply) => {
                let reply = redact_reply(reply, &redact_values);
                Ok(McpCallResponse {
                    ok: true,
                    reply: Some(McpCallPayload {
                        content: reply.content,
                        structured_content: reply.structured_content,
                        is_error: reply.is_error,
                    }),
                    error: None,
                })
            }
            Err(message) => {
                let message = redact(&message, &redact_values);
                if message == "The server stopped."
                    && let Ok(mut manager) = state.lock_manager()
                {
                    if let Some(server) = manager.running.remove(&server_id) {
                        server.stopping.store(true, Ordering::SeqCst);
                    }
                    manager.errors.insert(server_id, message.clone());
                }
                Ok(McpCallResponse {
                    ok: false,
                    reply: None,
                    error: Some(message),
                })
            }
        }
    })
    .await
}

fn cancel_call(state: &McpState, call_id: &str) {
    if let Ok(manager) = state.lock_manager()
        && let Some(flag) = manager.calls.get(call_id)
    {
        flag.store(true, Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn mcp_cancel_call(state: tauri::State<'_, McpState>, call_id: String) {
    cancel_call(state.inner(), &call_id);
}

#[tauri::command]
pub async fn mcp_sign_in(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
    store: tauri::State<'_, KeychainStore>,
    id: String,
    client_id: Option<String>,
    client_secret: Option<String>,
) -> Result<McpListResponse, AppError> {
    let state = state.inner().clone();
    let keys = store.inner().clone();
    blocking(move || {
        let file = read_config(&app)?;
        let Some(config) = file.servers.iter().find(|item| item.id == id).cloned() else {
            return Err(AppError::Internal("That server is gone.".to_string()));
        };
        let Some(address) = config.address.clone() else {
            return Err(AppError::Internal(
                "Only online servers sign in.".to_string(),
            ));
        };
        let parsed = mcp_http::parse_address(&address)?;
        let server_is_local = mcp_http::address_is_local(&parsed.text);
        let timeouts = Timeouts::default();
        let limits_auth = auth_limits(timeouts);
        let values = keys::mcp_values_get(&keys, &id)?;
        if mcp_http::has_authorization_header(&values) {
            return Err(AppError::Internal(
                "This server uses a saved key. Remove it to sign in.".to_string(),
            ));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut manager = state.lock_manager()?;
            if let Some(previous) = manager.signins.get(&id) {
                previous.store(true, Ordering::SeqCst);
            }
            manager.signins.insert(id.clone(), Arc::clone(&cancel));
        }
        let result = (|| -> Result<McpListResponse, AppError> {
            let probe = HttpSession::new(&parsed.text, &values)?;
            let challenge = probe
                .probe_challenge(&http_limits(timeouts))
                .map_err(|error| AppError::Internal(http_error_message(&error)))?;
            if challenge.is_none() {
                stop_server_now(&state, &id, timeouts);
                if let Err(error) =
                    check_server_now(&app, &state, &config, &values, &keys, timeouts)
                {
                    record_error(&state, &id, &values, &error.message());
                }
                return list_servers(&app, &state, &keys);
            }
            let entry = mcp_auth::load_entry(&keys, &id)?;
            let open_browser = |url: &str| crate::links::open_auth_url(&app, url);
            let now_fn = now_ms;
            let env = mcp_auth::SignInEnv {
                open_browser: &open_browser,
                now_ms: &now_fn,
                limits: limits_auth,
            };
            let request = mcp_auth::SignInRequest {
                server_id: &id,
                server_url: &parsed.text,
                server_is_local,
                challenge: challenge.as_deref(),
                saved_auth: config.auth.as_ref(),
                saved_entry: entry.as_ref(),
                provided_client_id: client_id.as_deref(),
                provided_client_secret: client_secret.as_deref(),
            };
            let auth = OnlineAuth {
                app: &app,
                state: &state,
                keys: &keys,
                id: &id,
                expected_url: &parsed.text,
            };
            let saver = |entry: Option<&McpSignInEntry>| -> Result<bool, AppError> {
                store_entry_checked(&auth, None, Some(&cancel), entry)
            };
            let (public, _saved_entry) =
                mcp_auth::sign_in_with_saver(&request, &cancel, &env, &saver)?;
            update_config(&app, &state, |file| {
                let Some(entry) = file.servers.iter_mut().find(|item| item.id == id) else {
                    return Err(AppError::Internal("That server is gone.".to_string()));
                };
                entry.auth = Some(public.clone());
                entry.auth_version = entry.auth_version.wrapping_add(1);
                Ok(())
            })?;
            let latest = read_config(&app)?
                .servers
                .iter()
                .find(|item| item.id == id)
                .cloned()
                .ok_or_else(|| AppError::Internal("That server is gone.".to_string()))?;
            stop_server_now(&state, &id, timeouts);
            if let Some(window) = app.get_window("main") {
                let _ = window.set_focus();
            }
            if let Err(error) = check_server_now(&app, &state, &latest, &values, &keys, timeouts) {
                record_error(&state, &id, &values, &error.message());
            }
            list_servers(&app, &state, &keys)
        })();
        if let Ok(mut manager) = state.lock_manager()
            && manager
                .signins
                .get(&id)
                .is_some_and(|current| Arc::ptr_eq(current, &cancel))
        {
            manager.signins.remove(&id);
        }
        result
    })
    .await
}

#[tauri::command]
pub fn mcp_cancel_sign_in(state: tauri::State<'_, McpState>, id: String) {
    state.inner().cancel_signin(&id);
}

#[tauri::command]
pub async fn mcp_sign_out(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
    store: tauri::State<'_, KeychainStore>,
    id: String,
) -> Result<McpListResponse, AppError> {
    let state = state.inner().clone();
    let keys = store.inner().clone();
    blocking(move || {
        let file = read_config(&app)?;
        let Some(config) = file.servers.iter().find(|item| item.id == id).cloned() else {
            return Err(AppError::Internal("That server is gone.".to_string()));
        };
        let server_is_local = config
            .address
            .as_deref()
            .map(mcp_http::address_is_local)
            .unwrap_or(false);
        let timeouts = Timeouts::default();
        state.cancel_signin(&id);
        {
            let _guard = state.lock_file()?;
            let _ = mcp_auth::sign_out(&keys, &id, server_is_local, &auth_limits(timeouts))?;
            let mut file = read_config(&app)?;
            if let Some(entry) = file.servers.iter_mut().find(|item| item.id == id) {
                if let Some(auth) = entry.auth.as_mut() {
                    auth.redirect_port = None;
                }
                entry.auth_version = entry.auth_version.wrapping_add(1);
            }
            write_config(&app, &file)?;
        }
        stop_server_now(&state, &id, timeouts);
        if let Ok(mut manager) = state.lock_manager() {
            manager.errors.remove(&id);
        }
        list_servers(&app, &state, &keys)
    })
    .await
}

fn import_candidates(app: &tauri::AppHandle, state: &McpState) -> Result<McpImportList, AppError> {
    let (claude_desktop, claude_code) = library::mcp_import_paths(app)?;
    let mut pending: Vec<(String, PendingImport)> = Vec::new();
    let mut candidates: Vec<McpImportCandidate> = Vec::new();
    let mut index = 0u64;
    for (path, from) in [
        (claude_desktop, "Claude Desktop"),
        (claude_code, "Claude Code"),
    ] {
        let Ok(Some(text)) = library::read_mcp_import_file(&path) else {
            continue;
        };
        let Ok(parsed) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(servers) = parsed.get("mcpServers").and_then(Value::as_object) else {
            continue;
        };
        for (name, entry) in servers {
            index += 1;
            let import_id = format!("import-{index}");
            let Some(object) = entry.as_object() else {
                continue;
            };
            let raw_command = object.get("command").and_then(Value::as_str);
            let raw_url = object.get("url").and_then(Value::as_str);
            let args: Vec<String> = object
                .get("args")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(ToString::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let env_object = object.get("env").and_then(Value::as_object);
            let headers_object = object.get("headers").and_then(Value::as_object);
            let has_headers_helper = object.get("headersHelper").is_some();
            let has_variable = raw_command.is_some_and(|text| text.contains("${"))
                || raw_url.is_some_and(|text| text.contains("${"))
                || args.iter().any(|arg| arg.contains("${"))
                || env_object.is_some_and(|env| {
                    env.iter().any(|(key, value)| {
                        key.contains("${") || value.as_str().is_some_and(|text| text.contains("${"))
                    })
                })
                || headers_object.is_some_and(|headers| {
                    headers.iter().any(|(key, value)| {
                        key.contains("${") || value.as_str().is_some_and(|text| text.contains("${"))
                    })
                });
            let online = raw_url.is_some() && raw_command.is_none();
            let mut address: Option<String> = None;
            let mut display_address: Option<String> = None;
            let mut problem = if has_variable || has_headers_helper {
                Some("Uses a variable Grapple can't fill in".to_string())
            } else if online {
                let url = raw_url.unwrap_or("");
                match mcp_http::parse_address(url) {
                    Err(error) => Some(error.message()),
                    Ok(parsed) => {
                        let kind = object.get("type").and_then(Value::as_str);
                        let old_sse = kind == Some("sse")
                            || parsed.url.path().trim_end_matches('/').ends_with("/sse");
                        if old_sse {
                            Some(
                                "Uses an old way of connecting that Grapple doesn't support"
                                    .to_string(),
                            )
                        } else if kind
                            .is_some_and(|kind| !matches!(kind, "http" | "streamable-http"))
                        {
                            Some(format!(
                                "Uses a connection type Grapple doesn't support: {}",
                                kind.unwrap_or("")
                            ))
                        } else {
                            address = Some(parsed.text.clone());
                            display_address = Some(parsed.display.clone());
                            None
                        }
                    }
                }
            } else if raw_command.is_none() {
                Some("That server has no command".to_string())
            } else {
                None
            };
            if problem.is_none()
                && let Some(headers) = headers_object
            {
                for (key, value) in headers {
                    let Some(text) = value.as_str() else {
                        continue;
                    };
                    if let Err(error) = mcp_http::validate_header_name(key)
                        .and_then(|()| mcp_http::validate_header_value(text))
                    {
                        problem = Some(error.message());
                        break;
                    }
                }
            }
            let mut values = BTreeMap::new();
            if online {
                if let Some(headers) = headers_object {
                    for (key, value) in headers {
                        if let Some(text) = value.as_str() {
                            values.insert(key.clone(), text.to_string());
                        }
                    }
                }
            } else if let Some(env) = env_object {
                for (key, value) in env {
                    if let Some(text) = value.as_str() {
                        values.insert(key.clone(), text.to_string());
                    }
                }
            }
            let program = if online {
                String::new()
            } else {
                raw_command.unwrap_or("").to_string()
            };
            let value_names: Vec<String> = values.keys().cloned().collect();
            candidates.push(McpImportCandidate {
                import_id: import_id.clone(),
                name: name.clone(),
                program: program.clone(),
                args: args.clone(),
                address: address.clone(),
                display_address,
                online,
                value_names,
                from: from.to_string(),
                problem: problem.clone(),
            });
            if problem.is_none() {
                pending.push((
                    import_id,
                    PendingImport {
                        name: name.clone(),
                        program,
                        args,
                        address,
                        values,
                    },
                ));
            }
        }
    }
    if let Ok(mut manager) = state.lock_manager() {
        manager.imports = pending;
    }
    Ok(McpImportList { candidates })
}

#[tauri::command]
pub async fn mcp_import_candidates(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
) -> Result<McpImportList, AppError> {
    let state = state.inner().clone();
    blocking(move || import_candidates(&app, &state)).await
}

#[tauri::command]
pub async fn mcp_import_servers(
    app: tauri::AppHandle,
    state: tauri::State<'_, McpState>,
    store: tauri::State<'_, KeychainStore>,
    import_ids: Vec<String>,
) -> Result<McpImportResult, AppError> {
    let state = state.inner().clone();
    let keys = store.inner().clone();
    blocking(move || {
        let timeouts = Timeouts::default();
        for import_id in &import_ids {
            let pending = {
                let manager = state.lock_manager()?;
                manager
                    .imports
                    .iter()
                    .find(|(id, _)| id == import_id)
                    .map(|(_, item)| item.clone())
            };
            let Some(pending) = pending else {
                continue;
            };
            let value_names: Vec<String> = pending.values.keys().cloned().collect();
            let online = pending.address.is_some();
            let signature = if online {
                online_signature(pending.address.as_deref().unwrap_or(""), &value_names)
            } else {
                command_signature(&pending.program, &pending.args, &value_names)
            };
            if !online {
                let dialog_candidate = McpServerConfig {
                    id: String::new(),
                    name: pending.name.clone(),
                    program: pending.program.clone(),
                    args: pending.args.clone(),
                    address: None,
                    on: true,
                    values: value_names.clone(),
                    tools_off: Vec::new(),
                    tools: Vec::new(),
                    accepted: Some(signature.clone()),
                    auth: None,
                    auth_version: 0,
                };
                // An imported local server always asks before it runs; Cancel skips it.
                let confirm = TauriConfirm { app: app.clone() };
                if !confirm.confirm(&dialog_request(&dialog_candidate)) {
                    continue;
                }
            }
            let candidate = {
                let _guard = state.lock_file()?;
                let mut file = read_config(&app)?;
                let existing_index = file
                    .servers
                    .iter()
                    .position(|item| item.name == pending.name);
                let existing = existing_index.map(|index| file.servers[index].clone());
                let origin_changed =
                    existing
                        .as_ref()
                        .filter(|old| old.online())
                        .is_some_and(|old| {
                            !mcp_http::same_origin(
                                old.address.as_deref().unwrap_or(""),
                                pending.address.as_deref().unwrap_or(""),
                            )
                        })
                        || (existing.as_ref().is_some_and(|old| old.online()) != online);
                let id = match &existing {
                    Some(old) => old.id.clone(),
                    None => {
                        let manager = state.lock_manager()?;
                        next_server_id(&manager)
                    }
                };
                let reset_auth = origin_changed || existing_index.is_some();
                let candidate = McpServerConfig {
                    id: id.clone(),
                    name: pending.name.clone(),
                    program: pending.program.clone(),
                    args: pending.args.clone(),
                    address: pending.address.clone(),
                    on: true,
                    values: value_names.clone(),
                    tools_off: Vec::new(),
                    tools: if existing
                        .as_ref()
                        .is_some_and(|old| config_signature(old) == signature)
                    {
                        existing
                            .as_ref()
                            .map(|old| old.tools.clone())
                            .unwrap_or_default()
                    } else {
                        Vec::new()
                    },
                    accepted: if online {
                        None
                    } else {
                        Some(signature.clone())
                    },
                    auth: if online && !reset_auth {
                        existing.as_ref().and_then(|old| old.auth.clone())
                    } else {
                        None
                    },
                    auth_version: if online && !reset_auth {
                        existing.as_ref().map(|old| old.auth_version).unwrap_or(0)
                    } else if reset_auth {
                        existing
                            .as_ref()
                            .map(|old| old.auth_version.wrapping_add(1))
                            .unwrap_or(0)
                    } else {
                        0
                    },
                };
                store_saved_credentials(&keys, &id, &pending.values, reset_auth)?;
                match existing_index {
                    Some(index) => file.servers[index] = candidate.clone(),
                    None => file.servers.push(candidate.clone()),
                }
                write_config(&app, &file)?;
                candidate
            };
            stop_server_now(&state, &candidate.id, timeouts);
            if let Err(error) =
                check_server_now(&app, &state, &candidate, &pending.values, &keys, timeouts)
            {
                record_error(&state, &candidate.id, &pending.values, &error.message());
            }
        }
        let list = list_servers(&app, &state, &keys)?;
        Ok(McpImportResult { list })
    })
    .await
}

/// A literal command-line parser for tests and diagnostics that never touches the shell.
pub fn expand_args(args: &[String], home: &str) -> Vec<String> {
    args.iter().map(|arg| expand_tilde(arg, home)).collect()
}

/// Stop every running server at the same time, when Grapple quits.
pub fn shutdown(state: &McpState) {
    let timeouts = Timeouts::default();
    let (running, starting) = match state.lock_manager() {
        Ok(mut manager) => {
            for flag in manager.signins.values() {
                flag.store(true, Ordering::SeqCst);
            }
            let running: Vec<(String, Arc<RunningServer>)> = manager.running.drain().collect();
            let starting: Vec<Arc<StartJob>> =
                manager.starting.drain().map(|(_, job)| job).collect();
            for (_, server) in &running {
                server.stopping.store(true, Ordering::SeqCst);
            }
            for job in &starting {
                job.stop.store(true, Ordering::SeqCst);
            }
            (running, starting)
        }
        Err(_) => return,
    };
    let mut joins = Vec::new();
    for (_, server) in running {
        joins.push(thread::spawn(move || {
            server.terminate(timeouts);
        }));
    }
    for job in starting {
        job.finish(Err("Stopped.".to_string()));
        let proc = job.proc.lock().ok().and_then(|mut slot| slot.take());
        if let Some(proc) = proc {
            joins.push(thread::spawn(move || {
                let session = Arc::clone(&proc.session);
                terminate_process(
                    proc.pid,
                    move || session.close_input(),
                    &proc.exited,
                    timeouts,
                );
            }));
        }
    }
    for join in joins {
        let _ = join.join();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, PipeReader, PipeWriter};
    use std::sync::Barrier;

    struct ServerEnd {
        reader: BufReader<PipeReader>,
        writer: PipeWriter,
    }

    impl ServerEnd {
        fn read(&mut self) -> Value {
            let mut line = String::new();
            let read = self.reader.read_line(&mut line).expect("server read");
            assert!(read > 0, "client closed the pipe");
            serde_json::from_str(line.trim()).expect("json from client")
        }

        fn write(&mut self, value: &Value) {
            let text = serde_json::to_string(value).expect("serialize");
            self.writer
                .write_all(text.as_bytes())
                .expect("server write text");
            self.writer.write_all(b"\n").expect("server write newline");
            self.writer.flush().expect("server flush");
        }

        fn write_raw(&mut self, text: &str) {
            self.writer.write_all(text.as_bytes()).expect("server raw");
            self.writer.flush().expect("server raw flush");
        }
    }

    fn spawn_fake<F>(
        script: F,
        limits: SessionLimits,
    ) -> (
        Arc<Session>,
        mpsc::Receiver<SessionEvent>,
        thread::JoinHandle<()>,
    )
    where
        F: FnOnce(ServerEnd) + Send + 'static,
    {
        let (client_read, server_write) = std::io::pipe().expect("pipe one");
        let (server_read, client_write) = std::io::pipe().expect("pipe two");
        let (session, events) = Session::new(
            Box::new(BufReader::new(client_read)),
            Box::new(client_write),
            limits,
        );
        let handle = thread::spawn(move || {
            script(ServerEnd {
                reader: BufReader::new(server_read),
                writer: server_write,
            });
        });
        (session, events, handle)
    }

    fn fast_timeouts() -> Timeouts {
        Timeouts {
            discover: Duration::from_millis(80),
            start: Duration::from_secs(5),
            call: Duration::from_secs(3),
            stop_close: Duration::from_millis(60),
            stop_term: Duration::from_millis(60),
            shell: Duration::from_millis(200),
        }
    }

    fn discover_result(version: &str) -> Value {
        json!({
            "resultType": "complete",
            "supportedVersions": [version],
            "capabilities": { "tools": {} },
            "_meta": { "io.modelcontextprotocol/serverInfo": { "name": "Fake", "version": "1" } }
        })
    }

    fn reply(id: u64, result: Value) -> Value {
        json!({ "jsonrpc": "2.0", "id": id, "result": result })
    }

    fn assert_modern_meta(message: &Value) {
        let meta = message
            .get("params")
            .and_then(|params| params.get("_meta"))
            .expect("modern _meta");
        assert_eq!(
            meta.get("io.modelcontextprotocol/protocolVersion")
                .and_then(Value::as_str),
            Some(MCP_VERSION)
        );
        assert_eq!(
            meta.get("io.modelcontextprotocol/clientInfo")
                .and_then(|info| info.get("name"))
                .and_then(Value::as_str),
            Some("Grapple")
        );
        assert!(
            meta.get("io.modelcontextprotocol/clientCapabilities")
                .and_then(Value::as_object)
                .is_some_and(|object| object.is_empty())
        );
    }

    #[test]
    fn stage86_config_constants_match_config_ts() {
        let config = include_str!("../../src/core/config.ts");
        for needle in [
            "MCP_VERSION = \"2026-07-28\"",
            "MCP_LEGACY_VERSION = \"2025-11-25\"",
            "MCP_START_TIMEOUT_MS = 60_000",
            "MCP_CALL_TIMEOUT_MS = 300_000",
            "MCP_DISCOVER_TIMEOUT_MS = 5_000",
            "MCP_STOP_WAIT_MS = 2_000",
            "MCP_LIST_MAX_PAGES = 20",
            "MCP_LIST_MAX_TOOLS = 500",
            "MCP_LINE_MAX_BYTES = 16 * 1024 * 1024",
            "MCP_BAD_LINES_MAX = 100",
            "MCP_LOG_MAX_LINES = 200",
            "MCP_DEFINITION_MAX_CHARS = 20_000",
            "MCP_TOOL_NAME_MAX = 64",
            "MCP_MAX_IMAGES = 4",
            "MCP_NAME_MAX = 40",
        ] {
            assert!(config.contains(needle), "config.ts is missing {needle}");
        }
        assert_eq!(MCP_VERSION, "2026-07-28");
        assert_eq!(MCP_LEGACY_ACCEPTED[0], MCP_LEGACY_VERSION);
    }

    #[test]
    fn stage86_config_holds_only_value_names_and_never_secrets() {
        let secret = "sk-ant-TEST-0000";
        let file = McpFile {
            version: 1,
            servers: vec![McpServerConfig {
                id: "mcp-1".to_string(),
                name: "issues".to_string(),
                program: "uvx".to_string(),
                args: vec!["issues".to_string()],
                on: true,
                values: vec!["TRACKER_TOKEN".to_string()],
                tools_off: vec!["bulk".to_string()],
                tools: vec![McpToolDef {
                    name: "search".to_string(),
                    description: "Finds issues.".to_string(),
                    input_schema: json!({ "type": "object" }),
                }],
                accepted: Some("accepted".to_string()),
                address: None,
                auth: None,
                auth_version: 0,
            }],
        };
        let text = serialize_config(&file).expect("serialize");
        assert!(!text.contains(secret));
        assert!(text.contains("TRACKER_TOKEN"));
        let parsed = parse_config(Some(&text)).expect("parse");
        assert_eq!(parsed.servers[0].values, vec!["TRACKER_TOKEN"]);
        assert!(parse_config(Some("{not json")).is_err());
    }

    #[test]
    fn stage86_redacts_saved_values_from_logs_errors_and_replies() {
        let secret = "sk-ant-TEST-0000";
        let mut values = BTreeMap::new();
        values.insert("TRACKER_TOKEN".to_string(), secret.to_string());
        values.insert("SHORT".to_string(), "abc".to_string());
        let error = redact(&format!("failed with {secret}"), &values);
        assert_eq!(error, "failed with [hidden]");
        assert!(!error.contains(secret));

        let lines = redact_lines(
            &[
                format!("starting {secret}"),
                "authorization: sk-ant-TEST-0000".to_string(),
                "short abc stays".to_string(),
            ],
            &values,
        );
        assert!(lines.iter().all(|line| !line.contains(secret)));
        assert_eq!(lines[1], "authorization: [hidden]");
        assert_eq!(lines[2], "short abc stays");

        let reply = McpCallReply {
            content: json!([
                { "type": "text", "text": format!("token is {secret}") },
                { "type": "resource", "resource": { "uri": "x", "text": secret } }
            ]),
            structured_content: Some(json!({ "token": secret })),
            is_error: false,
        };
        let redacted = redact_reply(reply, &values);
        let text = serde_json::to_string(&redacted.content).expect("content");
        let structured = serde_json::to_string(&redacted.structured_content).expect("structured");
        assert!(!text.contains(secret));
        assert!(!structured.contains(secret));
        assert!(text.contains("[hidden]"));
    }

    struct FakeConfirm {
        answer: bool,
        seen: Mutex<Vec<DialogRequest>>,
    }

    impl ConfirmRun for FakeConfirm {
        fn confirm(&self, request: &DialogRequest) -> bool {
            self.seen.lock().expect("seen").push(request.clone());
            self.answer
        }
    }

    fn sample_server(program: &str, args: &[&str], values: &[&str]) -> McpServerConfig {
        let args: Vec<String> = args.iter().map(ToString::to_string).collect();
        let values: Vec<String> = values.iter().map(ToString::to_string).collect();
        let accepted = command_signature(program, &args, &values);
        McpServerConfig {
            id: "s1".to_string(),
            name: "issues".to_string(),
            program: program.to_string(),
            args,
            address: None,
            on: true,
            accepted: Some(accepted),
            values,
            tools_off: Vec::new(),
            tools: Vec::new(),
            auth: None,
            auth_version: 0,
        }
    }

    #[test]
    fn stage86_dialog_shows_only_for_changed_command_or_value_names_and_cancel_changes_nothing() {
        let existing = sample_server("uvx", &["issues"], &["TOKEN"]);
        let mut renamed = existing.clone();
        renamed.name = "tracker".to_string();
        let confirm = FakeConfirm {
            answer: true,
            seen: Mutex::new(Vec::new()),
        };
        let mut applied = false;
        let result = guarded_save(Some(&existing), &renamed, &confirm, || {
            applied = true;
            Ok(())
        })
        .expect("save");
        assert!(result.is_some());
        assert!(applied);
        assert!(confirm.seen.lock().expect("seen").is_empty());

        let mut changed_arg = existing.clone();
        changed_arg.args = vec!["issues".to_string(), "--project".to_string()];
        let cancel = FakeConfirm {
            answer: false,
            seen: Mutex::new(Vec::new()),
        };
        let mut changed = false;
        let result = guarded_save(Some(&existing), &changed_arg, &cancel, || {
            changed = true;
            Ok(())
        })
        .expect("save");
        assert!(result.is_none());
        assert!(!changed);
        let requests = cancel.seen.lock().expect("seen");
        assert_eq!(requests.len(), 1);
        let request = &requests[0];
        assert_eq!(request.name, "issues");
        assert!(request.command.contains("uvx issues --project"));
        assert_eq!(request.value_names, vec!["TOKEN".to_string()]);
        let message = request.message();
        assert!(message.contains("same access to this Mac as you do"));

        let mut new_value = existing.clone();
        new_value.values = vec!["TOKEN".to_string(), "REGION".to_string()];
        assert!(confirmation_needed(Some(&existing), &new_value));
        let mut added = existing.clone();
        added.id = "s2".to_string();
        assert!(confirmation_needed(None, &added));
        // A switch keeps the same command and needs no dialog.
        assert!(!confirmation_needed(
            Some(&existing),
            &McpServerConfig {
                on: false,
                ..existing.clone()
            }
        ));
    }

    #[test]
    fn stage86_protocol_current_server_sends_meta_and_lists_tools() {
        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                assert_eq!(discover["method"], "server/discover");
                assert_modern_meta(&discover);
                server.write(&json!({
                    "jsonrpc": "2.0",
                    "id": discover["id"],
                    "result": discover_result(MCP_VERSION)
                }));
                let list = server.read();
                assert_eq!(list["method"], "tools/list");
                assert_modern_meta(&list);
                server.write(&reply(
                    list["id"].as_u64().expect("id"),
                    json!({
                        "resultType": "complete",
                        "tools": [{
                            "name": "search_issues",
                            "description": "Finds issues.",
                            "inputSchema": { "type": "object", "properties": {} }
                        }]
                    }),
                ));
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        assert!(session.modern.load(Ordering::SeqCst));
        let tools = session
            .list_tools(Instant::now() + Duration::from_secs(2))
            .expect("tools");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "search_issues");
        assert_eq!(tools[0].description, "Finds issues.");
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_older_server_initializes() {
        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                assert_eq!(discover["method"], "server/discover");
                server.write(&json!({
                    "jsonrpc": "2.0",
                    "id": discover["id"],
                    "error": { "code": -32601, "message": "Method not found" }
                }));
                let init = server.read();
                assert_eq!(init["method"], "initialize");
                assert_eq!(init["params"]["protocolVersion"], "2025-11-25");
                assert_eq!(init["params"]["capabilities"], json!({}));
                assert_eq!(init["params"]["clientInfo"]["name"], "Grapple");
                assert_eq!(init["params"]["clientInfo"]["version"], APP_VERSION);
                server.write(&json!({
                    "jsonrpc": "2.0",
                    "id": init["id"],
                    "result": {
                        "protocolVersion": "2025-11-25",
                        "capabilities": { "tools": { "listChanged": true } },
                        "serverInfo": { "name": "Old", "version": "1" }
                    }
                }));
                let initialized = server.read();
                assert_eq!(initialized["method"], "notifications/initialized");
                let list = server.read();
                assert_eq!(list["method"], "tools/list");
                server.write(&reply(
                    list["id"].as_u64().expect("id"),
                    json!({ "tools": [] }),
                ));
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        assert!(!session.modern.load(Ordering::SeqCst));
        let tools = session
            .list_tools(Instant::now() + Duration::from_secs(2))
            .expect("tools");
        assert!(tools.is_empty());
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_late_discover_answer_still_counts() {
        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                let discover_id = discover["id"].clone();
                let init = server.read();
                assert_eq!(init["method"], "initialize");
                // The late discover answer arrives before initialize's answer.
                server.write(&json!({
                    "jsonrpc": "2.0",
                    "id": discover_id,
                    "result": discover_result(MCP_VERSION)
                }));
                let _ = init;
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        assert!(session.modern.load(Ordering::SeqCst));
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_unsupported_version_uses_supported_or_fails_plainly() {
        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&json!({
                    "jsonrpc": "2.0",
                    "id": discover["id"],
                    "error": {
                        "code": -32022,
                        "message": "Unsupported protocol version",
                        "data": { "supported": ["2025-11-25"], "requested": "2026-07-28" }
                    }
                }));
                let init = server.read();
                assert_eq!(init["method"], "initialize");
                assert_eq!(init["params"]["protocolVersion"], "2025-11-25");
                server.write(&json!({
                    "jsonrpc": "2.0",
                    "id": init["id"],
                    "result": { "protocolVersion": "2025-11-25", "capabilities": {} }
                }));
                let _initialized = server.read();
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        assert!(!session.modern.load(Ordering::SeqCst));
        handle.join().expect("server");

        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&json!({
                    "jsonrpc": "2.0",
                    "id": discover["id"],
                    "error": {
                        "code": -32022,
                        "message": "Unsupported protocol version",
                        "data": { "supported": ["1999-01-01"], "requested": "2026-07-28" }
                    }
                }));
            },
            SessionLimits::default(),
        );
        let error = session
            .handshake(fast_timeouts())
            .expect_err("unknown version");
        assert_eq!(
            error,
            "This server uses a version of MCP that Grapple doesn't know."
        );
        handle.join().expect("server");

        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&json!({
                    "jsonrpc": "2.0",
                    "id": discover["id"],
                    "error": { "code": -32601, "message": "no" }
                }));
                let init = server.read();
                server.write(&json!({
                    "jsonrpc": "2.0",
                    "id": init["id"],
                    "result": { "protocolVersion": "1999-01-01", "capabilities": {} }
                }));
            },
            SessionLimits::default(),
        );
        let error = session
            .handshake(fast_timeouts())
            .expect_err("unknown init version");
        assert_eq!(
            error,
            "This server uses a version of MCP that Grapple doesn't know."
        );
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_follows_pages_and_caps_them() {
        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&reply(
                    discover["id"].as_u64().expect("id"),
                    discover_result(MCP_VERSION),
                ));
                let first = server.read();
                assert_eq!(first["method"], "tools/list");
                assert!(first["params"].get("cursor").is_none());
                server.write(&reply(
                    first["id"].as_u64().expect("id"),
                    json!({
                        "tools": [{ "name": "one", "description": "", "inputSchema": { "type": "object" } }],
                        "nextCursor": "page-2"
                    }),
                ));
                let second = server.read();
                assert_eq!(second["params"]["cursor"], "page-2");
                server.write(&reply(
                    second["id"].as_u64().expect("id"),
                    json!({
                        "tools": [{ "name": "two", "description": "", "inputSchema": { "type": "object" } }]
                    }),
                ));
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        let tools = session
            .list_tools(Instant::now() + Duration::from_secs(2))
            .expect("tools");
        assert_eq!(
            tools
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>(),
            vec!["one", "two"]
        );
        handle.join().expect("server");

        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&reply(
                    discover["id"].as_u64().expect("id"),
                    discover_result(MCP_VERSION),
                ));
                for page in 0..MCP_LIST_MAX_PAGES {
                    let line = server.read();
                    server.write(&reply(
                        line["id"].as_u64().expect("id"),
                        json!({
                            "tools": [{ "name": format!("t{page}"), "description": "", "inputSchema": { "type": "object" } }],
                            "nextCursor": format!("next-{page}")
                        }),
                    ));
                }
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        let tools = session
            .list_tools(Instant::now() + Duration::from_secs(3))
            .expect("tools");
        assert_eq!(tools.len(), MCP_LIST_MAX_PAGES);
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_two_calls_answered_in_wrong_order() {
        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&reply(
                    discover["id"].as_u64().expect("id"),
                    discover_result(MCP_VERSION),
                ));
                let first = server.read();
                let second = server.read();
                assert_eq!(first["method"], "tools/call");
                assert_eq!(second["method"], "tools/call");
                assert_ne!(first["id"], second["id"]);
                let first_name = first["params"]["name"].as_str().expect("name").to_string();
                let second_name = second["params"]["name"].as_str().expect("name").to_string();
                server.write(&reply(
                    second["id"].as_u64().expect("id"),
                    json!({ "content": [{ "type": "text", "text": second_name }] }),
                ));
                server.write(&reply(
                    first["id"].as_u64().expect("id"),
                    json!({ "content": [{ "type": "text", "text": first_name }] }),
                ));
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        let barrier = Arc::new(Barrier::new(2));
        let mut joins = Vec::new();
        for name in ["first", "second"] {
            let session = Arc::clone(&session);
            let gate = Arc::clone(&barrier);
            joins.push(thread::spawn(move || {
                gate.wait();
                session
                    .call_tool(
                        name,
                        &json!({}),
                        Duration::from_secs(2),
                        &AtomicBool::new(false),
                    )
                    .expect("call")
            }));
        }
        let results: Vec<String> = joins
            .into_iter()
            .map(|join| {
                let reply = join.join().expect("join");
                reply.content[0]["text"].as_str().expect("text").to_string()
            })
            .collect();
        assert!(results.contains(&"first".to_string()));
        assert!(results.contains(&"second".to_string()));
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_answers_legacy_ping_and_unknown_request() {
        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&json!({
                    "jsonrpc": "2.0",
                    "id": discover["id"],
                    "error": { "code": -32601, "message": "no" }
                }));
                let init = server.read();
                server.write(&json!({
                    "jsonrpc": "2.0",
                    "id": init["id"],
                    "result": { "protocolVersion": "2025-11-25", "capabilities": {} }
                }));
                let _initialized = server.read();
                server.write(&json!({ "jsonrpc": "2.0", "id": 77, "method": "ping" }));
                let mut list_request = None;
                let mut pong = None;
                while pong.is_none() {
                    let message = server.read();
                    if message["id"] == 77 && message.get("method").is_none() {
                        pong = Some(message);
                    } else if message["method"] == "tools/list" {
                        list_request = Some(message);
                    }
                }
                let pong = pong.expect("pong");
                assert_eq!(pong["result"], json!({}));
                server.write(&json!({ "jsonrpc": "2.0", "id": 78, "method": "weird/method" }));
                let mut unknown = None;
                while unknown.is_none() {
                    let message = server.read();
                    if message["id"] == 78 && message.get("method").is_none() {
                        unknown = Some(message);
                    } else if message["method"] == "tools/list" {
                        list_request = Some(message);
                    }
                }
                let unknown = unknown.expect("unknown");
                assert_eq!(unknown["error"]["code"], -32601);
                let list = list_request.unwrap_or_else(|| server.read());
                assert_eq!(list["method"], "tools/list");
                server.write(&reply(
                    list["id"].as_u64().expect("id"),
                    json!({ "tools": [] }),
                ));
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        let tools = session
            .list_tools(Instant::now() + Duration::from_secs(2))
            .expect("tools");
        assert!(tools.is_empty());
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_never_answers_a_current_server() {
        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&reply(
                    discover["id"].as_u64().expect("id"),
                    discover_result(MCP_VERSION),
                ));
                server.write(&json!({ "jsonrpc": "2.0", "id": 55, "method": "ping" }));
                let next = server.read();
                assert_eq!(next["method"], "tools/list");
                assert!(next.get("id").is_some());
                server.write(&reply(
                    next["id"].as_u64().expect("id"),
                    json!({ "tools": [] }),
                ));
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        let tools = session
            .list_tools(Instant::now() + Duration::from_secs(2))
            .expect("tools");
        assert!(tools.is_empty());
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_cancels_and_ignores_late_answer() {
        let (got_call_tx, got_call_rx) = mpsc::channel();
        let (session, _events, handle) = spawn_fake(
            move |mut server| {
                let discover = server.read();
                server.write(&reply(
                    discover["id"].as_u64().expect("id"),
                    discover_result(MCP_VERSION),
                ));
                let call = server.read();
                assert_eq!(call["method"], "tools/call");
                let call_id = call["id"].as_u64().expect("call id");
                let _ = got_call_tx.send(());
                let cancel = server.read();
                assert_eq!(cancel["method"], "notifications/cancelled");
                assert_eq!(cancel["params"]["requestId"], call_id);
                // A late answer is ignored.
                server.write(&reply(
                    call_id,
                    json!({ "content": [{ "type": "text", "text": "late" }] }),
                ));
                let next = server.read();
                assert_eq!(next["method"], "tools/list");
                server.write(&reply(
                    next["id"].as_u64().expect("id"),
                    json!({ "tools": [] }),
                ));
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        let cancel = Arc::new(AtomicBool::new(false));
        let session_for_call = Arc::clone(&session);
        let cancel_for_call = Arc::clone(&cancel);
        let caller = thread::spawn(move || {
            session_for_call.call_tool(
                "search",
                &json!({}),
                Duration::from_secs(3),
                &cancel_for_call,
            )
        });
        got_call_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("server got call");
        cancel.store(true, Ordering::SeqCst);
        let cancelled = caller.join().expect("join").expect_err("cancelled");
        assert_eq!(cancelled.message, "Stopped.");
        let tools = session
            .list_tools(Instant::now() + Duration::from_secs(2))
            .expect("tools");
        assert!(tools.is_empty());
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_skips_a_bad_line_and_fails_on_too_many() {
        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&reply(
                    discover["id"].as_u64().expect("id"),
                    discover_result(MCP_VERSION),
                ));
                server.write_raw("this is not json\n");
                let list = server.read();
                server.write(&reply(
                    list["id"].as_u64().expect("id"),
                    json!({ "tools": [] }),
                ));
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        let tools = session
            .list_tools(Instant::now() + Duration::from_secs(2))
            .expect("tools after one bad line");
        assert!(tools.is_empty());
        handle.join().expect("server");

        let (session, events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&reply(
                    discover["id"].as_u64().expect("id"),
                    discover_result(MCP_VERSION),
                ));
                for _ in 0..MCP_BAD_LINES_MAX {
                    server.write_raw("bad json line\n");
                }
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        let event = events
            .recv_timeout(Duration::from_secs(2))
            .expect("fatal event");
        match event {
            SessionEvent::Closed(message) => {
                assert_eq!(message, "The server kept sending output that isn't MCP.");
            }
            _ => panic!("expected closed"),
        }
        let error = session
            .request("tools/list", json!({}), Duration::from_secs(1))
            .expect_err("dead");
        assert_eq!(
            error.message,
            "The server kept sending output that isn't MCP."
        );
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_fails_on_too_long_line() {
        let (session, events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&reply(
                    discover["id"].as_u64().expect("id"),
                    discover_result(MCP_VERSION),
                ));
                let list = server.read();
                assert_eq!(list["method"], "tools/list");
                server.write_raw(&format!("{}\n", "x".repeat(1000)));
            },
            SessionLimits {
                line_max: 512,
                bad_max: MCP_BAD_LINES_MAX,
            },
        );
        session.handshake(fast_timeouts()).expect("handshake");
        let error = session
            .request("tools/list", json!({}), Duration::from_secs(2))
            .expect_err("too long");
        assert_eq!(error.message, "The server sent a line that is too long.");
        let event = events
            .recv_timeout(Duration::from_secs(2))
            .expect("fatal event");
        match event {
            SessionEvent::Closed(message) => {
                assert_eq!(message, "The server sent a line that is too long.");
            }
            _ => panic!("expected closed"),
        }
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_output_closing_during_call_fails_with_server_stopped() {
        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&reply(
                    discover["id"].as_u64().expect("id"),
                    discover_result(MCP_VERSION),
                ));
                let call = server.read();
                assert_eq!(call["method"], "tools/call");
                drop(server.writer);
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        let error = session
            .call_tool(
                "search",
                &json!({}),
                Duration::from_secs(2),
                &AtomicBool::new(false),
            )
            .expect_err("closed");
        assert_eq!(error.message, "The server stopped.");
        handle.join().expect("server");
    }

    #[test]
    fn stage86_protocol_input_required_has_plain_message() {
        let (session, _events, handle) = spawn_fake(
            |mut server| {
                let discover = server.read();
                server.write(&reply(
                    discover["id"].as_u64().expect("id"),
                    discover_result(MCP_VERSION),
                ));
                let call = server.read();
                server.write(&reply(
                    call["id"].as_u64().expect("id"),
                    json!({ "resultType": "input_required", "inputRequests": {} }),
                ));
            },
            SessionLimits::default(),
        );
        session.handshake(fast_timeouts()).expect("handshake");
        let error = session
            .call_tool(
                "search",
                &json!({}),
                Duration::from_secs(2),
                &AtomicBool::new(false),
            )
            .expect_err("input required");
        assert_eq!(
            error.message,
            "This tool asked for something Grapple can't give it yet."
        );
        handle.join().expect("server");
    }

    #[test]
    fn stage86_environment_only_passes_the_short_allowlist() {
        let mut source = HashMap::new();
        source.insert("HOME".to_string(), "/real/home".to_string());
        source.insert("USER".to_string(), "alice".to_string());
        source.insert("PATH".to_string(), "/usr/bin".to_string());
        source.insert("GRAPPLE_SECRET".to_string(), "must not arrive".to_string());
        source.insert("OPENAI_API_KEY".to_string(), "sk-ant-TEST-0000".to_string());
        let mut saved = BTreeMap::new();
        saved.insert("TRACKER_TOKEN".to_string(), "sk-ant-TEST-0000".to_string());
        saved.insert("LANG".to_string(), "en_US.UTF-8".to_string());
        let env = build_server_env("/tmp/home", "/computed:/bin", &saved, &source);
        assert_eq!(env.get("HOME").map(String::as_str), Some("/tmp/home"));
        assert_eq!(env.get("PATH").map(String::as_str), Some("/computed:/bin"));
        assert_eq!(env.get("USER").map(String::as_str), Some("alice"));
        assert_eq!(env.get("LANG").map(String::as_str), Some("en_US.UTF-8"));
        assert_eq!(
            env.get("TRACKER_TOKEN").map(String::as_str),
            Some("sk-ant-TEST-0000")
        );
        assert!(!env.contains_key("GRAPPLE_SECRET"));
        assert!(!env.contains_key("OPENAI_API_KEY"));
        assert_eq!(env.len(), 5);
        assert_eq!(expand_tilde("~/Desktop", "/Users/me"), "/Users/me/Desktop");
        assert_eq!(expand_tilde("~other", "/Users/me"), "~other");
        assert_eq!(expand_tilde("a~/b", "/Users/me"), "a~/b");
    }

    fn fixture(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/fixtures/mcp")
            .join(name)
    }

    fn temp_dir(tag: &str) -> PathBuf {
        static COUNT: AtomicU64 = AtomicU64::new(1);
        let count = COUNT.fetch_add(1, Ordering::SeqCst);
        let base = std::env::temp_dir().join(format!(
            "grapple-mcp-test-{tag}-{}-{count}",
            std::process::id()
        ));
        std::fs::create_dir_all(&base).expect("temp dir");
        base
    }

    fn process_gone(pid: u32) -> bool {
        !Command::new("/bin/kill")
            .arg("-0")
            .arg(pid.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    #[test]
    fn stage86_process_missing_program_says_so() {
        let dir = temp_dir("missing");
        let error = resolve_program("weather-mcp-nope", "/nonexistent", &dir.to_string_lossy())
            .expect_err("missing");
        assert_eq!(
            error.message(),
            "Couldn't start: there's no program called weather-mcp-nope on this Mac."
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stage86_process_env_script_gets_only_allowed_values() {
        let dir = temp_dir("env");
        let home = dir.to_string_lossy().into_owned();
        let mut source = HashMap::new();
        source.insert("HOME".to_string(), "/real/home".to_string());
        source.insert("USER".to_string(), "tester".to_string());
        source.insert("LOGNAME".to_string(), "tester".to_string());
        source.insert("SHELL".to_string(), "/bin/sh".to_string());
        source.insert("LANG".to_string(), "en_US.UTF-8".to_string());
        source.insert("TMPDIR".to_string(), "/tmp".to_string());
        source.insert("GRAPPLE_LEAKED_VARIABLE".to_string(), "no".to_string());
        let mut saved = BTreeMap::new();
        saved.insert("SAVED_TOKEN".to_string(), "sk-ant-TEST-0000".to_string());
        let path = join_path("/custom/bin", &home);
        let env = build_server_env(&home, &path, &saved, &source);
        let program = Path::new("/bin/sh");
        let spawned = spawn_process(
            program,
            &[fixture("env.sh").to_string_lossy().into_owned()],
            &home,
            &env,
        )
        .expect("spawn");
        let SpawnedProcess {
            pid,
            mut input,
            stdout: _stdout,
            stderr,
            exited,
        } = spawned;
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut text = String::new();
        while Instant::now() < deadline {
            text = stderr_lines(&stderr).join("\n");
            if text.contains("SAVED_TOKEN") {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(text.contains(&format!("HOME={home}")), "stderr was {text}");
        assert!(text.contains(&format!("PATH={path}")));
        assert!(text.contains("USER=tester"));
        assert!(text.contains("LANG=en_US.UTF-8"));
        assert!(text.contains("SAVED_TOKEN=sk-ant-TEST-0000"));
        assert!(!text.contains("GRAPPLE_LEAKED_VARIABLE"));
        assert!(!text.contains("OPENAI_API_KEY"));
        for line in text.lines() {
            let key = line.split('=').next().unwrap_or("");
            assert!(
                ENV_ALLOWED.contains(&key) || key == "SAVED_TOKEN",
                "unexpected variable {line}"
            );
        }
        terminate_process(pid, move || input.close(), &exited, fast_timeouts());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stage86_process_terninates_a_server_that_ignores_input_and_its_child() {
        let dir = temp_dir("stubborn");
        let home = dir.to_string_lossy().into_owned();
        let pidfile = dir.join("child.pid");
        let mut env = HashMap::new();
        env.insert("HOME".to_string(), home.clone());
        env.insert("PATH".to_string(), "/usr/bin:/bin".to_string());
        let spawned = spawn_process(
            Path::new("/bin/sh"),
            &[
                fixture("stubborn.sh").to_string_lossy().into_owned(),
                pidfile.to_string_lossy().into_owned(),
            ],
            &home,
            &env,
        )
        .expect("spawn");
        let SpawnedProcess {
            pid,
            mut input,
            stdout: _stdout,
            stderr: _stderr,
            exited,
        } = spawned;
        let deadline = Instant::now() + Duration::from_secs(5);
        let child_pid = loop {
            if let Ok(text) = std::fs::read_to_string(&pidfile)
                && let Ok(value) = text.trim().parse::<u32>()
            {
                break value;
            }
            assert!(Instant::now() < deadline, "child pid never appeared");
            thread::sleep(Duration::from_millis(10));
        };
        assert!(!process_gone(child_pid));
        terminate_process(pid, move || input.close(), &exited, fast_timeouts());
        assert!(
            exited.wait(Duration::from_secs(2)),
            "stubborn server exited"
        );
        let deadline = Instant::now() + Duration::from_secs(5);
        while !process_gone(child_pid) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(process_gone(child_pid), "the child program is gone too");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stage86_process_terminates_a_child_left_when_the_parent_leaves() {
        let dir = temp_dir("orphan");
        let home = dir.to_string_lossy().into_owned();
        let pidfile = dir.join("child.pid");
        let mut env = HashMap::new();
        env.insert("HOME".to_string(), home.clone());
        env.insert("PATH".to_string(), "/usr/bin:/bin".to_string());
        let spawned = spawn_process(
            Path::new("/bin/sh"),
            &[
                fixture("orphan.sh").to_string_lossy().into_owned(),
                pidfile.to_string_lossy().into_owned(),
            ],
            &home,
            &env,
        )
        .expect("spawn");
        let SpawnedProcess {
            pid,
            mut input,
            stdout: _stdout,
            stderr: _stderr,
            exited,
        } = spawned;
        let deadline = Instant::now() + Duration::from_secs(5);
        let child_pid = loop {
            if let Ok(text) = std::fs::read_to_string(&pidfile)
                && let Ok(value) = text.trim().parse::<u32>()
            {
                break value;
            }
            assert!(Instant::now() < deadline, "child pid never appeared");
            thread::sleep(Duration::from_millis(10));
        };
        assert!(!process_gone(child_pid));
        terminate_process(pid, move || input.close(), &exited, fast_timeouts());
        assert!(exited.wait(Duration::from_secs(2)), "parent left");
        let deadline = Instant::now() + Duration::from_secs(5);
        while !process_gone(child_pid) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(
            process_gone(child_pid),
            "the child left behind by the parent is gone too"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stage86_start_does_not_block_list_cancel_or_shutdown() {
        let state = McpState::default();
        let values = BTreeMap::new();
        let timeouts = fast_timeouts();
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let (fake_done_tx, fake_done_rx) = mpsc::channel();
        let starter = move |_job: &StartJob| {
            let _ = started_tx.send(());
            let _ = release_rx.recv_timeout(Duration::from_secs(5));
            let _ = fake_done_tx.send(());
            Err(StartFailure {
                message: "Not started.".to_string(),
                log: Vec::new(),
            })
        };
        let state_for_start = state.clone();
        let start_thread = thread::spawn(move || {
            ensure_running_with(
                &state_for_start,
                "s1",
                &values,
                None,
                timeouts,
                None,
                starter,
            )
        });
        started_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("fake start began");

        // mcp_list's inner function returns while the start is waiting.
        let list = list_from_config(
            &McpFile {
                version: 1,
                servers: Vec::new(),
            },
            &state,
            &keys::MemoryStore::default(),
        )
        .expect("list");
        assert!(list.servers.is_empty());

        // Cancel returns while the start is waiting, and a waiting call ends at once.
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut manager = state.lock_manager().expect("manager");
            manager
                .calls
                .insert("call-1".to_string(), Arc::clone(&cancel));
        }
        let state_for_call = state.clone();
        let cancel_for_call = Arc::clone(&cancel);
        let values_for_call = BTreeMap::new();
        let call_thread = thread::spawn(move || {
            ensure_running_with(
                &state_for_call,
                "s1",
                &values_for_call,
                Some(&cancel_for_call),
                fast_timeouts(),
                None,
                |_| {
                    Err(StartFailure {
                        message: "unused".to_string(),
                        log: Vec::new(),
                    })
                },
            )
        });
        cancel_call(&state, "call-1");
        let outcome = call_thread.join().expect("call join");
        assert_eq!(
            outcome.err().map(|error| error.message()),
            Some("Stopped.".to_string())
        );

        // Shutdown returns while the fake start is still waiting, and a second shutdown is harmless.
        shutdown(&state);
        shutdown(&state);

        let _ = release_tx.send(());
        fake_done_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("fake start finished");
        let outcome = start_thread.join().expect("start join");
        assert_eq!(
            outcome.err().map(|error| error.message()),
            Some("Stopped.".to_string())
        );
    }

    #[test]
    fn stage86_login_shell_path_uses_markers_and_adds_known_folders() {
        let shell = fixture("fake-shell.sh");
        let found =
            login_shell_path(&shell.to_string_lossy(), Duration::from_secs(2)).expect("shell path");
        assert_eq!(found, "/custom/bin:/usr/bin");
        let joined = join_path(&found, "/Users/me");
        assert_eq!(
            joined,
            "/custom/bin:/usr/bin:/opt/homebrew/bin:/usr/local/bin:/Users/me/.local/bin"
        );
    }

    #[test]
    fn stage86_tool_signature_changes_with_server_or_tool_changes() {
        let config = sample_server("uvx", &["issues"], &["TOKEN"]);
        let tool = McpToolDef {
            name: "search".to_string(),
            description: "Finds issues.".to_string(),
            input_schema: json!({ "type": "object" }),
        };
        let signature = tool_signature(&config, &tool);
        assert_eq!(signature, tool_signature(&config, &tool));
        let mut changed = tool.clone();
        changed.description = "Finds issues by person.".to_string();
        assert_ne!(signature, tool_signature(&config, &changed));
        let mut edited = config.clone();
        edited.args.push("--project".to_string());
        assert_ne!(signature, tool_signature(&edited, &tool));
    }

    #[test]
    fn stage87_config_save_rules_stale_start_check_and_stopped_errors() {
        let mut server = sample_server("uvx", &["issues"], &["TOKEN"]);
        let signature = config_signature(&server);
        let file = McpFile {
            version: 1,
            servers: vec![server.clone()],
        };
        assert!(config_allows_run(&file, "s1", &signature));
        assert!(!config_allows_run(&file, "s2", &signature));
        let mut off = server.clone();
        off.on = false;
        assert!(!config_allows_run(
            &McpFile {
                version: 1,
                servers: vec![off],
            },
            "s1",
            &signature
        ));
        server.args.push("--changed".to_string());
        assert!(!config_allows_run(
            &McpFile {
                version: 1,
                servers: vec![server],
            },
            "s1",
            &signature
        ));

        // A start that is no longer current is dropped instead of put in running.
        let state = McpState::default();
        let values = BTreeMap::new();
        let session = Arc::new(
            HttpSession::new("http://127.0.0.1:1/mcp", &BTreeMap::new()).expect("session"),
        );
        let never = Arc::new(|| false);
        let outcome = ensure_running_with(
            &state,
            "s1",
            &values,
            None,
            fast_timeouts(),
            Some(never),
            move |_| {
                Ok(RunningServer {
                    connection: RunningConnection::Online {
                        session: Arc::clone(&session),
                    },
                    stopping: Arc::new(AtomicBool::new(false)),
                    values: BTreeMap::new(),
                })
            },
        );
        assert_eq!(
            outcome.err().map(|error| error.message()),
            Some("Stopped.".to_string())
        );
        assert!(
            !state
                .lock_manager()
                .expect("manager")
                .running
                .contains_key("s1")
        );

        record_error(&state, "s1", &values, "Stopped.");
        record_error(&state, "s1", &values, "");
        assert!(
            !state
                .lock_manager()
                .expect("manager")
                .errors
                .contains_key("s1")
        );
        record_error(&state, "s1", &values, "It broke.");
        assert_eq!(
            state
                .lock_manager()
                .expect("manager")
                .errors
                .get("s1")
                .map(String::as_str),
            Some("It broke.")
        );
    }

    #[test]
    fn stage87_origin_change_clears_values_and_signin_and_header_names_are_checked() {
        let store = keys::MemoryStore::default();
        let mut values = BTreeMap::new();
        values.insert("Authorization".to_string(), "sk-ant-TEST-0000".to_string());
        keys::mcp_values_set(&store, "s1", &values).expect("values");
        let entry = McpSignInEntry {
            client_id: "client".to_string(),
            issuer: "https://auth.example".to_string(),
            access_token: Some("token-1111".to_string()),
            ..Default::default()
        };
        mcp_auth::save_entry(&store, "s1", &entry).expect("auth");
        let new_values = BTreeMap::new();
        store_saved_credentials(&store, "s1", &new_values, true).expect("origin change");
        assert!(keys::mcp_values_get(&store, "s1").expect("get").is_empty());
        assert!(
            keys::mcp_auth_get(&store, "s1")
                .expect("auth get")
                .is_none()
        );

        keys::mcp_values_set(&store, "s1", &values).expect("values2");
        mcp_auth::save_entry(&store, "s1", &entry).expect("auth2");
        store_saved_credentials(&store, "s1", &values, false).expect("same origin");
        assert_eq!(keys::mcp_values_get(&store, "s1").expect("get2"), values);
        assert!(mcp_auth::load_entry(&store, "s1").expect("load").is_some());

        let existing = BTreeMap::new();
        let error = sanitize_header_values(
            &existing,
            &[McpValueInput {
                name: "Accept".to_string(),
                value: Some("application/json".to_string()),
            }],
        )
        .expect_err("accept refused");
        assert_eq!(error.message(), "Grapple sets Accept itself.");
        let error = sanitize_header_values(
            &existing,
            &[McpValueInput {
                name: "X-Test".to_string(),
                value: Some("line\nbreak".to_string()),
            }],
        )
        .expect_err("line break");
        assert_eq!(error.message(), "A value can't have a line break.");
        let error = sanitize_header_values(
            &existing,
            &[
                McpValueInput {
                    name: "Authorization".to_string(),
                    value: Some("a".to_string()),
                },
                McpValueInput {
                    name: "authorization".to_string(),
                    value: Some("b".to_string()),
                },
            ],
        )
        .expect_err("duplicate");
        assert!(error.message().contains("two values named"));
        // After an origin change, an old saved value with no new text is not carried over.
        let dropped = sanitize_header_values(
            &existing,
            &[McpValueInput {
                name: "Authorization".to_string(),
                value: None,
            }],
        )
        .expect("dropped");
        assert!(dropped.is_empty());
    }

    #[test]
    fn stage87_online_tool_signature_changes_with_address_and_auth_version() {
        let config = McpServerConfig {
            id: "s1".to_string(),
            name: "linear".to_string(),
            program: String::new(),
            args: Vec::new(),
            address: Some("https://mcp.linear.app/mcp".to_string()),
            on: true,
            values: vec!["Authorization".to_string()],
            tools_off: Vec::new(),
            tools: Vec::new(),
            accepted: None,
            auth: None,
            auth_version: 0,
        };
        let tool = McpToolDef {
            name: "list_issues".to_string(),
            description: "Lists issues.".to_string(),
            input_schema: json!({ "type": "object" }),
        };
        let signature = tool_signature(&config, &tool);
        let base_config_signature = config_signature(&config);
        let mut signed_in = config.clone();
        signed_in.auth_version = 1;
        assert_eq!(config_signature(&signed_in), base_config_signature);
        assert_ne!(signature, tool_signature(&signed_in, &tool));
        let mut moved = config.clone();
        moved.address = Some("https://linear.example.com/mcp".to_string());
        assert_ne!(config_signature(&config), config_signature(&moved));
        assert_ne!(signature, tool_signature(&moved, &tool));
    }

    #[test]
    fn stage87_saved_signin_secrets_are_redacted_and_never_in_public_config() {
        let entry = McpSignInEntry {
            client_id: "client-id".to_string(),
            client_secret: Some("client-secret-9999".to_string()),
            access_token: Some("access-token-1111".to_string()),
            refresh_token: Some("refresh-token-2222".to_string()),
            has_signed_in: true,
            ..Default::default()
        };
        let values = redaction_values(&BTreeMap::new(), Some(&entry));
        let text = redact(
            "token access-token-1111 refresh refresh-token-2222 secret client-secret-9999",
            &values,
        );
        assert!(!text.contains("access-token-1111"));
        assert!(!text.contains("refresh-token-2222"));
        assert!(!text.contains("client-secret-9999"));
        let reply = redact_reply(
            McpCallReply {
                content: json!([{ "type": "text", "text": "access-token-1111" }]),
                structured_content: Some(json!({ "secret": "client-secret-9999" })),
                is_error: false,
            },
            &values,
        );
        let serialized = serde_json::to_string(&reply.content).expect("content");
        assert!(!serialized.contains("access-token-1111"));

        let public = McpAuthPublic {
            issuer: "https://auth.example".to_string(),
            scopes: vec!["mcp:read".to_string()],
            redirect_port: Some(47615),
            authorization_endpoint: Some("https://auth.example/authorize".to_string()),
            token_endpoint: Some("https://auth.example/token".to_string()),
            registration_endpoint: Some("https://auth.example/register".to_string()),
            revocation_endpoint: Some("https://auth.example/revoke".to_string()),
            iss_parameter_supported: true,
            token_auth_methods: vec!["none".to_string()],
        };
        let config = McpServerConfig {
            id: "s1".to_string(),
            name: "linear".to_string(),
            program: String::new(),
            args: Vec::new(),
            address: Some("https://mcp.linear.app/mcp".to_string()),
            on: true,
            values: vec!["Authorization".to_string()],
            tools_off: Vec::new(),
            tools: Vec::new(),
            accepted: None,
            auth: Some(public),
            auth_version: 2,
        };
        let file = McpFile {
            version: 1,
            servers: vec![config],
        };
        let text = serialize_config(&file).expect("serialize");
        assert!(text.contains("https://mcp.linear.app/mcp"));
        assert!(text.contains("https://auth.example/authorize"));
        for secret in [
            "access-token-1111",
            "refresh-token-2222",
            "client-secret-9999",
            "sk-ant-TEST-0000",
        ] {
            assert!(!text.contains(secret));
        }
    }

    #[test]
    fn stage88_saved_signin_requires_same_server_origin_and_refresh_token() {
        let store = keys::MemoryStore::default();
        let entry = McpSignInEntry {
            client_id: "client".to_string(),
            issuer: "https://auth.example".to_string(),
            refresh_token: Some("refresh-1".to_string()),
            ..Default::default()
        };
        mcp_auth::save_entry(&store, "s1", &entry).expect("entry");
        let config = McpServerConfig {
            id: "s1".to_string(),
            name: "linear".to_string(),
            program: String::new(),
            args: Vec::new(),
            address: Some("https://mcp.example/mcp".to_string()),
            on: true,
            values: vec![],
            tools_off: vec![],
            tools: vec![],
            accepted: None,
            auth: None,
            auth_version: 0,
        };
        let file = McpFile {
            version: 1,
            servers: vec![config],
        };
        assert!(
            entry_save_allowed(&file, "s1", "https://mcp.example/other", &store, None)
                .expect("same")
        );
        assert!(
            !entry_save_allowed(&file, "s1", "https://other.example/mcp", &store, None)
                .expect("origin")
        );
        assert!(
            !entry_save_allowed(&file, "s2", "https://mcp.example/mcp", &store, None)
                .expect("missing")
        );
        assert!(
            entry_save_allowed(
                &file,
                "s1",
                "https://mcp.example/mcp",
                &store,
                Some("refresh-1")
            )
            .expect("same token")
        );
        assert!(
            !entry_save_allowed(
                &file,
                "s1",
                "https://mcp.example/mcp",
                &store,
                Some("refresh-old")
            )
            .expect("old token")
        );
    }

    #[test]
    fn stage88_query_values_and_live_tokens_are_redacted() {
        let mut map = redaction_values(&BTreeMap::new(), None);
        add_address_secrets(
            &mut map,
            "https://mcp.example/mcp?key=secret-query-value&x=a%2Bbbbb",
        );
        let text = redact(
            "secret-query-value and a%2Bbbbb and a+bbbb appear here",
            &map,
        );
        assert!(!text.contains("secret-query-value"));
        assert!(!text.contains("a%2Bbbbb"));
        assert!(!text.contains("a+bbbb"));
        add_secret(&mut map, "__access_refresh", "fresh-token-9999");
        assert!(!redact("the token was fresh-token-9999", &map).contains("fresh-token-9999"));
    }

    #[test]
    fn stage88_a_finished_start_job_leaves_no_starting_entry() {
        let state = McpState::default();
        let values = BTreeMap::new();
        let never = Arc::new(|| false);
        let outcome = ensure_running_with(
            &state,
            "s1",
            &values,
            None,
            fast_timeouts(),
            Some(never),
            move |_| {
                Err(StartFailure {
                    message: "Stopped.".to_string(),
                    log: Vec::new(),
                })
            },
        );
        assert_eq!(
            outcome.err().map(|error| error.message()),
            Some("Stopped.".to_string())
        );
        let manager = state.lock_manager().expect("manager");
        assert!(!manager.starting.contains_key("s1"));
        assert!(!manager.running.contains_key("s1"));
    }
}
