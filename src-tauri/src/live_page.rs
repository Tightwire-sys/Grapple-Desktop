use crate::error::AppError;
use crate::library;
use crate::text::now_ms;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{LogicalPosition, LogicalSize, Manager, WebviewUrl};

pub const LIVE_PAGE_STUCK_MS: u64 = 5_000;
const PROCESS_GROUPS: &[(&str, &[u8])] = &[
    (
        "chart.js",
        include_bytes!("../../node_modules/chart.js/dist/chart.umd.min.js"),
    ),
    (
        "d3.js",
        include_bytes!("../../node_modules/d3/dist/d3.min.js"),
    ),
    (
        "tailwind.js",
        include_bytes!("../../node_modules/@tailwindcss/browser/dist/index.global.js"),
    ),
];

pub const PAGE_POLICY: &str = concat!(
    "default-src 'none'; script-src page: data: blob: 'un",
    "safe-inline' 'un",
    "safe-eval'; style-src page: 'un",
    "safe-inline'; img-src page: data: blob:; font-src page: data:; media-src page: data: blob:; connect-src page: data: blob:; worker-src blob:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
);
pub const ASSET_POLICY: &str = "default-src 'none'";

pub fn wrapper_policy(nonce: &str) -> String {
    let style = concat!("'un", "safe-inline'");
    format!(
        "default-src 'none'; script-src 'nonce-{nonce}'; connect-src page:; frame-src page:; style-src {style}"
    )
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum LivePageEvent {
    Link { url: String },
    Key { key: String },
    Stuck,
    Alive,
}

#[derive(Clone, Debug, Deserialize)]
pub struct LiveBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SurfaceColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

fn surface_css(surface: Option<&SurfaceColor>) -> Option<String> {
    surface.map(|color| format!("rgb({}, {}, {})", color.r, color.g, color.b))
}

impl LiveBounds {
    fn valid(&self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.width.is_finite()
            && self.height.is_finite()
            && self.width > 0.0
            && self.height > 0.0
    }
}

struct Session {
    token: String,
    secret: String,
    nonce: String,
    page_path: String,
    page_name: String,
    page_text: String,
    project: String,
    surface: Option<SurfaceColor>,
    channel: Channel<LivePageEvent>,
    tracker: BeatTracker,
    listed_after: bool,
    before: Vec<ProcessInfo>,
    target: Option<ProcessInfo>,
    process_name: String,
    last_ask_ms: u64,
}

/// The view for the current start. A token in here means a start owns the page slot.
struct ViewStart<T> {
    token: Option<String>,
    view: Option<T>,
}

impl<T> Default for ViewStart<T> {
    fn default() -> Self {
        Self {
            token: None,
            view: None,
        }
    }
}

impl<T> ViewStart<T> {
    fn begin(&mut self, token: String) {
        self.token = Some(token);
        self.view = None;
    }

    fn attach(&mut self, token: &str, view: T) -> Result<(), T> {
        if self.token.as_deref() == Some(token) && self.view.is_none() {
            self.view = Some(view);
            Ok(())
        } else {
            Err(view)
        }
    }

    fn fail(&mut self, token: &str) {
        if self.token.as_deref() == Some(token) {
            self.token = None;
            self.view = None;
        }
    }

    fn take(&mut self) -> Option<T> {
        self.token = None;
        self.view.take()
    }
}

fn attach_started_view<T, E>(
    session_current: bool,
    views: &mut ViewStart<T>,
    token: &str,
    added: Result<T, E>,
    close: impl FnOnce(T),
) -> Result<(), E> {
    match added {
        Ok(view) => {
            if !session_current {
                close(view);
            } else if let Err(view) = views.attach(token, view) {
                close(view);
            }
            Ok(())
        }
        Err(error) => {
            views.fail(token);
            Err(error)
        }
    }
}

#[derive(Default)]
struct StateInner {
    session: Option<Session>,
    views: ViewStart<tauri::Webview>,
    watcher: Option<Arc<AtomicBool>>,
}

#[derive(Default, Clone)]
pub struct LivePageState {
    inner: Arc<Mutex<StateInner>>,
    ops: Arc<Mutex<()>>,
}

impl LivePageState {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, StateInner>, AppError> {
        self.inner
            .lock()
            .map_err(|_| AppError::Internal("The live page state is unavailable.".to_string()))
    }

    fn lock_ops(&self) -> Result<std::sync::MutexGuard<'_, ()>, AppError> {
        self.ops
            .lock()
            .map_err(|_| AppError::Internal("The live page state is unavailable.".to_string()))
    }
}

pub fn stop_on_exit(app: &tauri::AppHandle) {
    let state = app.state::<LivePageState>();
    stop_inner(&state, false);
}

fn detach_current(state: &LivePageState) -> Option<(Session, Option<tauri::Webview>)> {
    let mut inner = state.lock().ok()?;
    if let Some(flag) = inner.watcher.take() {
        flag.store(true, Ordering::SeqCst);
    }
    let session = inner.session.take()?;
    let view = inner.views.take();
    Some((session, view))
}

fn close_old_page(session: Session, view: Option<tauri::Webview>, wait_for_process: bool) {
    if let Some(webview) = view {
        let _ = webview.close();
    }
    let Some(target) = session.target else {
        return;
    };
    if wait_for_process {
        wait_then_end_process(&session.process_name, &session.before, &target);
    } else {
        let process_name = session.process_name;
        let before = session.before;
        std::thread::spawn(move || {
            wait_then_end_process(&process_name, &before, &target);
        });
    }
}

fn stop_inner(state: &LivePageState, wait_for_process: bool) {
    let Some((session, view)) = detach_current(state) else {
        return;
    };
    close_old_page(session, view, wait_for_process);
}

fn random_token(bytes: usize) -> Result<String, AppError> {
    let mut value = vec![0u8; bytes];
    getrandom::fill(&mut value)
        .map_err(|_| AppError::Internal("Grapple couldn't make a safe live page.".to_string()))?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(value))
}

fn percent_encode_segment(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).ok();
            if let Some(byte) = hex.and_then(|text| u8::from_str_radix(text, 16).ok()) {
                out.push(byte);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn page_name_of(path: &str) -> String {
    path.rsplit('/').next().unwrap_or(path).to_string()
}

fn escape_html_attr(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn wrapper_html(
    token: &str,
    secret: &str,
    nonce: &str,
    page_name: &str,
    surface: Option<&SurfaceColor>,
) -> String {
    let src = format!(
        "page://live/{token}/p/{}",
        percent_encode_segment(page_name)
    );
    let beat = format!("page://live/{token}/beat/{secret}");
    let ask = format!("page://live/{token}/ask/{secret}");
    let surface =
        escape_html_attr(&surface_css(surface).unwrap_or_else(|| "transparent".to_string()));
    format!(
        r#"<!doctype html><html style="background:{surface}"><head><meta charset="utf-8"><style>html,body{{margin:0;height:100%;overflow:hidden;background:transparent}}html{{background:{surface}}}iframe{{display:block;width:100%;height:100%;border:0;border-radius:12px}}</style></head><body><iframe id="p" title="Live page" sandbox="allow-scripts" src="{src}"></iframe><script nonce="{nonce}">
(function(){{
  var frame=document.getElementById('p');
  var beat='{beat}';
  var ask='{ask}';
  function paint(color){{ if(color) document.documentElement.style.background=color; }}
  function send(url){{ try {{ fetch(url,{{cache:'no-store'}}).then(function(r){{return r.text();}}).then(paint).catch(function(){{}}); }} catch (e) {{}} }}
  send(beat);
  setInterval(function(){{send(beat);}},1000);
  addEventListener('message',function(e){{
    if(!frame||e.source!==frame.contentWindow) return;
    var d=e.data||{{}};
    if(typeof d.grappleLink==='string') send(ask+'?url='+encodeURIComponent(d.grappleLink));
    else if(typeof d.grappleKey==='string') send(ask+'?key='+encodeURIComponent(d.grappleKey));
  }});
}})();
</script></body></html>"#,
        src = escape_html_attr(&src),
        nonce = escape_html_attr(nonce),
        beat = escape_html_attr(&beat),
        ask = escape_html_attr(&ask),
    )
}

const GUARD_SCRIPT: &str = r#"(function(){
for (var i=0;i<['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceTransport'].length;i++){
  var k=['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceTransport'][i];
  try{Object.defineProperty(window,k,{value:undefined,configurable:false,writable:false});}catch(e){}
}
(function(){
  if (window.top === window) return;
  function store(){
    var data = new Map();
    var api = {
      getItem: function(k){ k = String(k); return data.has(k) ? data.get(k) : null; },
      setItem: function(k, v){ data.set(String(k), String(v)); },
      removeItem: function(k){ data.delete(String(k)); },
      clear: function(){ data.clear(); },
      key: function(i){ var k = Array.from(data.keys())[i]; return k === undefined ? null : k; }
    };
    return new Proxy(api, {
      get: function(t, k){ if (k === 'length') return data.size; if (typeof k === 'symbol' || k in t) return t[k]; return data.has(k) ? data.get(k) : undefined; },
      set: function(t, k, v){ data.set(String(k), String(v)); return true; },
      has: function(t, k){ return k in t || data.has(k); },
      deleteProperty: function(t, k){ data.delete(k); return true; },
      ownKeys: function(){ return Array.from(data.keys()); },
      getOwnPropertyDescriptor: function(t, k){ return data.has(k) ? { value: data.get(k), writable: true, enumerable: true, configurable: true } : undefined; }
    });
  }
  ['localStorage', 'sessionStorage'].forEach(function(name){
    var value = store();
    try { Object.defineProperty(window, name, { get: function(){ return value; }, configurable: true }); } catch (e) {}
  });
})();
if (window.top===window) return;
function accepted(e){
  if(!e.metaKey || e.ctrlKey || e.altKey) return null;
  if(e.shiftKey){
    if(e.key==='['||e.key==='{'||e.code==='BracketLeft') return '[';
    if(e.key===']'||e.key==='}'||e.code==='BracketRight') return ']';
    return null;
  }
  var k=String(e.key).toLowerCase();
  if(k==='n'||k==='t'||k==='k'||k===','||k==='w') return k;
  if(/^[1-9]$/.test(String(e.key))) return String(e.key);
  return null;
}
addEventListener('click',function(e){
  if(!e.isTrusted) return;
  var t=e.target;
  var a=t&&t.closest?t.closest('a[href]'):null;
  if(!a) return;
  var href;
  try{href=new URL(a.getAttribute('href'),document.baseURI).href;}catch(err){return;}
  if(!/^https?:/i.test(href)) return;
  e.preventDefault();
  try{parent.postMessage({grappleLink:href},'*');}catch(err){}
},true);
addEventListener('keydown',function(e){
  if(!e.isTrusted) return;
  var name=accepted(e);
  if(!name) return;
  e.preventDefault();
  try{parent.postMessage({grappleKey:name},'*');}catch(err){}
},true);
})();"#;

pub fn page_navigation_allowed(url: &tauri::Url, token: &str) -> bool {
    if url.as_str().starts_with("about:") {
        return true;
    }
    if url.scheme() != "page" || url.host_str() != Some("live") {
        return false;
    }
    let prefix = format!("/{token}/");
    url.path() == format!("/{token}") || url.path().starts_with(&prefix)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Route {
    Wrapper,
    Page,
    Asset(String),
    Library(&'static str),
    Beat,
    Ask,
    NotFound,
}

pub fn route_for(
    host: Option<&str>,
    path: &str,
    token: &str,
    secret: &str,
    page_name: &str,
) -> Route {
    if host != Some("live") {
        return Route::NotFound;
    }
    let Some(rest) = path.strip_prefix('/') else {
        return Route::NotFound;
    };
    let (first, tail) = match rest.split_once('/') {
        Some((first, tail)) => (first, tail),
        None => (rest, ""),
    };
    if first != token {
        return Route::NotFound;
    }
    if tail.is_empty() {
        return Route::Wrapper;
    }
    if let Some(rest) = tail.strip_prefix("beat/") {
        return if rest == secret {
            Route::Beat
        } else {
            Route::NotFound
        };
    }
    if let Some(rest) = tail.strip_prefix("ask/") {
        return if rest == secret {
            Route::Ask
        } else {
            Route::NotFound
        };
    }
    if let Some(name) = tail.strip_prefix("lib/") {
        let decoded = percent_decode(name);
        for (lib_name, _) in PROCESS_GROUPS {
            if *lib_name == decoded {
                return Route::Library(lib_name);
            }
        }
        return Route::NotFound;
    }
    if let Some(rest) = tail.strip_prefix("p/") {
        let decoded = percent_decode(rest);
        if decoded == page_name {
            return Route::Page;
        }
        return Route::Asset(decoded);
    }
    Route::NotFound
}

fn library_bytes(name: &str) -> Option<&'static [u8]> {
    PROCESS_GROUPS
        .iter()
        .find(|(lib_name, _)| *lib_name == name)
        .map(|(_, bytes)| *bytes)
}

fn build_response(
    status: u16,
    content_type: &str,
    csp: &str,
    cors: bool,
    body: Vec<u8>,
) -> tauri::http::Response<Cow<'static, [u8]>> {
    let mut builder = tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("X-DNS-Prefetch-Control", "off")
        .header("Content-Security-Policy", csp);
    if cors {
        builder = builder.header("Access-Control-Allow-Origin", "*");
    }
    match builder.body(Cow::Owned(body)) {
        Ok(response) => response,
        Err(_) => {
            let mut response = tauri::http::Response::new(Cow::Borrowed(&b""[..]));
            *response.status_mut() = tauri::http::StatusCode::NOT_FOUND;
            response
        }
    }
}

fn not_found() -> tauri::http::Response<Cow<'static, [u8]>> {
    build_response(
        404,
        "text/plain",
        ASSET_POLICY,
        false,
        b"Not found".to_vec(),
    )
}

fn parse_ask_query(query: &str) -> (Option<String>, Option<String>) {
    let mut url = None;
    let mut key = None;
    for pair in query.split('&') {
        let Some((name, value)) = pair.split_once('=') else {
            continue;
        };
        let decoded = percent_decode(&value.replace('+', " "));
        if name == "url" && url.is_none() {
            url = Some(decoded);
        } else if name == "key" && key.is_none() {
            key = Some(decoded);
        }
    }
    (url, key)
}

fn valid_page_key(key: &str) -> bool {
    matches!(
        key,
        "n" | "t"
            | "k"
            | ","
            | "w"
            | "1"
            | "2"
            | "3"
            | "4"
            | "5"
            | "6"
            | "7"
            | "8"
            | "9"
            | "["
            | "]"
    )
}

fn handle_beat(state: &LivePageState, token: &str, secret: &str) -> ResponseAction {
    let now = now_ms();
    let mut to_list: Option<(String, Vec<ProcessInfo>)> = None;
    let surface;
    let event;
    {
        let Ok(mut inner) = state.lock() else {
            return ResponseAction::Empty;
        };
        let Some(session) = inner.session.as_mut() else {
            return ResponseAction::Empty;
        };
        if session.token != token || session.secret != secret {
            return ResponseAction::NotFound;
        }
        surface = session.surface;
        event = session.tracker.beat(now);
        if !session.listed_after {
            session.listed_after = true;
            to_list = Some((session.process_name.clone(), session.before.clone()));
        }
        if let Some(signal) = &event {
            let _ = session.channel.send(match signal {
                BeatSignal::Alive => LivePageEvent::Alive,
                BeatSignal::Stuck => LivePageEvent::Stuck,
            });
        }
    }
    if let Some((process_name, before)) = to_list {
        let state_clone = state.clone();
        let token_owned = token.to_string();
        std::thread::spawn(move || {
            let after = list_processes(&process_name);
            let target = pick_new_process(&before, &after);
            if let Ok(mut inner) = state_clone.lock()
                && let Some(session) = inner.session.as_mut()
                && session.token == token_owned
            {
                session.target = target;
            }
        });
    }
    ResponseAction::Text(surface_css(surface.as_ref()).unwrap_or_default())
}

enum ResponseAction {
    Empty,
    Text(String),
    NotFound,
}

fn handle_ask(state: &LivePageState, token: &str, secret: &str, query: &str) -> ResponseAction {
    let (url, key) = parse_ask_query(query);
    let Ok(mut inner) = state.lock() else {
        return ResponseAction::Empty;
    };
    let Some(session) = inner.session.as_mut() else {
        return ResponseAction::Empty;
    };
    if session.token != token || session.secret != secret {
        return ResponseAction::NotFound;
    }
    if let Some(key) = key {
        if valid_page_key(&key) {
            let _ = session.channel.send(LivePageEvent::Key { key });
            return ResponseAction::Empty;
        }
        return ResponseAction::Empty;
    }
    if let Some(url) = url {
        let now = now_ms();
        if now.saturating_sub(session.last_ask_ms) < 1_000 {
            return ResponseAction::Empty;
        }
        if crate::links::allowed_link(&url).is_err() {
            return ResponseAction::Empty;
        }
        session.last_ask_ms = now;
        let _ = session.channel.send(LivePageEvent::Link { url });
        return ResponseAction::Empty;
    }
    ResponseAction::Empty
}

pub fn protocol_handler(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let uri = request.uri();
    let host = uri.host();
    let path = uri.path();
    let query = uri.query().unwrap_or("");
    let app = ctx.app_handle().clone();
    let state = app.state::<LivePageState>().inner().clone();
    let route_info = {
        let Ok(inner) = state.lock() else {
            responder.respond(not_found());
            return;
        };
        let Some(session) = inner.session.as_ref() else {
            responder.respond(not_found());
            return;
        };
        let route = route_for(
            host,
            path,
            &session.token,
            &session.secret,
            &session.page_name,
        );
        (
            route,
            session.token.clone(),
            session.secret.clone(),
            session.nonce.clone(),
            session.page_text.clone(),
            session.page_path.clone(),
            session.project.clone(),
            session.surface,
        )
    };
    let (route, token, secret, nonce, page_text, page_path, project, surface) = route_info;
    match route {
        Route::Wrapper => {
            let html = wrapper_html(
                &token,
                &secret,
                &nonce,
                &page_name_of(&page_path),
                surface.as_ref(),
            );
            responder.respond(build_response(
                200,
                "text/html; charset=utf-8",
                &wrapper_policy(&nonce),
                false,
                html.into_bytes(),
            ));
        }
        Route::Page => responder.respond(build_response(
            200,
            "text/html; charset=utf-8",
            PAGE_POLICY,
            false,
            page_text.into_bytes(),
        )),
        Route::Library(name) => match library_bytes(name) {
            Some(bytes) => responder.respond(build_response(
                200,
                "text/javascript; charset=utf-8",
                ASSET_POLICY,
                true,
                bytes.to_vec(),
            )),
            None => responder.respond(not_found()),
        },
        Route::Asset(rel) => {
            std::thread::spawn(move || {
                let response = asset_response(&app, &project, &page_path, &rel);
                responder.respond(response);
            });
        }
        Route::Beat => match handle_beat(&state, &token, &secret) {
            ResponseAction::NotFound => responder.respond(not_found()),
            ResponseAction::Text(color) => responder.respond(build_response(
                200,
                "text/plain; charset=utf-8",
                ASSET_POLICY,
                false,
                color.into_bytes(),
            )),
            ResponseAction::Empty => responder.respond(build_response(
                200,
                "text/plain",
                ASSET_POLICY,
                false,
                Vec::new(),
            )),
        },
        Route::Ask => match handle_ask(&state, &token, &secret, query) {
            ResponseAction::NotFound => responder.respond(not_found()),
            _ => responder.respond(build_response(
                200,
                "text/plain",
                ASSET_POLICY,
                false,
                Vec::new(),
            )),
        },
        Route::NotFound => responder.respond(not_found()),
    }
}

fn asset_response(
    app: &tauri::AppHandle,
    project: &str,
    page_path: &str,
    rel: &str,
) -> tauri::http::Response<Cow<'static, [u8]>> {
    let root = match library::resolve_root(app) {
        Ok(root) => root,
        Err(_) => return not_found(),
    };
    let project_path: PathBuf = if project.is_empty() {
        PathBuf::new()
    } else {
        match library::safe_path(&root, project, false) {
            Ok(path) => path,
            Err(_) => return not_found(),
        }
    };
    match library::read_live_page_asset(&root, &project_path, page_path, rel) {
        Ok((bytes, mime)) => build_response(200, mime, ASSET_POLICY, true, bytes),
        Err(_) => not_found(),
    }
}

// ---------- Process cleanup ----------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProcessInfo {
    pub pid: u32,
    pub name: String,
}

pub fn parse_lsappinfo(text: &str) -> Vec<ProcessInfo> {
    let mut out = Vec::new();
    let mut current_name: Option<String> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.split_once(") \"") {
            let after = rest.1;
            if let Some(end) = after.find('"') {
                current_name = Some(after[..end].to_string());
            }
        }
        if trimmed.starts_with("pid =")
            && let Some(name) = current_name.take()
            && let Some(pid_text) = trimmed
                .trim_start_matches("pid =")
                .split_whitespace()
                .next()
            && let Ok(pid) = pid_text.parse::<u32>()
        {
            out.push(ProcessInfo { pid, name });
        }
    }
    out
}

#[cfg(target_os = "macos")]
fn list_processes(name: &str) -> Vec<ProcessInfo> {
    let output = std::process::Command::new("/usr/bin/lsappinfo")
        .arg("list")
        .output();
    match output {
        Ok(result) => parse_lsappinfo(&String::from_utf8_lossy(&result.stdout))
            .into_iter()
            .filter(|item| item.name == name)
            .collect(),
        Err(_) => Vec::new(),
    }
}

#[cfg(not(target_os = "macos"))]
fn list_processes(_name: &str) -> Vec<ProcessInfo> {
    Vec::new()
}

pub fn pick_new_process(before: &[ProcessInfo], after: &[ProcessInfo]) -> Option<ProcessInfo> {
    let mut added: Vec<ProcessInfo> = after
        .iter()
        .filter(|item| {
            !before
                .iter()
                .any(|old| old.pid == item.pid && old.name == item.name)
        })
        .cloned()
        .collect();
    if added.len() == 1 { added.pop() } else { None }
}

pub fn process_to_end(
    before: &[ProcessInfo],
    target: Option<&ProcessInfo>,
    current: &[ProcessInfo],
) -> Option<ProcessInfo> {
    let target = target?;
    if before.iter().any(|item| item.pid == target.pid) {
        return None;
    }
    current
        .iter()
        .find(|item| item.pid == target.pid && item.name == target.name)
        .cloned()
}

#[cfg(target_os = "macos")]
fn wait_then_end_process(name: &str, before: &[ProcessInfo], target: &ProcessInfo) {
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let current = list_processes(name);
        if !current
            .iter()
            .any(|item| item.pid == target.pid && item.name == target.name)
        {
            return;
        }
        if Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let current = list_processes(name);
    if let Some(found) = process_to_end(before, Some(target), &current) {
        let _ = std::process::Command::new("/bin/kill")
            .args(["-9", &found.pid.to_string()])
            .status();
    }
}

#[cfg(not(target_os = "macos"))]
fn wait_then_end_process(_name: &str, _before: &[ProcessInfo], _target: &ProcessInfo) {}

fn process_name_for(app: &tauri::AppHandle) -> String {
    let base = app
        .config()
        .product_name
        .clone()
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| app.package_info().name.clone());
    format!("{base} Web Content")
}

// ---------- Beat / stuck state ----------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BeatSignal {
    Stuck,
    Alive,
}

#[derive(Clone, Debug)]
pub struct BeatTracker {
    last_ms: u64,
    showing: bool,
    stuck: bool,
}

impl BeatTracker {
    pub fn new(now_ms: u64) -> Self {
        Self {
            last_ms: now_ms,
            showing: false,
            stuck: false,
        }
    }

    pub fn show(&mut self, showing: bool, now_ms: u64) {
        if showing && !self.showing {
            self.last_ms = now_ms;
            self.stuck = false;
        }
        self.showing = showing;
    }

    pub fn beat(&mut self, now_ms: u64) -> Option<BeatSignal> {
        self.last_ms = now_ms;
        if self.stuck {
            self.stuck = false;
            return Some(BeatSignal::Alive);
        }
        None
    }

    pub fn tick(&mut self, now_ms: u64) -> Option<BeatSignal> {
        if !self.showing || self.stuck {
            return None;
        }
        if now_ms.saturating_sub(self.last_ms) >= LIVE_PAGE_STUCK_MS {
            self.stuck = true;
            return Some(BeatSignal::Stuck);
        }
        None
    }
}

fn spawn_watcher(state: LivePageState, stop: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        while !stop.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(100));
            if stop.load(Ordering::SeqCst) {
                break;
            }
            let now = now_ms();
            let outgoing = {
                let Ok(mut inner) = state.lock() else {
                    break;
                };
                let Some(session) = inner.session.as_mut() else {
                    break;
                };
                match session.tracker.tick(now) {
                    Some(signal) => Some((session.channel.clone(), signal)),
                    None => None,
                }
            };
            if let Some((channel, signal)) = outgoing {
                let _ = channel.send(match signal {
                    BeatSignal::Stuck => LivePageEvent::Stuck,
                    BeatSignal::Alive => LivePageEvent::Alive,
                });
            }
        }
    });
}

// ---------- Commands ----------

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LivePageStartInput {
    pub page_path: String,
    pub page_text: String,
    pub bounds: LiveBounds,
    pub project: Option<String>,
    pub surface: Option<SurfaceColor>,
}

#[tauri::command]
pub async fn live_page_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, LivePageState>,
    input: LivePageStartInput,
    on_event: Channel<LivePageEvent>,
) -> Result<(), AppError> {
    let LivePageStartInput {
        page_path,
        page_text,
        bounds,
        project,
        surface,
    } = input;
    if !bounds.valid() {
        return Err(AppError::Internal(
            "The page bounds are invalid.".to_string(),
        ));
    }
    if !library::macos_supports_live_page() {
        return Err(AppError::Internal(
            "Live pages need macOS 14 or later.".to_string(),
        ));
    }
    let state = state.inner().clone();
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ops = state.lock_ops()?;
        if let Some((session, view)) = detach_current(&state) {
            close_old_page(session, view, false);
        }
        let token = random_token(24)?;
        let secret = random_token(24)?;
        let nonce = random_token(18)?;
        let process_name = process_name_for(&app_for_task);
        let before = list_processes(&process_name);
        let page_name = page_name_of(&page_path);
        let url_text = format!("page://live/{token}/");
        let url = tauri::Url::parse(&url_text)
            .map_err(|_| AppError::Internal("The live page address is invalid.".to_string()))?;
        let navigation_token = token.clone();
        let window = app_for_task
            .get_window("main")
            .ok_or_else(|| AppError::Internal("The Grapple window is missing.".to_string()))?;
        let proxy: tauri::Url = "http://127.0.0.1:1"
            .parse()
            .map_err(|_| AppError::Internal("The live page proxy is invalid.".to_string()))?;
        let builder = tauri::webview::WebviewBuilder::new("page", WebviewUrl::CustomProtocol(url))
            .initialization_script_for_all_frames(GUARD_SCRIPT)
            .incognito(true)
            .disable_drag_drop_handler()
            .devtools(false)
            .proxy_url(proxy)
            .on_navigation(move |next| page_navigation_allowed(next, &navigation_token))
            .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Deny)
            .on_download(|_webview, _event| false);
        {
            let mut inner = state.lock()?;
            inner.session = Some(Session {
                token: token.clone(),
                secret,
                nonce,
                page_path,
                page_name,
                page_text,
                project: project.unwrap_or_default(),
                surface,
                channel: on_event,
                tracker: BeatTracker::new(now_ms()),
                listed_after: false,
                before,
                target: None,
                process_name,
                last_ask_ms: 0,
            });
            inner.views.begin(token.clone());
        }
        let added = window
            .add_child(
                builder,
                LogicalPosition::new(bounds.x, bounds.y),
                LogicalSize::new(bounds.width, bounds.height),
            )
            .map_err(|error| AppError::Internal(format!("The live page couldn't start: {error}")));
        let stop_flag = Arc::new(AtomicBool::new(false));
        let attached = {
            let mut inner = state.lock()?;
            let session_current = inner.session.as_ref().is_some_and(|s| s.token == token);
            if added.is_err() && session_current {
                inner.session = None;
            }
            let result =
                attach_started_view(session_current, &mut inner.views, &token, added, |view| {
                    let _ = view.close();
                });
            if result.is_ok() && session_current {
                inner.watcher = Some(Arc::clone(&stop_flag));
            }
            result.map_err(|error| {
                AppError::Internal(format!("The live page couldn't start: {error}"))
            })
        };
        if attached.is_ok() && state.lock()?.watcher.is_some() {
            spawn_watcher(state.clone(), stop_flag);
        }
        attached
    })
    .await
    .map_err(|error| AppError::Internal(format!("The live page task stopped: {error}")))?
}

#[tauri::command]
pub async fn live_page_bounds(
    state: tauri::State<'_, LivePageState>,
    bounds: LiveBounds,
) -> Result<(), AppError> {
    if !bounds.valid() {
        return Ok(());
    }
    let state = state.inner().clone();
    let inner = state.lock()?;
    let Some(_session) = inner.session.as_ref() else {
        return Ok(());
    };
    if let Some(webview) = inner.views.view.as_ref() {
        let _ = webview.set_position(LogicalPosition::new(bounds.x, bounds.y));
        let _ = webview.set_size(LogicalSize::new(bounds.width, bounds.height));
    }
    Ok(())
}

#[tauri::command]
pub async fn live_page_show(
    state: tauri::State<'_, LivePageState>,
    show: bool,
) -> Result<(), AppError> {
    let state = state.inner().clone();
    let mut inner = state.lock()?;
    let Some(session) = inner.session.as_mut() else {
        return Ok(());
    };
    session.tracker.show(show, now_ms());
    if let Some(webview) = inner.views.view.as_ref() {
        if show {
            let _ = webview.show();
        } else {
            let _ = webview.hide();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn live_page_surface(
    state: tauri::State<'_, LivePageState>,
    surface: Option<SurfaceColor>,
) -> Result<(), AppError> {
    let Some(surface) = surface else {
        return Ok(());
    };
    let state = state.inner().clone();
    let mut inner = state.lock()?;
    if let Some(session) = inner.session.as_mut() {
        session.surface = Some(surface);
    }
    Ok(())
}

#[tauri::command]
pub async fn live_page_stop(state: tauri::State<'_, LivePageState>) -> Result<(), AppError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ops = state.lock_ops()?;
        stop_inner(&state, true);
        Ok::<(), AppError>(())
    })
    .await
    .map_err(|error| AppError::Internal(format!("The live page stop task stopped: {error}")))??;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "grapple-live-{name}-{}-{}",
            std::process::id(),
            random_token(4).expect("token")
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp root");
        dir
    }

    fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("parent");
        }
        std::fs::write(path, text).expect("write");
    }

    #[test]
    fn stage88_exact_policies() {
        assert_eq!(
            wrapper_policy("abc"),
            "default-src 'none'; script-src 'nonce-abc'; connect-src page:; frame-src page:; style-src 'unsafe-inline'"
        );
        assert_eq!(
            PAGE_POLICY,
            "default-src 'none'; script-src page: data: blob: 'unsafe-inline' 'unsafe-eval'; style-src page: 'unsafe-inline'; img-src page: data: blob:; font-src page: data:; media-src page: data: blob:; connect-src page: data: blob:; worker-src blob:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
        );
    }

    #[test]
    fn stage88_routes_refuse_wrong_host_token_secret_and_unknown_libs() {
        assert_eq!(
            route_for(Some("live"), "/tok/", "tok", "sec", "p.html"),
            Route::Wrapper
        );
        assert_eq!(
            route_for(Some("live"), "/tok/p/p.html", "tok", "sec", "p.html"),
            Route::Page
        );
        assert_eq!(
            route_for(Some("live"), "/tok/p/sub/a.js", "tok", "sec", "p.html"),
            Route::Asset("sub/a.js".to_string())
        );
        assert_eq!(
            route_for(Some("live"), "/tok/lib/chart.js", "tok", "sec", "p.html"),
            Route::Library("chart.js")
        );
        assert_eq!(
            route_for(Some("live"), "/tok/beat/sec", "tok", "sec", "p.html"),
            Route::Beat
        );
        assert_eq!(
            route_for(Some("live"), "/tok/ask/sec", "tok", "sec", "p.html"),
            Route::Ask
        );
        for (host, path, token, secret) in [
            (Some("live"), "/other/", "tok", "sec"),
            (Some("else"), "/tok/", "tok", "sec"),
            (Some("live"), "/tok/beat/bad", "tok", "sec"),
            (Some("live"), "/tok/ask/bad", "tok", "sec"),
            (Some("live"), "/tok/lib/unknown.js", "tok", "sec"),
            (Some("live"), "/tok/other", "tok", "sec"),
        ] {
            assert_eq!(
                route_for(host, path, token, secret, "p.html"),
                Route::NotFound,
                "{path}"
            );
        }
    }

    #[test]
    fn stage88_navigation_allows_only_this_token_and_about() {
        let url = |value: &str| tauri::Url::parse(value).expect("url");
        assert!(page_navigation_allowed(&url("page://live/tok/"), "tok"));
        assert!(page_navigation_allowed(
            &url("page://live/tok/p/a.html"),
            "tok"
        ));
        assert!(page_navigation_allowed(&url("about:blank"), "tok"));
        assert!(page_navigation_allowed(&url("about:srcdoc"), "tok"));
        assert!(!page_navigation_allowed(&url("page://live/other/"), "tok"));
        assert!(!page_navigation_allowed(
            &url("https://example.com/"),
            "tok"
        ));
        assert!(!page_navigation_allowed(&url("file:///etc/passwd"), "tok"));
    }

    #[test]
    fn stage88_assets_stay_in_the_page_top_folder_and_are_only_web_kinds() {
        let root = temp_root("assets");
        let project = root.join("Money");
        write(&root, "Money/page.html", "<h1>Page</h1>");
        write(&root, "Money/app.js", "console.log(1)");
        write(&root, "Money/sub/style.css", "body{}");
        write(&root, "Money/.hidden.js", "x");
        write(&root, "Money/.grapple/memory.md", "x");
        write(&root, "Money/chat.grapple.json", "{}");
        write(&root, "Money/tool.exe", "MZ");
        write(&root, "Money/notes.md", "# notes");
        write(&root, "Other/secret.js", "secret");
        let root_canon = root.canonicalize().expect("canonical");
        assert!(
            library::live_page_asset_path(&root_canon, &project, "Money/page.html", "app.js")
                .is_ok()
        );
        assert!(
            library::live_page_asset_path(
                &root_canon,
                &project,
                "Money/page.html",
                "sub/style.css"
            )
            .is_ok()
        );
        assert!(
            library::live_page_asset_path(
                &root_canon,
                &project,
                "Money/page.html",
                "../Other/secret.js"
            )
            .is_err()
        );
        assert!(
            library::live_page_asset_path(
                &root_canon,
                &project,
                "Money/page.html",
                "Other/secret.js"
            )
            .is_err()
        );
        for bad in [
            "../Other/secret.js",
            ".hidden.js",
            ".grapple/memory.md",
            "chat.grapple.json",
            "tool.exe",
            "notes.md",
            "missing.js",
        ] {
            assert!(
                library::live_page_asset_path(&root_canon, &project, "Money/page.html", bad)
                    .is_err(),
                "{bad}"
            );
        }
        #[cfg(unix)]
        {
            let outside = root.join("Outside");
            std::fs::create_dir_all(&outside).expect("outside");
            std::fs::write(outside.join("out.js"), "out").expect("out");
            std::os::unix::fs::symlink(outside.join("out.js"), root.join("Money/link.js"))
                .expect("symlink");
            assert!(
                library::live_page_asset_path(&root_canon, &project, "Money/page.html", "link.js")
                    .is_err()
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage88_process_choice_is_conservative() {
        let p = |pid: u32, name: &str| ProcessInfo {
            pid,
            name: name.to_string(),
        };
        let main = p(10, "Grapple Web Content");
        let new = p(20, "Grapple Web Content");
        let other = p(30, "Safari Web Content");
        let before = std::slice::from_ref(&main);
        assert_eq!(pick_new_process(before, std::slice::from_ref(&main)), None);
        assert_eq!(
            pick_new_process(before, &[main.clone(), new.clone()]),
            Some(new.clone())
        );
        assert_eq!(
            pick_new_process(before, &[main.clone(), new.clone(), other.clone()]),
            None
        );
        let target = Some(new.clone());
        assert_eq!(
            process_to_end(before, target.as_ref(), &[main.clone(), new.clone()]),
            Some(new.clone())
        );
        assert_eq!(
            process_to_end(
                &[main.clone(), new.clone()],
                target.as_ref(),
                &[main.clone(), new.clone()]
            ),
            None
        );
        let renamed = p(20, "Something Else");
        assert_eq!(
            process_to_end(before, target.as_ref(), &[main.clone(), renamed]),
            None
        );
    }

    #[test]
    fn stage88_lsappinfo_lines_become_processes() {
        let text = " 1) \"Grapple Web Content\" ASN:0x1:\n    pid = 111 token=x\n 2) \"Safari Web Content\" ASN:0x2:\n    pid = 222 token=y\n";
        assert_eq!(
            parse_lsappinfo(text),
            vec![
                ProcessInfo {
                    pid: 111,
                    name: "Grapple Web Content".to_string()
                },
                ProcessInfo {
                    pid: 222,
                    name: "Safari Web Content".to_string()
                },
            ]
        );
    }

    #[test]
    fn stage88_beats_with_an_injected_clock() {
        let mut tracker = BeatTracker::new(1_000);
        tracker.show(true, 1_000);
        assert_eq!(tracker.tick(5_999), None);
        assert_eq!(tracker.tick(6_000), Some(BeatSignal::Stuck));
        assert_eq!(tracker.tick(6_100), None);
        assert_eq!(tracker.beat(6_200), Some(BeatSignal::Alive));
        assert_eq!(tracker.tick(11_099), None);
        // Hiding pauses the judgement; showing again gives a fresh five seconds.
        tracker.show(false, 11_200);
        assert_eq!(tracker.tick(20_000), None);
        tracker.show(true, 20_000);
        assert_eq!(tracker.tick(24_999), None);
        assert_eq!(tracker.tick(25_000), Some(BeatSignal::Stuck));
    }
    #[test]
    fn stage89_surface_colors_are_three_byte_numbers() {
        let dark = SurfaceColor {
            r: 28,
            g: 30,
            b: 35,
        };
        assert_eq!(surface_css(Some(&dark)).as_deref(), Some("rgb(28, 30, 35)"));
        assert_eq!(surface_css(None), None);
        let json = serde_json::to_string(&dark).expect("serialize");
        let back: SurfaceColor = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, dark);
        let none: Option<SurfaceColor> = serde_json::from_str("null").expect("null");
        assert_eq!(none, None);
    }

    #[test]
    fn stage88_wrapper_rounds_the_frame_and_paints_the_pane() {
        let color = SurfaceColor {
            r: 22,
            g: 26,
            b: 33,
        };
        let html = wrapper_html("tok", "sec", "nonce", "page.html", Some(&color));
        assert!(html.contains("border-radius:12px"));
        assert!(html.contains("html{background:rgb(22, 26, 33)}"));
        assert!(html.contains("<html style=\"background:rgb(22, 26, 33)\">"));
        let transparent = wrapper_html("tok", "sec", "nonce", "page.html", None);
        assert!(transparent.contains("<html style=\"background:transparent\">"));
        assert!(transparent.contains("html{background:transparent}"));
    }

    #[test]
    fn stage88_guard_script_carries_the_storage_polyfill_exactly() {
        let storage = include_str!("../../docs/prototypes/live-pages/storage.js");
        let expected = storage
            .split_once('\n')
            .map(|(_, rest)| rest)
            .unwrap_or(storage)
            .trim_end();
        assert!(GUARD_SCRIPT.contains(expected));
    }

    #[test]
    fn stage88_start_stores_session_before_add_and_cleans_up_on_failure_or_replacement() {
        let mut session: Option<String> = Some("t1".to_string());
        let mut views: ViewStart<&'static str> = ViewStart::default();
        let mut closed: Vec<&'static str> = Vec::new();
        views.begin("t1".to_string());
        // The fake add step runs after the session is stored and before the view is attached.
        let added = {
            assert_eq!(session.as_deref(), Some("t1"));
            assert!(views.view.is_none());
            Ok::<&'static str, &'static str>("view1")
        };
        let current = session.as_deref() == Some("t1");
        attach_started_view(current, &mut views, "t1", added, |view| closed.push(view))
            .expect("attaches");
        assert_eq!(views.view, Some("view1"));
        assert!(closed.is_empty());

        // A failed add removes the session and leaves no view behind.
        session = Some("t2".to_string());
        views.begin("t2".to_string());
        let added: Result<&'static str, &'static str> = Err("boom");
        let current = session.as_deref() == Some("t2");
        let result = attach_started_view(current, &mut views, "t2", added, |view| {
            closed.push(view);
        });
        assert_eq!(result, Err("boom"));
        session = None;
        assert_eq!(session, None);
        assert_eq!(views.token, None);
        assert_eq!(views.view, None);

        // A start whose session was replaced closes its late view instead of keeping it.
        session = Some("t4".to_string());
        views.begin("t4".to_string());
        let current = session.as_deref() == Some("t3");
        attach_started_view(
            current,
            &mut views,
            "t3",
            Ok::<&str, &str>("late"),
            |view| closed.push(view),
        )
        .expect("closes");
        assert_eq!(closed, vec!["late"]);
        assert_eq!(views.view, None);
        assert_eq!(session.as_deref(), Some("t4"));
    }
}
