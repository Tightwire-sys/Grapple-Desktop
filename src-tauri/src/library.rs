use crate::error::AppError;
use base64::Engine;
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

pub const LIBRARY_DIR_NAME: &str = "Grapple";
const ABOUT_FILE: &str = "about.md";
const CHAT_SUFFIX: &str = ".grapple.json";
const TRASH_DIR: &str = ".trash";
const TRASH_INDEX: &str = "index.json";
const LAYOUT_DIR: &str = ".grapple";
const LAYOUT_FILE: &str = "layout.json";
const LINKS_FILE: &str = "links.json";
pub const LINK_REFUSAL: &str = "Pick a folder of your own work, not a system or home folder.";
pub const LINK_READ_ONLY: &str = "This linked folder is read only. Ask the person to allow edits.";
pub const LINK_UNAVAILABLE: &str = "This linked folder is not available.";
const DESKTOP_FILE: &str = "desktop.json";
const UNDO_DIR: &str = "undo";
const KEY_STATUS_FILE: &str = "key-status.json";
const PROFILES_FILE: &str = "profiles.json";
const SETTINGS_FILE: &str = "settings.json";
const MEMORY_FILE: &str = "memory.md";
const SKILLS_SUBDIR: &str = "skills";
const SKILL_FILE: &str = "SKILL.md";
const SKILL_FIND_MAX_FOLDERS: usize = 500;
const SKILL_COPY_MAX_FILES: usize = 200;
const SKILL_COPY_MAX_BYTES: u64 = 10 * 1024 * 1024;
const MAX_LAYOUT_BYTES: usize = 1024 * 1024;
const MAX_KEY_STATUS_BYTES: usize = 64 * 1024;
const DRAFTS_DIR: &str = "drafts";
const MAX_DRAFTS_BYTES: usize = 4 * 1024 * 1024;
const DAY_MS: u64 = 24 * 60 * 60 * 1000;
const ATTACH_DIR: &str = "attachments";
const ATTACH_IMAGE_MAX_BYTES: usize = 20 * 1024 * 1024;
const ATTACH_FILE_MAX_BYTES: usize = 20 * 1024 * 1024;
const ATTACHMENT_IMAGE_EXTS: [&str; 4] = ["png", "jpg", "gif", "webp"];
const ATTACHMENT_FILE_EXTS: [&str; 3] = ["pdf", "docx", "txt"];

/// Mirrors ATTACH_TEXT_EXTENSIONS in src/core/config.ts. A test keeps them in sync.
pub const ATTACH_TEXT_EXTENSIONS: [&str; 26] = [
    ".txt", ".md", ".csv", ".tsv", ".json", ".yaml", ".yml", ".toml", ".xml", ".html", ".css",
    ".js", ".ts", ".tsx", ".jsx", ".py", ".rs", ".go", ".java", ".c", ".h", ".cpp", ".swift",
    ".sh", ".sql", ".tex",
];

/// Mirrors TOOL_TEXT_EXTENSIONS in src/core/config.ts. A test keeps them in sync.
pub const TOOL_TEXT_EXTENSIONS: [&str; 56] = [
    ".md",
    ".markdown",
    ".mdx",
    ".txt",
    ".text",
    ".json",
    ".jsonc",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".ts",
    ".tsx",
    ".css",
    ".scss",
    ".less",
    ".html",
    ".htm",
    ".xml",
    ".svg",
    ".yaml",
    ".yml",
    ".toml",
    ".ini",
    ".cfg",
    ".conf",
    ".csv",
    ".tsv",
    ".py",
    ".rb",
    ".go",
    ".rs",
    ".java",
    ".kt",
    ".kts",
    ".c",
    ".h",
    ".cc",
    ".cpp",
    ".hpp",
    ".cs",
    ".php",
    ".swift",
    ".sh",
    ".bash",
    ".zsh",
    ".fish",
    ".ps1",
    ".sql",
    ".graphql",
    ".gql",
    ".proto",
    ".tex",
    ".log",
    ".diff",
    ".patch",
];

/// Mirrors the search caps in src/core/config.ts. A test keeps them in sync.
pub const TOOL_SEARCH_MAX_FILE_BYTES: u64 = 1_000_000;
pub const TOOL_SEARCH_SCAN_MAX: usize = 500;
pub const LINK_SEARCH_MAX_FILES: usize = 5000;
pub const TOOL_SEARCH_LINE_MAX: usize = 160;
pub const TOOL_SEARCH_MAX_HITS: usize = 25;
pub const TOOL_SEARCH_FILE_HITS: usize = 5;
pub const TOOL_SEARCH_REGEX_MAX_CHARS: usize = 1000;
pub const TOOL_SEARCH_PREFIX_MIN: usize = 3;
pub const TOOL_SEARCH_DOC_TIME_MS: u64 = 10_000;
pub const TOOL_SEARCH_DOC_MEMORY_BYTES: usize = 64 * 1024 * 1024;
pub const FILE_DOC_MAX_BYTES: u64 = 50 * 1024 * 1024;

const IMPORT_ROOT_TTL_MS: u128 = 10 * 60 * 1000;

/// macOS's "not downloaded from iCloud" flag. Dropbox online-only files use it too.
#[cfg(target_os = "macos")]
const SF_DATALESS: u32 = 0x4000_0000;

/// One check for a file or folder that isn't on this Mac. Metadata only; never downloads.
fn is_cloud_placeholder(path: &Path) -> bool {
    if cloud_test_marks::is_dataless(path) {
        return true;
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        match std::fs::metadata(path) {
            Ok(metadata) => metadata.st_flags() & SF_DATALESS != 0,
            Err(_) => false,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        false
    }
}

/// Reads a file's bytes and modified time from the same open file, refusing cloud
/// placeholders when `allow_download` is false and turning a failed cloud read into
/// `download_failed`.
fn read_bytes_and_modified(
    path: &Path,
    allow_download: bool,
    max_bytes: Option<u64>,
) -> Result<(Vec<u8>, u64), AppError> {
    let cloud = is_cloud_placeholder(path);
    if cloud && !allow_download {
        return Err(AppError::NotDownloaded);
    }
    if cloud && cloud_test_marks::download_fails(path) {
        return Err(AppError::DownloadFailed);
    }
    let mut file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) => {
            return Err(if cloud {
                AppError::DownloadFailed
            } else {
                io_error(error)
            });
        }
    };
    let metadata = file.metadata().map_err(|error| {
        if cloud {
            AppError::DownloadFailed
        } else {
            io_error(error)
        }
    })?;
    if let Some(limit) = max_bytes
        && metadata.len() > limit
    {
        return Err(AppError::TooLarge);
    }
    let modified_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    let mut bytes = Vec::new();
    if let Err(error) = file.read_to_end(&mut bytes) {
        return Err(if cloud {
            AppError::DownloadFailed
        } else {
            io_error(error)
        });
    }
    Ok((bytes, modified_ms))
}

/// Reads bytes, refusing cloud placeholders when `allow_download` is false and
/// turning a failed cloud read into `download_failed`.
fn read_all_bytes(path: &Path, allow_download: bool) -> Result<Vec<u8>, AppError> {
    read_bytes_and_modified(path, allow_download, None).map(|(bytes, _)| bytes)
}

/// Per-file locks keep one check-and-write whole without holding up another file.
fn file_locks() -> &'static Mutex<HashMap<PathBuf, Arc<Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn file_lock_for(path: &Path) -> Arc<Mutex<()>> {
    let key = path.to_path_buf();
    let mut table = match file_locks().lock() {
        Ok(table) => table,
        Err(poisoned) => poisoned.into_inner(),
    };
    table
        .entry(key)
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

fn with_file_lock<T, F>(path: &Path, task: F) -> Result<T, AppError>
where
    F: FnOnce() -> Result<T, AppError>,
{
    let lock = file_lock_for(path);
    let _guard = lock
        .lock()
        .map_err(|_| AppError::Internal("That file is busy.".to_string()))?;
    task()
}

struct RecordedRoots {
    paths: Vec<PathBuf>,
    recorded_at: SystemTime,
}

/// The paths from the latest native drop. Cleared on the next drag and after ten minutes.
pub struct ImportRoots {
    inner: Mutex<Option<RecordedRoots>>,
}

impl Default for ImportRoots {
    fn default() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }
}

impl ImportRoots {
    pub fn clear(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            *guard = None;
        }
    }

    pub fn record(&self, paths: Vec<PathBuf>) {
        if let Ok(mut guard) = self.inner.lock() {
            *guard = Some(RecordedRoots {
                paths,
                recorded_at: SystemTime::now(),
            });
        }
    }

    pub fn current(&self) -> Vec<PathBuf> {
        let Ok(mut guard) = self.inner.lock() else {
            return Vec::new();
        };
        let Some(recorded) = guard.as_ref() else {
            return Vec::new();
        };
        if roots_expired(recorded.recorded_at, SystemTime::now()) {
            *guard = None;
            return Vec::new();
        }
        recorded.paths.clone()
    }
}

fn roots_expired(recorded_at: SystemTime, now: SystemTime) -> bool {
    now.duration_since(recorded_at)
        .map(|elapsed| elapsed.as_millis() > IMPORT_ROOT_TTL_MS)
        .unwrap_or(false)
}

fn app_config_dir(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    app.path().app_config_dir().map_err(|error| {
        AppError::Internal(format!("The app config folder could not be found: {error}"))
    })
}

/// The one place that builds the library path, so a location chooser changes only this.
/// It reads the active profile's root from profiles.json, falling back to Documents/Grapple.
pub fn resolve_root(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    let default_root = app
        .path()
        .document_dir()
        .map_err(|error| {
            AppError::Internal(format!("The Documents folder could not be found: {error}"))
        })?
        .join(LIBRARY_DIR_NAME);
    let config_dir = app_config_dir(app)?;
    let text = read_profiles_at(&config_dir).unwrap_or_default();
    let root = active_root_from_text(
        if text.is_empty() { None } else { Some(&text) },
        &default_root,
    );
    std::fs::create_dir_all(&root).map_err(io_error)?;
    Ok(root)
}

/// The active profile's root from the file text, or the default when missing or broken.
pub fn active_root_from_text(text: Option<&str>, default_root: &Path) -> PathBuf {
    let Some(text) = text else {
        return default_root.to_path_buf();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return default_root.to_path_buf();
    };
    if value.get("version").and_then(|v| v.as_u64()) != Some(1) {
        return default_root.to_path_buf();
    }
    let Some(active) = value.get("active").and_then(|v| v.as_str()) else {
        return default_root.to_path_buf();
    };
    let Some(profiles) = value.get("profiles").and_then(|v| v.as_array()) else {
        return default_root.to_path_buf();
    };
    for profile in profiles {
        if profile.get("id").and_then(|v| v.as_str()) != Some(active) {
            continue;
        }
        if let Some(root) = profile.get("root").and_then(|v| v.as_str()) {
            let path = Path::new(root);
            if path.is_absolute() {
                return path.to_path_buf();
            }
        }
    }
    default_root.to_path_buf()
}

fn io_error(error: std::io::Error) -> AppError {
    AppError::Internal(format!("The Grapple library could not be used: {error}"))
}

/// The root itself is not an item, so commands that act on one item refuse `""`.
fn require_item(relative: &str) -> Result<(), AppError> {
    if relative.is_empty() {
        return Err(AppError::BadPath);
    }
    Ok(())
}

/// Root-relative path to a real path inside the root. Every command goes through here.
///
/// Rejects absolute paths, `..`, empty parts, leading-dot parts and NUL. `""` is the root
/// itself. A missing target is allowed only when `allow_missing`, and then its parent must
/// already be inside the root. Symlinks are followed before the final containment check.
pub(crate) fn safe_path(
    root: &Path,
    relative: &str,
    allow_missing: bool,
) -> Result<PathBuf, AppError> {
    if relative.contains('\0') {
        return Err(AppError::BadPath);
    }
    let root_canonical = root.canonicalize().map_err(|_| AppError::BadPath)?;
    if relative.is_empty() {
        return Ok(root_canonical);
    }
    if Path::new(relative).is_absolute() {
        return Err(AppError::BadPath);
    }
    for part in relative.split(['/', '\\']) {
        if part.is_empty() || part == ".." || part.starts_with('.') || part.starts_with('@') {
            return Err(AppError::BadPath);
        }
    }

    let target = root.join(relative);
    let resolved = match target.canonicalize() {
        Ok(existing) => existing,
        Err(_) if allow_missing => {
            let parent = target.parent().ok_or(AppError::BadPath)?;
            let name = target.file_name().ok_or(AppError::BadPath)?;
            parent
                .canonicalize()
                .map_err(|_| AppError::BadPath)?
                .join(name)
        }
        Err(error) => return Err(io_error(error)),
    };

    if !resolved.starts_with(&root_canonical) {
        return Err(AppError::BadPath);
    }
    Ok(resolved)
}

pub const LIVE_PAGE_FILE_MAX_BYTES: u64 = 20 * 1024 * 1024;

/// The macOS version from SystemVersion.plist, or None when it can't be read.
pub fn macos_version() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let text =
            std::fs::read_to_string("/System/Library/CoreServices/SystemVersion.plist").ok()?;
        let (_, rest) = text.split_once("<key>ProductVersion</key>")?;
        let start = rest.find("<string>")?;
        let after = &rest[start + "<string>".len()..];
        let end = after.find("</string>")?;
        Some(after[..end].trim().to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// The nearest enclosing `.app` bundle of an executable, if there is one.
pub fn app_bundle_of(exe: &Path) -> Option<PathBuf> {
    exe.ancestors()
        .find(|path| path.extension().and_then(|ext| ext.to_str()) == Some("app"))
        .map(Path::to_path_buf)
}

fn writable_folder(path: &Path) -> bool {
    let is_dir = std::fs::metadata(path)
        .map(|meta| meta.is_dir())
        .unwrap_or(false);
    if !is_dir {
        return false;
    }
    std::process::Command::new("/bin/test")
        .arg("-w")
        .arg(path)
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

/// Whether Grapple can replace itself with an update at the given executable path.
pub fn can_replace_app_at(exe: &Path) -> bool {
    let Some(bundle) = app_bundle_of(exe) else {
        return false;
    };
    let text = bundle.to_string_lossy();
    if text == "/Volumes" || text.starts_with("/Volumes/") || text.contains("/AppTranslocation/") {
        return false;
    }
    let Some(parent) = bundle.parent() else {
        return false;
    };
    writable_folder(&bundle) && writable_folder(parent)
}

/// Whether the running app can replace itself with an update without a password prompt.
pub fn can_replace_app() -> bool {
    std::env::current_exe()
        .map(|exe| can_replace_app_at(&exe))
        .unwrap_or(false)
}

/// Live pages need a separate isolated web view with a proxy, which is macOS 14 or later.
pub fn macos_supports_live_page() -> bool {
    macos_version()
        .and_then(|version| {
            version
                .split('.')
                .next()
                .and_then(|part| part.trim().parse::<u32>().ok())
        })
        .is_some_and(|major| major >= 14)
}

/// File kinds a live page may read from beside itself (mirrors the stage 88 brief).
pub fn live_page_asset_mime(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(CHAT_SUFFIX) {
        return None;
    }
    let ext = lower.rsplit_once('.').map(|(_, ext)| ext)?;
    match ext {
        "js" | "mjs" => Some("text/javascript"),
        "css" => Some("text/css"),
        "json" => Some("application/json"),
        "csv" => Some("text/csv"),
        "txt" => Some("text/plain"),
        "svg" => Some("image/svg+xml"),
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "avif" => Some("image/avif"),
        "ico" => Some("image/x-icon"),
        "woff" => Some("font/woff"),
        "woff2" => Some("font/woff2"),
        "ttf" => Some("font/ttf"),
        "otf" => Some("font/otf"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "ogg" => Some("audio/ogg"),
        "m4a" => Some("audio/mp4"),
        "mp4" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "wasm" => Some("application/wasm"),
        _ => None,
    }
}

fn check_live_asset_parts(rel: &str) -> Result<(), AppError> {
    if rel.is_empty() || rel.contains('\0') || rel.contains('\\') || rel.starts_with('/') {
        return Err(AppError::BadPath);
    }
    for part in rel.split('/') {
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.starts_with('.')
            || part.eq_ignore_ascii_case(".grapple")
        {
            return Err(AppError::BadPath);
        }
    }
    Ok(())
}

fn check_live_asset_target(target: &Path) -> Result<&'static str, AppError> {
    if !target.is_file() {
        return Err(AppError::BadPath);
    }
    let name = target
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .ok_or(AppError::BadPath)?;
    live_page_asset_mime(&name).ok_or(AppError::BadPath)
}

/// Resolves one file a live page asked for, relative to the page's own folder and kept
/// inside its top folder (or its linked folder). Chats, hidden names and other kinds refuse.
pub fn live_page_asset_path(
    root: &Path,
    project: &Path,
    page_path: &str,
    rel: &str,
) -> Result<(PathBuf, &'static str), AppError> {
    check_live_asset_parts(rel)?;
    if page_path.starts_with('@') {
        if project.as_os_str().is_empty() {
            return Err(AppError::BadPath);
        }
        let (name, rest) = parse_linked_model_path(page_path)?;
        let base = rest.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("");
        let joined = if base.is_empty() {
            rel.to_string()
        } else {
            format!("{base}/{rel}")
        };
        let (target, _record, _rest) =
            resolve_link_target(project, &format!("@{name}/{joined}"), false)?;
        let mime = check_live_asset_target(&target)?;
        return Ok((target, mime));
    }
    if page_path.is_empty() || page_path.starts_with('/') {
        return Err(AppError::BadPath);
    }
    let page_parts: Vec<&str> = page_path.split('/').collect();
    if page_parts
        .iter()
        .any(|part| part.is_empty() || *part == "." || *part == ".." || part.starts_with('.'))
    {
        return Err(AppError::BadPath);
    }
    let top = if page_parts.len() >= 2 {
        safe_path(root, page_parts[0], false)?
    } else {
        root.canonicalize().map_err(|_| AppError::BadPath)?
    };
    let base = page_parts[..page_parts.len().saturating_sub(1)].join("/");
    let full = if base.is_empty() {
        rel.to_string()
    } else {
        format!("{base}/{rel}")
    };
    let target = safe_path(root, &full, false)?;
    if !target.starts_with(&top) {
        return Err(AppError::BadPath);
    }
    let mime = check_live_asset_target(&target)?;
    Ok((target, mime))
}

/// Reads one live-page asset, downloading an iCloud placeholder like opening the file does.
pub fn read_live_page_asset(
    root: &Path,
    project: &Path,
    page_path: &str,
    rel: &str,
) -> Result<(Vec<u8>, &'static str), AppError> {
    let (target, mime) = live_page_asset_path(root, project, page_path, rel)?;
    let (bytes, _) = read_bytes_and_modified(&target, true, Some(LIVE_PAGE_FILE_MAX_BYTES))?;
    Ok((bytes, mime))
}

fn modified_millis(path: &Path) -> u64 {
    std::fs::metadata(path)
        .ok()
        .and_then(|metadata| metadata.modified().ok())
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn kind_of(path: &Path, name: &str) -> &'static str {
    if path.is_dir() {
        "folder"
    } else if name == ABOUT_FILE {
        "about"
    } else if name.ends_with(CHAT_SUFFIX) {
        "chat"
    } else {
        "other"
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub kind: String,
    pub modified: u64,
    #[serde(skip_serializing_if = "is_false")]
    pub cloud: bool,
}

fn cleanup_stale_temps_in_dir(dir: &Path, now: u64) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    let mut removed = false;
    for item in entries.filter_map(Result::ok) {
        let name = item.file_name().to_string_lossy().into_owned();
        if !name.starts_with(".tmp-") {
            continue;
        }
        let full = item.path();
        if !full.is_file() {
            continue;
        }
        let modified = modified_millis(&full);
        if modified == 0 || now.saturating_sub(modified) <= DAY_MS {
            continue;
        }
        let trash = trash_dir(dir);
        if std::fs::create_dir_all(&trash).is_err() {
            continue;
        }
        let trash_name = format!("stale-{}", temp_suffix());
        if std::fs::rename(&full, trash.join(&trash_name)).is_ok()
            && inside_trash(dir, &trash_name).is_ok()
            && trash_remove(dir, &trash_name).is_ok()
        {
            removed = true;
        }
    }
    removed
}

/// Removes crash leftovers named `.tmp-…` older than a day, everywhere under the root.
pub fn cleanup_stale_temps(root: &Path) -> Result<u32, AppError> {
    let now = now_millis();
    let mut count = 0_u32;
    fn walk(dir: &Path, now: u64, count: &mut u32) {
        if cleanup_stale_temps_in_dir(dir, now) {
            *count += 1;
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for item in entries.filter_map(Result::ok) {
            let name = item.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let full = item.path();
            if full.is_dir() {
                walk(&full, now, count);
            }
        }
    }
    walk(root, now, &mut count);
    Ok(count)
}

pub fn list_dir(path: &Path) -> Result<Vec<Entry>, AppError> {
    let _ = cleanup_stale_temps_in_dir(path, now_millis());
    let mut entries = Vec::new();
    for item in std::fs::read_dir(path).map_err(io_error)? {
        let item = item.map_err(io_error)?;
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let full = item.path();
        entries.push(Entry {
            kind: kind_of(&full, &name).to_string(),
            modified: modified_millis(&full),
            cloud: is_cloud_placeholder(&full),
            name,
        });
    }
    entries.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(entries)
}

pub fn read_file(target: &Path) -> Result<String, AppError> {
    let bytes = read_all_bytes(target, true)?;
    String::from_utf8(bytes).map_err(|_| {
        io_error(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "stream did not contain valid UTF-8",
        ))
    })
}

/// Reads at most `max_bytes` of UTF-8 text from any path, with a clear refusal for oversized files.
pub fn read_text_limited(target: &Path, max_bytes: usize) -> Result<String, AppError> {
    let file = std::fs::File::open(target)
        .map_err(|_| AppError::Internal("That theme file could not be read.".to_string()))?;
    let mut limited = file.take((max_bytes as u64).saturating_add(1));
    let mut bytes = Vec::new();
    limited
        .read_to_end(&mut bytes)
        .map_err(|_| AppError::Internal("That theme file could not be read.".to_string()))?;
    if bytes.len() > max_bytes {
        return Err(AppError::Internal(
            "That theme file is too large.".to_string(),
        ));
    }
    String::from_utf8(bytes)
        .map_err(|_| AppError::Internal("That theme file isn't UTF-8.".to_string()))
}

/// Writes one exported file through a temp name in its folder.
pub fn write_export_file(target: &Path, contents: &str) -> Result<(), AppError> {
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    if name.is_empty() {
        return Err(AppError::BadPath);
    }
    let dir = target.parent().ok_or(AppError::BadPath)?;
    let tmp = dir.join(format!(".tmp-{}-{name}", temp_suffix()));
    write_tmp_then_rename(&tmp, target, contents.as_bytes())
        .map_err(|_| AppError::Internal("That file could not be saved.".to_string()))
}

fn write_tmp_then_rename(
    tmp: &Path,
    target: &Path,
    contents: impl AsRef<[u8]>,
) -> std::io::Result<()> {
    let mut file = std::fs::File::create(tmp)?;
    file.write_all(contents.as_ref())?;
    file.sync_all()?;
    std::fs::rename(tmp, target)
}

pub const TOOL_FILE_CHANGED: &str =
    "That file changed since the diff was shown. Ask again to see the new diff.";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileFingerprint {
    pub size: u64,
    pub modified_ms: u64,
    pub sha256: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRead {
    pub contents: String,
    pub fingerprint: FileFingerprint,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncWrite {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<FileFingerprint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflict: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stale: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contents: Option<String>,
}

pub fn empty_fingerprint() -> FileFingerprint {
    FileFingerprint {
        size: 0,
        modified_ms: 0,
        sha256: String::new(),
    }
}

fn fingerprint_from_bytes(bytes: &[u8], modified_ms: u64) -> FileFingerprint {
    let digest = Sha256::digest(bytes);
    FileFingerprint {
        size: bytes.len() as u64,
        modified_ms,
        sha256: hex_bytes(&digest),
    }
}

pub fn fingerprint_of(path: &Path) -> Result<FileFingerprint, AppError> {
    let (bytes, modified_ms) = read_bytes_and_modified(path, true, None)?;
    Ok(fingerprint_from_bytes(&bytes, modified_ms))
}

fn read_synced_file_with(target: &Path, allow_download: bool) -> Result<SyncRead, AppError> {
    let (bytes, modified_ms) = read_bytes_and_modified(target, allow_download, None)?;
    let contents = String::from_utf8(bytes.clone())
        .map_err(|_| AppError::Internal("That file is not text.".to_string()))?;
    Ok(SyncRead {
        contents,
        fingerprint: fingerprint_from_bytes(&bytes, modified_ms),
    })
}

fn read_synced_file(target: &Path) -> Result<SyncRead, AppError> {
    read_synced_file_with(target, true)
}

fn read_synced_optional(path: &Path) -> Result<SyncRead, AppError> {
    match std::fs::metadata(path) {
        Ok(_) => read_synced_file(path),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(SyncRead {
            contents: String::new(),
            fingerprint: empty_fingerprint(),
        }),
        Err(error) => Err(io_error(error)),
    }
}

fn local_conflict_stamp() -> String {
    if let Ok(output) = std::process::Command::new("date")
        .arg("+%Y-%m-%d %H.%M")
        .output()
        && output.status.success()
    {
        let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !text.is_empty() {
            return text;
        }
    }
    let secs = now_millis() / 1000;
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (year, month, day) = civil_from_days(days as i64);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}.{:02}",
        rem / 3600,
        (rem % 3600) / 60
    )
}

fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        year += 1;
    }
    (year, month as u32, day as u32)
}

pub fn next_conflict_copy_name(dir: &Path, name: &str, stamp: &str) -> String {
    let (stem, extension) = split_name(name);
    let first = format!("{stem} (conflict {stamp}){extension}");
    if !dir.join(&first).exists() {
        return first;
    }
    let mut counter = 2_u64;
    loop {
        let candidate = format!("{stem} (conflict {stamp}) {counter}{extension}");
        if !dir.join(&candidate).exists() {
            return candidate;
        }
        counter += 1;
    }
}

fn write_new_file_locked(target: &Path, contents: &[u8]) -> Result<SyncWrite, AppError> {
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .ok_or(AppError::BadPath)?;
    let dir = target.parent().ok_or(AppError::BadPath)?;
    let tmp = dir.join(format!(".tmp-{}-{name}", temp_suffix()));
    write_tmp_then_rename(&tmp, target, contents).map_err(io_error)?;
    let modified_ms = modified_millis(target);
    Ok(SyncWrite {
        fingerprint: Some(fingerprint_from_bytes(contents, modified_ms)),
        ..SyncWrite::default()
    })
}

fn write_with_fingerprint_unlocked(
    target: &Path,
    contents: &[u8],
    expected: Option<&FileFingerprint>,
    conflict_copy: bool,
) -> Result<SyncWrite, AppError> {
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .ok_or(AppError::BadPath)?;
    let dir = target.parent().ok_or(AppError::BadPath)?;
    if let Some(expected) = expected {
        match std::fs::metadata(target) {
            Ok(metadata) => {
                let cloud = is_cloud_placeholder(target);
                let modified_ms = metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .map(|duration| duration.as_millis() as u64)
                    .unwrap_or(0);
                let unchanged_without_download =
                    cloud && metadata.len() == expected.size && modified_ms == expected.modified_ms;
                if !unchanged_without_download {
                    let current = fingerprint_of(target)?;
                    if current != *expected {
                        if !conflict_copy {
                            return Err(AppError::Internal(TOOL_FILE_CHANGED.to_string()));
                        }
                        let copy_name =
                            next_conflict_copy_name(dir, &name, &local_conflict_stamp());
                        let copy_path = dir.join(&copy_name);
                        let tmp = dir.join(format!(".tmp-{}-{copy_name}", temp_suffix()));
                        write_tmp_then_rename(&tmp, &copy_path, contents).map_err(io_error)?;
                        return Ok(SyncWrite {
                            conflict: Some(copy_name),
                            ..SyncWrite::default()
                        });
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(io_error(error)),
        }
    } else if target.exists() && is_cloud_placeholder(target) {
        return Err(AppError::NotDownloaded);
    }
    write_new_file_locked(target, contents)
}

fn write_with_fingerprint(
    target: &Path,
    contents: &[u8],
    expected: Option<&FileFingerprint>,
    conflict_copy: bool,
) -> Result<SyncWrite, AppError> {
    with_file_lock(target, || {
        write_with_fingerprint_unlocked(target, contents, expected, conflict_copy)
    })
}

fn write_mergeable_unlocked(
    target: &Path,
    contents: &[u8],
    expected: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    {
        if let Some(expected) = expected
            && target.exists()
        {
            let cloud = is_cloud_placeholder(target);
            let metadata = std::fs::metadata(target).map_err(io_error)?;
            let modified_ms = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            let unchanged_without_download =
                cloud && metadata.len() == expected.size && modified_ms == expected.modified_ms;
            if !unchanged_without_download {
                let current = fingerprint_of(target)?;
                if current != *expected {
                    let bytes = read_all_bytes(target, true)?;
                    let disk = String::from_utf8(bytes)
                        .map_err(|_| AppError::Internal("That file is not text.".to_string()))?;
                    return Ok(SyncWrite {
                        stale: Some(true),
                        contents: Some(disk),
                        fingerprint: Some(current),
                        conflict: None,
                    });
                }
            }
            return write_new_file_locked(target, contents);
        }
        if expected.is_none() && target.exists() && is_cloud_placeholder(target) {
            return Err(AppError::NotDownloaded);
        }
        write_new_file_locked(target, contents)
    }
}

fn write_mergeable_checked(
    target: &Path,
    contents: &[u8],
    expected: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    with_file_lock(target, || {
        write_mergeable_unlocked(target, contents, expected)
    })
}

pub fn write_file_checked(
    target: &Path,
    contents: &str,
    fingerprint: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    if name != ABOUT_FILE && !name.ends_with(CHAT_SUFFIX) {
        return Err(AppError::BadPath);
    }
    write_with_fingerprint(target, contents.as_bytes(), fingerprint, true)
}

/// Saves one library file for Grapple's own screens. Chats and about files have their own
/// check; any other name is a text file the person edited in the file pane.
pub fn library_write_checked(
    target: &Path,
    contents: &str,
    fingerprint: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .ok_or(AppError::BadPath)?;
    if name == ABOUT_FILE || name.to_ascii_lowercase().ends_with(CHAT_SUFFIX) {
        return write_file_checked(target, contents, fingerprint);
    }
    write_with_fingerprint(target, contents.as_bytes(), fingerprint, true)
}

pub fn tool_write_file_checked(
    target: &Path,
    contents: &str,
    fingerprint: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(CHAT_SUFFIX)
        || !TOOL_TEXT_EXTENSIONS
            .iter()
            .any(|extension| lower.ends_with(extension))
    {
        return Err(AppError::BadPath);
    }
    write_with_fingerprint(target, contents.as_bytes(), fingerprint, false)
}

/// Copies one file's bytes unchanged, through a temp name in the target's folder.
pub fn copy_file_to(source: &Path, target: &Path) -> Result<(), AppError> {
    let bytes = read_all_bytes(source, true).map_err(|error| match error {
        AppError::DownloadFailed => AppError::DownloadFailed,
        _ => AppError::Internal("That file could not be read.".to_string()),
    })?;
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    if name.is_empty() {
        return Err(AppError::BadPath);
    }
    let dir = target.parent().ok_or(AppError::BadPath)?;
    let tmp = dir.join(format!(".tmp-{}-{name}", temp_suffix()));
    write_tmp_then_rename(&tmp, target, bytes)
        .map_err(|_| AppError::Internal("That file could not be saved.".to_string()))
}

fn temp_suffix() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let count = COUNTER.fetch_add(1, Ordering::SeqCst);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!("{nanos}-{count}")
}

pub fn write_file(target: &Path, contents: &str) -> Result<(), AppError> {
    write_file_checked(target, contents, None).map(|_| ())
}

/// A tool may write only an allowed text file, never a chat file. The root guard
/// is `safe_path` at the command; this is the extension guard in front of model output.
pub fn tool_write_file(target: &Path, contents: &str) -> Result<(), AppError> {
    tool_write_file_checked(target, contents, None).map(|_| ())
}

pub fn create_folder(target: &Path) -> Result<(), AppError> {
    std::fs::create_dir(target).map_err(io_error)
}

fn with_moved_file_lock<T, F>(path: &Path, is_dir: bool, task: F) -> Result<T, AppError>
where
    F: FnOnce() -> Result<T, AppError>,
{
    if is_dir {
        task()
    } else {
        with_file_lock(path, task)
    }
}

pub fn rename_entry(source: &Path, target: &Path) -> Result<(), AppError> {
    let move_file = || {
        if target.exists() {
            return Err(AppError::Internal(
                "That name is already taken.".to_string(),
            ));
        }
        std::fs::rename(source, target).map_err(io_error)
    };
    with_moved_file_lock(source, source.is_dir(), move_file)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashEntry {
    original_path: String,
    trashed_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    pub trash_name: String,
    pub name: String,
    pub kind: String,
    pub original_path: Option<String>,
    pub trashed_at: u64,
}

fn trash_dir(root: &Path) -> PathBuf {
    root.join(TRASH_DIR)
}

fn trash_index_path(root: &Path) -> PathBuf {
    trash_dir(root).join(TRASH_INDEX)
}

fn read_trash_index(root: &Path) -> HashMap<String, TrashEntry> {
    std::fs::read_to_string(trash_index_path(root))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_trash_index(root: &Path, index: &HashMap<String, TrashEntry>) -> Result<(), AppError> {
    let dir = trash_dir(root);
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    let text = serde_json::to_string(index).map_err(|error| {
        AppError::Internal(format!("The Trash index could not be written: {error}"))
    })?;
    let path = dir.join(TRASH_INDEX);
    let tmp = dir.join(format!(".tmp-{}-{TRASH_INDEX}", temp_suffix()));
    write_tmp_then_rename(&tmp, &path, &text).map_err(io_error)
}

/// The display name is the file name with the trash time suffix removed.
fn trash_display_name(trash_name: &str) -> String {
    match trash_name.rsplit_once('.') {
        Some((stem, _)) if !stem.is_empty() => stem.to_string(),
        _ => trash_name.to_string(),
    }
}

/// A flat trash name to a canonical path under `<root>/.trash/`. Slashes, `..`
/// and a symlink that resolves outside the trash folder are refused.
fn inside_trash(root: &Path, trash_name: &str) -> Result<PathBuf, AppError> {
    if trash_name.is_empty() || trash_name.contains(['/', '\\', '\0']) || trash_name == ".." {
        return Err(AppError::BadPath);
    }
    let trash = trash_dir(root);
    let trash_canonical = trash.canonicalize().map_err(|_| AppError::BadPath)?;
    let source = trash.join(trash_name);
    let source_canonical = source.canonicalize().map_err(|_| AppError::BadPath)?;
    if !source_canonical.starts_with(&trash_canonical) {
        return Err(AppError::BadPath);
    }
    Ok(source_canonical)
}

/// Deletes one path that has already been checked to sit inside `.trash/`.
fn trash_remove(root: &Path, trash_name: &str) -> Result<(), AppError> {
    let target = inside_trash(root, trash_name)?;
    if target.is_dir() {
        std::fs::remove_dir_all(&target).map_err(io_error)
    } else {
        std::fs::remove_file(&target).map_err(io_error)
    }
}

fn remove_trash_index_entry(root: &Path, trash_name: &str) {
    let mut index = read_trash_index(root);
    if index.remove(trash_name).is_some() {
        let _ = write_trash_index(root, &index);
    }
}

fn relative_parent(path: &str) -> String {
    match path.rsplit_once('/') {
        Some((parent, _)) => parent.to_string(),
        None => String::new(),
    }
}

fn relative_name(path: &str) -> String {
    match path.rsplit_once('/') {
        Some((_, name)) => name.to_string(),
        None => path.to_string(),
    }
}

/// A file's stem and extension, keeping `.grapple.json` and `.md` whole.
fn split_name(name: &str) -> (String, String) {
    if let Some(stem) = name.strip_suffix(CHAT_SUFFIX) {
        return (stem.to_string(), CHAT_SUFFIX.to_string());
    }
    if name == ABOUT_FILE {
        return (name.trim_end_matches(".md").to_string(), ".md".to_string());
    }
    match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem.to_string(), format!(".{extension}")),
        _ => (name.to_string(), String::new()),
    }
}

fn next_restore_name(name: &str, index: u32, is_dir: bool) -> String {
    if is_dir {
        return format!("{name} {index}");
    }
    let (stem, extension) = split_name(name);
    format!("{stem} {index}{extension}")
}

/// Moves the item into `<root>/.trash/` and records where it came from.
/// Returns the name it gave the item there, which is what Undo restores.
pub fn trash_entry(root: &Path, source: &Path) -> Result<String, AppError> {
    let is_dir = source.is_dir();
    with_moved_file_lock(source, is_dir, || trash_entry_unlocked(root, source))
}

fn trash_entry_unlocked(root: &Path, source: &Path) -> Result<String, AppError> {
    let name = source
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .ok_or(AppError::BadPath)?;
    let root_canonical = root.canonicalize().map_err(|_| AppError::BadPath)?;
    let original = source
        .strip_prefix(&root_canonical)
        .map_err(|_| AppError::BadPath)?
        .to_string_lossy()
        .replace('\\', "/");
    let trash = trash_dir(root);
    std::fs::create_dir_all(&trash).map_err(io_error)?;
    let trashed = format!("{name}.{}", temp_suffix());
    std::fs::rename(source, trash.join(&trashed)).map_err(io_error)?;
    let mut index = read_trash_index(root);
    index.insert(
        trashed.clone(),
        TrashEntry {
            original_path: original,
            trashed_at: now_millis(),
        },
    );
    // The item is already in the Trash; a failed index write only loses its origin.
    let _ = write_trash_index(root, &index);
    Ok(trashed)
}

fn trash_list(root: &Path) -> Result<Vec<TrashItem>, AppError> {
    let dir = trash_dir(root);
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(io_error(error)),
    };
    let index = read_trash_index(root);
    let mut items = Vec::new();
    for item in entries {
        let item = item.map_err(io_error)?;
        let trash_name = item.file_name().to_string_lossy().into_owned();
        if trash_name == TRASH_INDEX || trash_name.starts_with('.') {
            continue;
        }
        let full = item.path();
        let entry = index.get(&trash_name);
        let name = entry
            .map(|entry| relative_name(&entry.original_path))
            .unwrap_or_else(|| trash_display_name(&trash_name));
        items.push(TrashItem {
            kind: kind_of(&full, &name).to_string(),
            trash_name,
            name,
            original_path: entry.map(|entry| entry.original_path.clone()),
            trashed_at: entry
                .map(|entry| entry.trashed_at)
                .unwrap_or_else(|| modified_millis(&full)),
        });
    }
    items.sort_by(|left, right| {
        right
            .trashed_at
            .cmp(&left.trashed_at)
            .then(left.name.cmp(&right.name))
    });
    Ok(items)
}

/// Restores one item, falling back to the root or a ` 2` name when needed.
fn restore_trash(root: &Path, trash_name: &str) -> Result<String, AppError> {
    if trash_name.starts_with('.') || trash_name == ".." {
        return Err(AppError::BadPath);
    }
    let source = inside_trash(root, trash_name)?;
    let index = read_trash_index(root);
    let entry = index.get(trash_name);
    let is_dir = source.is_dir();
    let name = entry
        .map(|entry| relative_name(&entry.original_path))
        .unwrap_or_else(|| trash_display_name(trash_name));
    let mut folder = entry
        .map(|entry| relative_parent(&entry.original_path))
        .unwrap_or_default();
    let skills_parent = format!("{LAYOUT_DIR}/{SKILLS_SUBDIR}");
    let in_skills = folder == skills_parent;
    if in_skills {
        let skills_dir = root.join(LAYOUT_DIR).join(SKILLS_SUBDIR);
        if std::fs::create_dir_all(&skills_dir).is_err() || !skills_dir.is_dir() {
            folder.clear();
        }
    } else if !folder.is_empty() {
        match safe_path(root, &folder, false) {
            Ok(path) if path.is_dir() => {}
            _ => folder.clear(),
        }
    }

    let mut attempt = 1;
    loop {
        let candidate_name = if attempt == 1 {
            name.clone()
        } else {
            next_restore_name(&name, attempt, is_dir)
        };
        let relative = if folder.is_empty() {
            candidate_name.clone()
        } else {
            format!("{folder}/{candidate_name}")
        };
        if in_skills && !folder.is_empty() {
            if !valid_skill_folder(&candidate_name) {
                return Err(AppError::BadPath);
            }
            let skills_dir = root.join(LAYOUT_DIR).join(SKILLS_SUBDIR);
            let skills_canonical = skills_dir.canonicalize().map_err(|_| AppError::BadPath)?;
            let target = skills_canonical.join(&candidate_name);
            if !target.exists() {
                let move_back = || {
                    std::fs::rename(&source, &target).map_err(io_error)?;
                    remove_trash_index_entry(root, trash_name);
                    Ok(relative.clone())
                };
                return with_moved_file_lock(&target, is_dir, move_back);
            }
            attempt += 1;
            continue;
        }
        match safe_path(root, &relative, true) {
            Ok(target) if !target.exists() => {
                let move_back = || {
                    std::fs::rename(&source, &target).map_err(io_error)?;
                    remove_trash_index_entry(root, trash_name);
                    Ok(relative.clone())
                };
                return with_moved_file_lock(&target, is_dir, move_back);
            }
            _ => attempt += 1,
        }
    }
}

fn trash_delete(root: &Path, trash_name: &str) -> Result<(), AppError> {
    if trash_name.starts_with('.') || trash_name == ".." {
        return Err(AppError::BadPath);
    }
    trash_remove(root, trash_name)?;
    remove_trash_index_entry(root, trash_name);
    Ok(())
}

fn trash_empty(root: &Path) -> Result<(), AppError> {
    let dir = trash_dir(root);
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return write_trash_index(root, &HashMap::new());
        }
        Err(error) => return Err(io_error(error)),
    };
    for item in entries {
        let item = item.map_err(io_error)?;
        let name = item.file_name().to_string_lossy().into_owned();
        if name == TRASH_INDEX {
            continue;
        }
        trash_remove(root, &name)?;
    }
    write_trash_index(root, &HashMap::new())
}

fn purge_trash(root: &Path, max_age_days: u32) -> Result<u32, AppError> {
    let cutoff = now_millis().saturating_sub(u64::from(max_age_days).saturating_mul(DAY_MS));
    let mut deleted = 0_u32;
    for item in trash_list(root)? {
        if item.trashed_at >= cutoff {
            continue;
        }
        if trash_remove(root, &item.trash_name).is_ok() {
            deleted += 1;
            remove_trash_index_entry(root, &item.trash_name);
        }
    }
    let _ = trash_purge_undo(root, max_age_days)?;
    Ok(deleted)
}

fn valid_undo_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// The one place an undo file path is built, like layout_path; never through safe_path.
fn undo_path(root: &Path, id: &str) -> Result<PathBuf, AppError> {
    if !valid_undo_id(id) {
        return Err(AppError::BadPath);
    }
    let dir = root.join(LAYOUT_DIR).join(UNDO_DIR);
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    Ok(dir.join(format!("{id}.txt")))
}

pub fn put_undo(root: &Path, id: &str, text: &str) -> Result<(), AppError> {
    let path = undo_path(root, id)?;
    let tmp = path.with_file_name(format!(".tmp-{}-{id}.txt", temp_suffix()));
    write_tmp_then_rename(&tmp, &path, text).map_err(io_error)
}

pub fn get_undo(root: &Path, id: &str) -> Result<String, AppError> {
    let path = undo_path(root, id)?;
    std::fs::read_to_string(&path).map_err(io_error)
}

/// The undo folder's counterpart to `inside_trash`: a flat valid id whose
/// canonical file sits inside `<root>/.grapple/undo/`.
fn inside_undo(root: &Path, id: &str) -> Result<PathBuf, AppError> {
    if !valid_undo_id(id) {
        return Err(AppError::BadPath);
    }
    let undo_canonical = root
        .join(LAYOUT_DIR)
        .join(UNDO_DIR)
        .canonicalize()
        .map_err(|_| AppError::BadPath)?;
    let source = undo_canonical.join(format!("{id}.txt"));
    let resolved = source.canonicalize().map_err(|_| AppError::BadPath)?;
    if !resolved.starts_with(&undo_canonical) {
        return Err(AppError::BadPath);
    }
    Ok(resolved)
}

/// Old undo copies expire on the same clock as the Trash. Each file is checked
/// through `inside_undo` before it is removed.
fn trash_purge_undo(root: &Path, max_age_days: u32) -> Result<u32, AppError> {
    let dir = root.join(LAYOUT_DIR).join(UNDO_DIR);
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(io_error(error)),
    };
    let cutoff = now_millis().saturating_sub(u64::from(max_age_days).saturating_mul(DAY_MS));
    let mut deleted = 0_u32;
    for entry in entries {
        let entry = entry.map_err(io_error)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".txt") || name.starts_with('.') {
            continue;
        }
        let id = &name[..name.len() - 4];
        let Ok(path) = inside_undo(root, id) else {
            continue;
        };
        if modified_millis(&path) >= cutoff {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            deleted += 1;
        }
    }
    Ok(deleted)
}

/// The one place the layout path is built. `.grapple` is created here and never
/// reached through `safe_path`, which rejects dot parts by design.
fn layout_path(root: &Path) -> Result<PathBuf, AppError> {
    let dir = root.join(LAYOUT_DIR);
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    Ok(dir.join(LAYOUT_FILE))
}

pub fn read_layout(root: &Path) -> Result<String, AppError> {
    let path = layout_path(root)?;
    read_synced_optional(&path).map(|read| read.contents)
}

pub fn write_layout_checked(
    root: &Path,
    contents: &str,
    fingerprint: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    if contents.len() > MAX_LAYOUT_BYTES {
        return Err(AppError::BadPath);
    }
    let path = layout_path(root)?;
    write_mergeable_checked(&path, contents.as_bytes(), fingerprint)
}

pub fn write_layout(root: &Path, contents: &str) -> Result<(), AppError> {
    write_layout_checked(root, contents, None).map(|_| ())
}

/// The one place the desktop path is built, beside layout.json.
fn desktop_path(root: &Path) -> Result<PathBuf, AppError> {
    let dir = root.join(LAYOUT_DIR);
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    Ok(dir.join(DESKTOP_FILE))
}

pub fn read_desktop(root: &Path) -> Result<String, AppError> {
    let path = desktop_path(root)?;
    read_synced_optional(&path).map(|read| read.contents)
}

pub fn write_desktop_checked(
    root: &Path,
    contents: &str,
    fingerprint: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    if contents.len() > MAX_LAYOUT_BYTES {
        return Err(AppError::BadPath);
    }
    let path = desktop_path(root)?;
    write_mergeable_checked(&path, contents.as_bytes(), fingerprint)
}

pub fn write_desktop(root: &Path, contents: &str) -> Result<(), AppError> {
    write_desktop_checked(root, contents, None).map(|_| ())
}

fn attachment_error(message: &str) -> AppError {
    AppError::BadAttachment(message.to_string())
}

fn sniff_image(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some(("png", "image/png"));
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some(("jpg", "image/jpeg"));
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some(("gif", "image/gif"));
    }
    if bytes.starts_with(b"RIFF") && bytes.len() >= 12 && &bytes[8..12] == b"WEBP" {
        return Some(("webp", "image/webp"));
    }
    None
}

fn hex_bytes(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn valid_attachment_ext(ext: &str) -> bool {
    ATTACHMENT_IMAGE_EXTS.contains(&ext) || ATTACHMENT_FILE_EXTS.contains(&ext)
}

fn attachment_media_type(ext: &str) -> &'static str {
    match ext {
        "pdf" => "application/pdf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "txt" => "text/plain",
        _ => "application/octet-stream",
    }
}

/// The one place the attachment store path is built, like layout_path; never via safe_path.
fn attachment_path(root: &Path, sha256: &str, ext: &str) -> Result<PathBuf, AppError> {
    if sha256.len() != 64
        || !sha256
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(attachment_error("That attachment is not valid."));
    }
    if !valid_attachment_ext(ext) {
        return Err(attachment_error("That attachment is not valid."));
    }
    let dir = root.join(LAYOUT_DIR).join(ATTACH_DIR);
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    Ok(dir.join(format!("{sha256}.{ext}")))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentPut {
    pub sha256: String,
    pub bytes: usize,
    pub media_type: String,
    pub ext: String,
}

fn write_binary_atomic(tmp: &Path, target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = std::fs::File::create(tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    std::fs::rename(tmp, target)
}

fn store_attachment(
    root: &Path,
    bytes: &[u8],
    ext: &str,
    media_type: &str,
) -> Result<AttachmentPut, AppError> {
    let digest = Sha256::digest(bytes);
    let sha256 = hex_bytes(&digest);
    let target = attachment_path(root, &sha256, ext)?;
    if !target.exists() {
        let dir = target.parent().ok_or(AppError::BadPath)?;
        let tmp = dir.join(format!(".tmp-{}-{sha256}.{ext}", temp_suffix()));
        write_binary_atomic(&tmp, &target, bytes).map_err(io_error)?;
    }
    Ok(AttachmentPut {
        sha256,
        bytes: bytes.len(),
        media_type: media_type.to_string(),
        ext: ext.to_string(),
    })
}

fn put_attachment(root: &Path, encoded: &str) -> Result<AttachmentPut, AppError> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.trim())
        .map_err(|_| attachment_error("Only images for now: PNG, JPEG, GIF or WebP."))?;
    if bytes.len() > ATTACH_IMAGE_MAX_BYTES {
        return Err(attachment_error("This image is over 20 MB."));
    }
    let (ext, media_type) = sniff_image(&bytes)
        .ok_or_else(|| attachment_error("Only images for now: PNG, JPEG, GIF or WebP."))?;
    store_attachment(root, &bytes, ext, media_type)
}

fn put_attachment_file(root: &Path, encoded: &str, ext: &str) -> Result<AttachmentPut, AppError> {
    if !ATTACHMENT_FILE_EXTS.contains(&ext) {
        return Err(attachment_error("That attachment is not valid."));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.trim())
        .map_err(|_| attachment_error("That file could not be read."))?;
    if bytes.len() > ATTACH_FILE_MAX_BYTES {
        return Err(attachment_error("This file is over 20 MB."));
    }
    store_attachment(root, &bytes, ext, attachment_media_type(ext))
}

fn get_attachment(root: &Path, sha256: &str, ext: &str) -> Result<String, AppError> {
    let target = attachment_path(root, sha256, ext)?;
    let bytes =
        std::fs::read(target).map_err(|_| attachment_error("That attachment is missing."))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PickedAttachment {
    pub name: String,
    pub base64: String,
    pub library_path: Option<String>,
}

#[derive(Serialize)]
pub struct AttachmentPickResult {
    pub files: Vec<PickedAttachment>,
    pub errors: Vec<String>,
}

/// Runs file work on the blocking pool so a slow download never freezes the app.
async fn blocking<T, F>(task: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| AppError::Internal(format!("The file task failed: {error}")))?
}

#[tauri::command]
pub async fn attachment_put(
    app: tauri::AppHandle,
    base64: String,
    ext: Option<String>,
) -> Result<AttachmentPut, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        match ext.as_deref() {
            Some(ext) => put_attachment_file(&root, &base64, ext),
            None => put_attachment(&root, &base64),
        }
    })
    .await
}

#[tauri::command]
pub async fn attachment_get(
    app: tauri::AppHandle,
    sha256: String,
    ext: String,
) -> Result<String, AppError> {
    if sha256.len() != 64
        || !sha256
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        || !valid_attachment_ext(&ext)
    {
        return Err(attachment_error("That attachment is not valid."));
    }
    blocking(move || {
        let root = resolve_root(&app)?;
        get_attachment(&root, &sha256, &ext)
    })
    .await
}

/// The library-relative path of a picked file when it really sits inside the root.
fn library_path_for(root: &Path, path: &Path) -> Option<String> {
    let root_canonical = root.canonicalize().ok()?;
    let canonical = path.canonicalize().ok()?;
    let relative = canonical.strip_prefix(&root_canonical).ok()?;
    let parts: Vec<String> = relative
        .components()
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .collect();
    if parts.is_empty() || parts.iter().any(|part| part.starts_with('.')) {
        return None;
    }
    Some(parts.join("/"))
}

fn picked_attachment(root: &Path, path: &Path) -> Result<PickedAttachment, String> {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Pasted image".to_string());
    let bytes = std::fs::read(path).map_err(|_| "That file could not be read.".to_string())?;
    if bytes.len() > ATTACH_FILE_MAX_BYTES {
        return Err("This file is over 20 MB.".to_string());
    }
    Ok(PickedAttachment {
        name,
        base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        library_path: library_path_for(root, path),
    })
}

#[tauri::command]
pub async fn attachment_pick(
    app: tauri::AppHandle,
    from_folder: Option<String>,
) -> Result<AttachmentPickResult, AppError> {
    use tauri_plugin_dialog::DialogExt;
    let app_for_root = app.clone();
    let root = blocking(move || resolve_root(&app_for_root)).await?;
    let mut builder = app.dialog().file();
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    if let Some(folder) = from_folder
        && let Ok(dir) = safe_path(&root, &folder, false)
        && dir.is_dir()
    {
        builder = builder.set_directory(dir);
    }
    let extensions: Vec<&str> = ["png", "jpg", "jpeg", "gif", "webp", "pdf", "docx"]
        .iter()
        .copied()
        .chain(ATTACH_TEXT_EXTENSIONS.iter().map(|ext| &ext[1..]))
        .collect();
    let picked = builder
        .add_filter("Files", &extensions)
        .blocking_pick_files();
    let picked_paths: Vec<Result<PathBuf, ()>> = picked
        .unwrap_or_default()
        .into_iter()
        .map(|file| file.into_path().map_err(|_| ()))
        .collect();
    blocking(move || {
        let mut result = AttachmentPickResult {
            files: Vec::new(),
            errors: Vec::new(),
        };
        for file in picked_paths {
            let path = match file {
                Ok(path) => path,
                Err(_) => {
                    result
                        .errors
                        .push("That file could not be read.".to_string());
                    continue;
                }
            };
            match picked_attachment(&root, &path) {
                Ok(picked) => result.files.push(picked),
                Err(message) => result.errors.push(message),
            }
        }
        Ok(result)
    })
    .await
}

/// Fixed path for the non-secret saved-key marker in the app data directory.
pub fn key_status_path(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    let dir = app.path().app_data_dir().map_err(|error| {
        AppError::Internal(format!("The app data folder could not be found: {error}"))
    })?;
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    Ok(dir.join(KEY_STATUS_FILE))
}

/// `{ "anthropic": true }`. Reading this never touches the keychain.
pub fn read_key_status(app: &tauri::AppHandle) -> Result<HashMap<String, bool>, AppError> {
    let path = key_status_path(app)?;
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(serde_json::from_str(&text).unwrap_or_default()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(HashMap::new()),
        Err(error) => Err(io_error(error)),
    }
}

pub fn write_key_status(
    app: &tauri::AppHandle,
    status: &HashMap<String, bool>,
) -> Result<(), AppError> {
    let text = serde_json::to_string(status).map_err(|error| {
        AppError::Internal(format!(
            "The saved-key status could not be written: {error}"
        ))
    })?;
    if text.len() > MAX_KEY_STATUS_BYTES {
        return Err(AppError::BadPath);
    }
    let path = key_status_path(app)?;
    let tmp = path.with_file_name(format!(".tmp-{}-{KEY_STATUS_FILE}", temp_suffix()));
    write_tmp_then_rename(&tmp, &path, &text).map_err(io_error)
}

/// The app's marker store. The keychain is read only when a message is sent.
#[derive(Clone)]
pub struct FileKeyMarker {
    app: tauri::AppHandle,
}

impl FileKeyMarker {
    pub fn new(app: tauri::AppHandle) -> Self {
        Self { app }
    }
}

impl crate::keys::KeyMarker for FileKeyMarker {
    fn get(&self, provider: &str) -> Result<bool, AppError> {
        Ok(read_key_status(&self.app)?
            .get(provider)
            .copied()
            .unwrap_or(false))
    }

    fn set(&self, provider: &str, present: bool) -> Result<(), AppError> {
        let mut status = read_key_status(&self.app)?;
        if present {
            status.insert(provider.to_string(), true);
        } else {
            status.remove(provider);
        }
        write_key_status(&self.app, &status)
    }
}

/// Restores one item from `<root>/.trash/`. Takes only a flat trash name, so it
/// can never reach a file outside the trash folder.
pub fn untrash_entry(root: &Path, trash_name: &str, target: &Path) -> Result<(), AppError> {
    if trash_name.starts_with('.') || trash_name == ".." {
        return Err(AppError::BadPath);
    }
    let source = inside_trash(root, trash_name)?;
    let is_dir = source.is_dir();
    let move_back = || {
        if target.exists() {
            return Err(AppError::Internal(
                "That name is already taken.".to_string(),
            ));
        }
        std::fs::rename(&source, target).map_err(io_error)?;
        remove_trash_index_entry(root, trash_name);
        Ok(())
    };
    with_moved_file_lock(target, is_dir, move_back)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct LinkRecord {
    name: String,
    path: String,
    mode: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct LinksDocument {
    version: u32,
    links: Vec<LinkRecord>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkInfo {
    pub name: String,
    pub mode: String,
    pub exists: bool,
}

fn link_info(record: &LinkRecord) -> LinkInfo {
    let exists = Path::new(&record.path)
        .canonicalize()
        .ok()
        .is_some_and(|path| path.is_dir());
    LinkInfo {
        name: record.name.clone(),
        mode: record.mode.clone(),
        exists,
    }
}

fn links_path(project: &Path) -> PathBuf {
    project.join(LAYOUT_DIR).join(LINKS_FILE)
}

fn read_link_records(project: &Path) -> Result<Vec<LinkRecord>, AppError> {
    Ok(read_link_records_synced(project)?.0)
}

fn read_link_records_synced(
    project: &Path,
) -> Result<(Vec<LinkRecord>, FileFingerprint), AppError> {
    let path = links_path(project);
    match std::fs::read_to_string(&path) {
        Ok(text) => {
            let document: LinksDocument =
                serde_json::from_str(&text).map_err(|_| AppError::BadPath)?;
            if document.version != 1 {
                return Err(AppError::BadPath);
            }
            Ok((document.links, fingerprint_of(&path)?))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok((Vec::new(), empty_fingerprint()))
        }
        Err(error) => Err(io_error(error)),
    }
}

fn mutate_link_records<T, F>(project: &Path, mut change: F) -> Result<T, AppError>
where
    F: FnMut(&mut Vec<LinkRecord>) -> Result<T, AppError>,
{
    with_file_lock(&links_path(project), || {
        for _ in 0..4 {
            let (mut records, fingerprint) = read_link_records_synced(project)?;
            let outcome = change(&mut records)?;
            let dir = project.join(LAYOUT_DIR);
            std::fs::create_dir_all(&dir).map_err(io_error)?;
            let document = LinksDocument {
                version: 1,
                links: records,
            };
            let text = serde_json::to_string(&document).map_err(|error| {
                AppError::Internal(format!("The linked folders could not be saved: {error}"))
            })?;
            let target = dir.join(LINKS_FILE);
            let result = write_mergeable_unlocked(&target, text.as_bytes(), Some(&fingerprint))?;
            if result.stale == Some(true) {
                continue;
            }
            return Ok(outcome);
        }
        Err(AppError::Internal(
            "The linked folders could not be saved.".to_string(),
        ))
    })
}

fn link_refusal() -> AppError {
    AppError::Internal(LINK_REFUSAL.to_string())
}

fn validate_link_candidate(
    candidate: &Path,
    library_root: &Path,
    home: &Path,
) -> Result<PathBuf, AppError> {
    let canonical = candidate.canonicalize().map_err(|_| AppError::BadPath)?;
    if !canonical.is_dir() {
        return Err(AppError::BadPath);
    }
    let root_canonical = library_root.canonicalize().map_err(|_| AppError::BadPath)?;
    let home_canonical = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
    let root = Path::new("/");
    if canonical == root
        || canonical.parent().is_none()
        || canonical == home_canonical
        || canonical == root_canonical
        || canonical.starts_with(&root_canonical)
        || root_canonical.starts_with(&canonical)
    {
        return Err(link_refusal());
    }
    for system in [
        "/System",
        "/Library",
        "/Applications",
        "/usr",
        "/bin",
        "/etc",
        "/private",
    ] {
        let path = Path::new(system);
        if canonical == path || canonical.starts_with(path) {
            return Err(link_refusal());
        }
    }
    if canonical == Path::new("/Volumes") {
        return Err(link_refusal());
    }
    Ok(canonical)
}

fn unique_link_name(records: &[LinkRecord], base: &str) -> String {
    let taken = records.iter().any(|record| record.name == base);
    if !taken {
        return base.to_string();
    }
    let mut counter = 2_u64;
    loop {
        let candidate = format!("{base} {counter}");
        if !records.iter().any(|record| record.name == candidate) {
            return candidate;
        }
        counter += 1;
    }
}

fn add_link_at(
    project: &Path,
    library_root: &Path,
    home: &Path,
    candidate: &Path,
) -> Result<LinkRecord, AppError> {
    let canonical = validate_link_candidate(candidate, library_root, home)?;
    let base = canonical
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .ok_or_else(link_refusal)?;
    let path = canonical.to_string_lossy().into_owned();
    mutate_link_records(project, |records| {
        let name = unique_link_name(records, &base);
        let record = LinkRecord {
            name,
            path: path.clone(),
            mode: "read".to_string(),
        };
        records.push(record.clone());
        Ok(record)
    })
}

fn relink_at(
    project: &Path,
    library_root: &Path,
    home: &Path,
    name: &str,
    candidate: &Path,
) -> Result<LinkRecord, AppError> {
    let canonical = validate_link_candidate(candidate, library_root, home)?;
    let path = canonical.to_string_lossy().into_owned();
    mutate_link_records(project, |records| {
        let index = records
            .iter()
            .position(|record| record.name == name)
            .ok_or(AppError::BadPath)?;
        records[index].path = path.clone();
        Ok(records[index].clone())
    })
}

fn set_link_mode_at(project: &Path, name: &str, mode: &str) -> Result<(), AppError> {
    if mode != "read" && mode != "edit" {
        return Err(AppError::BadPath);
    }
    mutate_link_records(project, |records| {
        let index = records
            .iter()
            .position(|record| record.name == name)
            .ok_or(AppError::BadPath)?;
        records[index].mode = mode.to_string();
        Ok(())
    })
}

fn unlink_at(project: &Path, name: &str) -> Result<(), AppError> {
    mutate_link_records(project, |records| {
        let before = records.len();
        records.retain(|record| record.name != name);
        if records.len() == before {
            return Err(AppError::BadPath);
        }
        Ok(())
    })
}

fn find_link_record(project: &Path, name: &str) -> Result<LinkRecord, AppError> {
    read_link_records(project)?
        .into_iter()
        .find(|record| record.name == name)
        .ok_or(AppError::BadPath)
}

fn link_root_for(record: &LinkRecord) -> Result<PathBuf, AppError> {
    let root = Path::new(&record.path)
        .canonicalize()
        .map_err(|_| AppError::Internal(LINK_UNAVAILABLE.to_string()))?;
    if !root.is_dir() {
        return Err(AppError::Internal(LINK_UNAVAILABLE.to_string()));
    }
    Ok(root)
}

/// Split `@Name/rest` into the link name and its safe relative rest.
fn parse_linked_model_path(raw: &str) -> Result<(String, String), AppError> {
    if !raw.starts_with('@') || raw.len() < 2 || raw.contains('\0') {
        return Err(AppError::BadPath);
    }
    let body = &raw[1..];
    let (name, rest) = match body.split_once('/') {
        Some((name, rest)) => (name, rest),
        None => (body, ""),
    };
    if name.is_empty() || name.starts_with('.') || name.contains('\\') || name.contains('@') {
        return Err(AppError::BadPath);
    }
    if rest.starts_with('\\') || rest.contains('\\') {
        return Err(AppError::BadPath);
    }
    if rest.starts_with('/') {
        return Err(AppError::BadPath);
    }
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    if rest.ends_with('/') {
        return Err(AppError::BadPath);
    }
    if !rest.is_empty() {
        for part in rest.split('/') {
            if part.is_empty() || part == "." || part == ".." || part.starts_with('.') {
                return Err(AppError::BadPath);
            }
        }
    }
    Ok((name.to_string(), rest.to_string()))
}

fn resolve_link_target(
    project: &Path,
    raw: &str,
    allow_missing: bool,
) -> Result<(PathBuf, LinkRecord, String), AppError> {
    let (name, rest) = parse_linked_model_path(raw)?;
    let record = find_link_record(project, &name)?;
    let link_root = link_root_for(&record)?;
    if rest.is_empty() {
        return Ok((link_root, record, rest));
    }
    let mut target = link_root.clone();
    for part in rest.split('/') {
        target.push(part);
    }
    match target.canonicalize() {
        Ok(resolved) => {
            if !resolved.starts_with(&link_root) {
                return Err(AppError::BadPath);
            }
            Ok((resolved, record, rest))
        }
        Err(error) if allow_missing && error.kind() == std::io::ErrorKind::NotFound => {
            if std::fs::symlink_metadata(&target).is_ok() {
                return Err(AppError::BadPath);
            }
            let parent = target.parent().ok_or(AppError::BadPath)?;
            let file_name = target.file_name().ok_or(AppError::BadPath)?;
            let parent_canonical = parent.canonicalize().map_err(|_| AppError::BadPath)?;
            if !parent_canonical.starts_with(&link_root) {
                return Err(AppError::BadPath);
            }
            Ok((parent_canonical.join(file_name), record, rest))
        }
        Err(error) => Err(io_error(error)),
    }
}

fn trash_linked_entry(library_root: &Path, project: &Path, raw: &str) -> Result<String, AppError> {
    let (target, record, rest) = resolve_link_target(project, raw, false)?;
    if target.is_dir() || rest.is_empty() {
        return Err(AppError::BadPath);
    }
    let move_file = || {
        let name = target
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .ok_or(AppError::BadPath)?;
        let trash = trash_dir(library_root);
        std::fs::create_dir_all(&trash).map_err(io_error)?;
        let trashed = format!("{name}.{}", temp_suffix());
        std::fs::rename(&target, trash.join(&trashed)).map_err(io_error)?;
        let mut index = read_trash_index(library_root);
        index.insert(
            trashed.clone(),
            TrashEntry {
                original_path: format!("@{}/{}", record.name, rest),
                trashed_at: now_millis(),
            },
        );
        let _ = write_trash_index(library_root, &index);
        Ok(trashed)
    };
    with_file_lock(&target, move_file)
}

#[tauri::command]
pub async fn project_links(
    app: tauri::AppHandle,
    project: String,
) -> Result<Vec<LinkInfo>, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        let records = read_link_records(&project_dir)?;
        Ok(records.iter().map(link_info).collect())
    })
    .await
}

#[tauri::command]
pub async fn link_path(
    app: tauri::AppHandle,
    project: String,
    name: String,
) -> Result<String, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        let record = find_link_record(&project_dir, &name)?;
        Ok(record.path)
    })
    .await
}

#[tauri::command]
pub async fn link_pick_folder(
    app: tauri::AppHandle,
    project: String,
) -> Result<Option<LinkInfo>, AppError> {
    use tauri_plugin_dialog::DialogExt;
    let app_for_root = app.clone();
    let root = blocking(move || resolve_root(&app_for_root)).await?;
    let project_dir = {
        let root = root.clone();
        let project = project.clone();
        blocking(move || safe_path(&root, &project, false)).await?
    };
    let home = app.path().home_dir().map_err(|_| AppError::BadPath)?;
    let mut builder = app.dialog().file();
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    let Some(picked) = builder.blocking_pick_folder() else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| AppError::Internal("That folder could not be read.".to_string()))?;
    blocking(move || {
        let record = add_link_at(&project_dir, &root, &home, &path)?;
        Ok(Some(link_info(&record)))
    })
    .await
}

#[tauri::command]
pub async fn link_relink(
    app: tauri::AppHandle,
    project: String,
    name: String,
) -> Result<Option<LinkInfo>, AppError> {
    use tauri_plugin_dialog::DialogExt;
    let app_for_root = app.clone();
    let root = blocking(move || resolve_root(&app_for_root)).await?;
    let project_dir = {
        let root = root.clone();
        let project = project.clone();
        blocking(move || safe_path(&root, &project, false)).await?
    };
    let home = app.path().home_dir().map_err(|_| AppError::BadPath)?;
    let existing = {
        let project_dir = project_dir.clone();
        let name = name.clone();
        blocking(move || find_link_record(&project_dir, &name)).await?
    };
    let mut builder = app.dialog().file();
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    if let Some(parent) = Path::new(&existing.path).parent()
        && parent.is_dir()
    {
        builder = builder.set_directory(parent);
    }
    let Some(picked) = builder.blocking_pick_folder() else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| AppError::Internal("That folder could not be read.".to_string()))?;
    blocking(move || {
        let record = relink_at(&project_dir, &root, &home, &name, &path)?;
        Ok(Some(link_info(&record)))
    })
    .await
}

#[tauri::command]
pub async fn link_unlink(
    app: tauri::AppHandle,
    project: String,
    name: String,
) -> Result<(), AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        unlink_at(&project_dir, &name)
    })
    .await
}

#[tauri::command]
pub async fn link_set_mode(
    app: tauri::AppHandle,
    project: String,
    name: String,
    mode: String,
) -> Result<(), AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        set_link_mode_at(&project_dir, &name, &mode)
    })
    .await
}

#[tauri::command]
pub async fn link_show_in_finder(
    app: tauri::AppHandle,
    project: String,
    name: String,
) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let app_for_root = app.clone();
    let target = blocking(move || {
        let root = resolve_root(&app_for_root)?;
        let project_dir = safe_path(&root, &project, false)?;
        let record = find_link_record(&project_dir, &name)?;
        link_root_for(&record)
    })
    .await?;
    app.opener()
        .reveal_item_in_dir(&target)
        .map_err(|error| AppError::Internal(error.to_string()))
}

#[tauri::command]
pub async fn link_list(
    app: tauri::AppHandle,
    project: String,
    path: String,
) -> Result<Vec<Entry>, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        let (target, _, _) = resolve_link_target(&project_dir, &path, false)?;
        if !target.is_dir() {
            return Err(AppError::BadPath);
        }
        list_dir(&target)
    })
    .await
}

#[tauri::command]
pub async fn link_read(
    app: tauri::AppHandle,
    project: String,
    path: String,
    download: Option<bool>,
) -> Result<SyncRead, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        let (target, _, _) = resolve_link_target(&project_dir, &path, false)?;
        if target.is_dir() {
            return Err(AppError::BadPath);
        }
        read_synced_file_with(&target, download != Some(false))
    })
    .await
}

#[tauri::command]
pub async fn link_fingerprint(
    app: tauri::AppHandle,
    project: String,
    path: String,
) -> Result<Option<FileFingerprint>, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        let (target, _, _) = resolve_link_target(&project_dir, &path, false)?;
        if !target.exists() {
            return Ok(None);
        }
        fingerprint_of(&target).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn link_size(
    app: tauri::AppHandle,
    project: String,
    path: String,
) -> Result<u64, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        let (target, _, _) = resolve_link_target(&project_dir, &path, false)?;
        size_of_target(&target)
    })
    .await
}

#[tauri::command]
pub async fn link_read_bytes(
    app: tauri::AppHandle,
    project: String,
    path: String,
    max_bytes: u64,
    download: Option<bool>,
) -> Result<tauri::ipc::Response, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        let (target, _, _) = resolve_link_target(&project_dir, &path, false)?;
        let bytes = read_bytes_limited_with(&target, max_bytes, download != Some(false))?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

#[tauri::command]
pub async fn link_write(
    app: tauri::AppHandle,
    project: String,
    path: String,
    contents: String,
    fingerprint: Option<FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        let (target, record, _) = resolve_link_target(&project_dir, &path, true)?;
        if record.mode != "edit" {
            return Err(AppError::Internal(LINK_READ_ONLY.to_string()));
        }
        if target.is_dir() {
            return Err(AppError::BadPath);
        }
        tool_write_file_checked(&target, &contents, fingerprint.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn link_put_bytes(
    app: tauri::AppHandle,
    project: String,
    path: String,
    base64: String,
    fingerprint: Option<FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        let (target, record, _) = resolve_link_target(&project_dir, &path, true)?;
        if record.mode != "edit" {
            return Err(AppError::Internal(LINK_READ_ONLY.to_string()));
        }
        if target.is_dir() {
            return Err(AppError::BadPath);
        }
        write_library_bytes_checked(&target, &base64, fingerprint.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn link_trash(
    app: tauri::AppHandle,
    project: String,
    path: String,
) -> Result<String, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        trash_linked_entry(&root, &project_dir, &path)
    })
    .await
}

#[tauri::command]
pub async fn link_cloud(
    app: tauri::AppHandle,
    project: String,
    path: String,
) -> Result<bool, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let project_dir = safe_path(&root, &project, false)?;
        let (target, _, _) = resolve_link_target(&project_dir, &path, true)?;
        Ok(is_cloud_placeholder(&target))
    })
    .await
}

#[tauri::command]
pub async fn library_cloud(app: tauri::AppHandle, path: String) -> Result<bool, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let target = if path == ".grapple/memory.md" {
            root.join(LAYOUT_DIR).join(MEMORY_FILE)
        } else {
            safe_path(&root, &path, true)?
        };
        Ok(is_cloud_placeholder(&target))
    })
    .await
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub line: u32,
    pub text: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchFileMatch {
    pub path: String,
    pub length: u32,
    pub counts: Vec<u32>,
    pub has_query: bool,
    pub matching_lines: u32,
    pub lines: Vec<SearchHit>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DocCandidate {
    pub path: String,
    pub size: u64,
    pub modified: u64,
}

fn is_false(value: &bool) -> bool {
    !*value
}

fn is_zero_u32(value: &u32) -> bool {
    *value == 0
}

fn is_zero_u64(value: &u64) -> bool {
    *value == 0
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ToolSearchResult {
    pub hits: Vec<SearchHit>,
    pub stopped: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub capped: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<SearchFileMatch>,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub files_searched: u32,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub total_words: u64,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub missed_time: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub no_text: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub unreadable: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub cloud: u32,
}

enum DocEntryState {
    Ready(Arc<Vec<String>>),
    Unreadable,
}

struct DocEntry {
    size: u64,
    modified: u64,
    state: DocEntryState,
    last_used: u64,
    text_bytes: usize,
}

enum DocLookup {
    Ready(Arc<Vec<String>>),
    Unreadable,
}

struct DocCache {
    entries: HashMap<PathBuf, DocEntry>,
    total_text_bytes: usize,
    max_text_bytes: usize,
}

impl Default for DocCache {
    fn default() -> Self {
        Self::with_limit(TOOL_SEARCH_DOC_MEMORY_BYTES)
    }
}

impl DocCache {
    fn with_limit(max_text_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            total_text_bytes: 0,
            max_text_bytes,
        }
    }

    fn remove_entry(&mut self, key: &Path) {
        if let Some(entry) = self.entries.remove(key) {
            self.total_text_bytes = self.total_text_bytes.saturating_sub(entry.text_bytes);
        }
    }

    fn evict_over_limit(&mut self) {
        while self.total_text_bytes > self.max_text_bytes {
            let oldest = self
                .entries
                .iter()
                .filter(|(_, entry)| entry.text_bytes > 0)
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(key, _)| key.clone());
            let Some(key) = oldest else {
                break;
            };
            self.remove_entry(&key);
        }
    }

    fn store_pages(
        &mut self,
        key: PathBuf,
        size: u64,
        modified: u64,
        pages: Vec<String>,
        now_ms: u64,
    ) -> bool {
        let text_bytes: usize = pages.iter().map(|page| page.len()).sum();
        self.remove_entry(&key);
        self.entries.insert(
            key,
            DocEntry {
                size,
                modified,
                state: DocEntryState::Ready(Arc::new(pages)),
                last_used: now_ms,
                text_bytes,
            },
        );
        self.total_text_bytes += text_bytes;
        self.evict_over_limit();
        true
    }

    fn store_unreadable(&mut self, key: PathBuf, size: u64, modified: u64, now_ms: u64) {
        self.remove_entry(&key);
        self.entries.insert(
            key,
            DocEntry {
                size,
                modified,
                state: DocEntryState::Unreadable,
                last_used: now_ms,
                text_bytes: 0,
            },
        );
    }

    fn valid(&mut self, key: &Path, size: u64, modified: u64) -> bool {
        let valid = self
            .entries
            .get(key)
            .is_some_and(|entry| entry.size == size && entry.modified == modified);
        if !valid && self.entries.contains_key(key) {
            self.remove_entry(key);
        }
        valid
    }

    fn current(&mut self, key: &Path, size: u64, modified: u64) -> Option<DocLookup> {
        if !self.valid(key, size, modified) {
            return None;
        }
        let entry = self.entries.get(key)?;
        match &entry.state {
            DocEntryState::Ready(pages) => Some(DocLookup::Ready(Arc::clone(pages))),
            DocEntryState::Unreadable => Some(DocLookup::Unreadable),
        }
    }

    fn lookup(&mut self, key: &Path, size: u64, modified: u64, now_ms: u64) -> Option<DocLookup> {
        let found = self.current(key, size, modified);
        if found.is_some()
            && let Some(entry) = self.entries.get_mut(key)
        {
            entry.last_used = now_ms;
        }
        found
    }
}

#[derive(Clone)]
pub struct SearchDocsState {
    cache: Arc<Mutex<DocCache>>,
}

impl Default for SearchDocsState {
    fn default() -> Self {
        Self {
            cache: Arc::new(Mutex::new(DocCache::default())),
        }
    }
}

fn lock_docs(cache: &Mutex<DocCache>) -> Result<std::sync::MutexGuard<'_, DocCache>, AppError> {
    cache
        .lock()
        .map_err(|_| AppError::Internal("The search document cache is unavailable.".to_string()))
}

fn metadata_stamp(path: &Path) -> Result<(u64, u64), AppError> {
    let meta = std::fs::metadata(path).map_err(|_| AppError::BadPath)?;
    if !meta.is_file() {
        return Err(AppError::BadPath);
    }
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    Ok((meta.len(), modified))
}

fn is_tool_text_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(CHAT_SUFFIX) {
        return false;
    }
    TOOL_TEXT_EXTENSIONS
        .iter()
        .any(|extension| lower.ends_with(extension))
}

fn is_tool_doc_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".pdf") || lower.ends_with(".docx")
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SearchFileKind {
    Text,
    Doc,
}

#[derive(Clone)]
struct SearchFile {
    relative: String,
    full: PathBuf,
    kind: SearchFileKind,
}

#[derive(Default)]
struct CloudSkips {
    folders: u32,
    files: Vec<String>,
}

impl CloudSkips {
    fn count(&self, glob: Option<&str>) -> u32 {
        let pattern = glob.filter(|pattern| !pattern.is_empty());
        let matching = self
            .files
            .iter()
            .filter(|relative| {
                let Some(pattern) = pattern else {
                    return true;
                };
                let name = relative.rsplit('/').next().unwrap_or(relative.as_str());
                glob_match(name, pattern)
            })
            .count() as u32;
        self.folders + matching
    }
}

fn collect_search_files(
    dir: &Path,
    base: &Path,
    out: &mut Vec<SearchFile>,
    cloud: &mut CloudSkips,
) -> Result<(), AppError> {
    if is_cloud_placeholder(dir) {
        cloud.folders += 1;
        return Ok(());
    }
    let entries = std::fs::read_dir(dir).map_err(io_error)?;
    for entry in entries {
        let entry = entry.map_err(io_error)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let file_type = entry.file_type().map_err(io_error)?;
        if file_type.is_symlink() {
            continue;
        }
        let full = entry.path();
        if file_type.is_dir() {
            if is_cloud_placeholder(&full) {
                cloud.folders += 1;
                continue;
            }
            collect_search_files(&full, base, out, cloud)?;
        } else if file_type.is_file() {
            let (kind, limit) = if is_tool_text_file(&name) {
                (SearchFileKind::Text, TOOL_SEARCH_MAX_FILE_BYTES)
            } else if is_tool_doc_file(&name) {
                (SearchFileKind::Doc, FILE_DOC_MAX_BYTES)
            } else {
                continue;
            };
            let size = entry.metadata().map_err(io_error)?.len();
            if size > limit {
                continue;
            }
            let relative = full.strip_prefix(base).map_err(|_| AppError::BadPath)?;
            let text = relative
                .components()
                .map(|part| part.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            if is_cloud_placeholder(&full) {
                cloud.files.push(text);
                continue;
            }
            out.push(SearchFile {
                relative: text,
                full,
                kind,
            });
        }
    }
    Ok(())
}

fn collect_link_search_files(
    dir: &Path,
    link_root: &Path,
    prefix: &str,
    out: &mut Vec<SearchFile>,
    walked: &mut usize,
    capped: &mut bool,
    cloud: &mut CloudSkips,
) -> Result<(), AppError> {
    if *capped {
        return Ok(());
    }
    if is_cloud_placeholder(dir) {
        cloud.folders += 1;
        return Ok(());
    }
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .map_err(io_error)?
        .filter_map(Result::ok)
        .collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if *capped {
            break;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let file_type = entry.file_type().map_err(io_error)?;
        if file_type.is_symlink() {
            continue;
        }
        let full = entry.path();
        if file_type.is_dir() {
            if is_cloud_placeholder(&full) {
                cloud.folders += 1;
                continue;
            }
            collect_link_search_files(&full, link_root, prefix, out, walked, capped, cloud)?;
        } else if file_type.is_file() {
            if *walked >= LINK_SEARCH_MAX_FILES {
                *capped = true;
                break;
            }
            *walked += 1;
            let (kind, limit) = if is_tool_text_file(&name) {
                (SearchFileKind::Text, TOOL_SEARCH_MAX_FILE_BYTES)
            } else if is_tool_doc_file(&name) {
                (SearchFileKind::Doc, FILE_DOC_MAX_BYTES)
            } else {
                continue;
            };
            let size = entry.metadata().map_err(io_error)?.len();
            if size > limit {
                continue;
            }
            let relative = full
                .strip_prefix(link_root)
                .map_err(|_| AppError::BadPath)?;
            let text = relative
                .components()
                .map(|part| part.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            let relative = format!("{prefix}{text}");
            if is_cloud_placeholder(&full) {
                cloud.files.push(relative);
                continue;
            }
            out.push(SearchFile {
                relative,
                full,
                kind,
            });
        }
    }
    Ok(())
}

fn glob_match(name: &str, pattern: &str) -> bool {
    let n: Vec<char> = name.chars().collect();
    let p: Vec<char> = pattern.chars().collect();
    let (mut ni, mut pi) = (0usize, 0usize);
    let mut star: Option<usize> = None;
    let mut mark = 0usize;
    while ni < n.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == n[ni]) {
            ni += 1;
            pi += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            pi += 1;
            mark = ni;
        } else if let Some(star_at) = star {
            pi = star_at + 1;
            mark += 1;
            ni = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn collect_scope_files(
    library_root: &Path,
    project_relative: &str,
    path: &str,
) -> Result<(Vec<SearchFile>, bool, CloudSkips), AppError> {
    let project = safe_path(library_root, project_relative, false)?;
    if !project.is_dir() {
        return Err(AppError::BadPath);
    }
    let mut files = Vec::new();
    let mut capped = false;
    let mut cloud = CloudSkips::default();
    if path.starts_with('@') {
        let (name, rest) = parse_linked_model_path(path)?;
        let record = find_link_record(&project, &name)?;
        let link_root = link_root_for(&record)?;
        let search_root = if rest.is_empty() {
            link_root.clone()
        } else {
            resolve_link_target(&project, path, false)?.0
        };
        if !search_root.is_dir() {
            return Err(AppError::BadPath);
        }
        let prefix = format!("@{name}/");
        let mut walked = 0usize;
        collect_link_search_files(
            &search_root,
            &link_root,
            &prefix,
            &mut files,
            &mut walked,
            &mut capped,
            &mut cloud,
        )?;
    } else if path.is_empty() {
        collect_search_files(&project, &project, &mut files, &mut cloud)?;
        for record in read_link_records(&project)? {
            let Ok(link_root) = link_root_for(&record) else {
                continue;
            };
            let prefix = format!("@{}/", record.name);
            let mut walked = 0usize;
            let _ = collect_link_search_files(
                &link_root,
                &link_root,
                &prefix,
                &mut files,
                &mut walked,
                &mut capped,
                &mut cloud,
            );
        }
    } else {
        let search_root = safe_path(&project, path, false)?;
        if !search_root.is_dir() {
            return Err(AppError::BadPath);
        }
        collect_search_files(&search_root, &project, &mut files, &mut cloud)?;
    }
    files.sort_by(|left, right| left.relative.cmp(&right.relative));
    Ok((files, capped, cloud))
}

fn filter_scope_files(files: Vec<SearchFile>, glob: Option<&str>) -> Vec<SearchFile> {
    let pattern = glob.filter(|pattern| !pattern.is_empty());
    files
        .into_iter()
        .filter(|file| {
            let Some(pattern) = pattern else {
                return true;
            };
            let name = file.relative.rsplit('/').next().unwrap_or(&file.relative);
            glob_match(name, pattern)
        })
        .collect()
}

struct DocumentScan {
    ready: HashMap<String, Arc<Vec<String>>>,
    missed_time: u32,
    no_text: u32,
    unreadable: u32,
}

fn classify_documents(
    files: &[SearchFile],
    cache: &Mutex<DocCache>,
    now_ms: u64,
) -> Result<DocumentScan, AppError> {
    let mut stamps: HashMap<String, (u64, u64)> = HashMap::new();
    for file in files {
        if file.kind != SearchFileKind::Doc {
            continue;
        }
        if let Ok(stamp) = metadata_stamp(&file.full) {
            stamps.insert(file.relative.clone(), stamp);
        }
    }
    let mut ready: HashMap<String, Arc<Vec<String>>> = HashMap::new();
    let mut missed_time = 0u32;
    let mut no_text = 0u32;
    let mut unreadable = 0u32;
    let mut guard = lock_docs(cache)?;
    for file in files {
        if file.kind != SearchFileKind::Doc {
            continue;
        }
        let Some(&(size, modified)) = stamps.get(&file.relative) else {
            continue;
        };
        match guard.lookup(&file.full, size, modified, now_ms) {
            Some(DocLookup::Ready(pages)) => {
                if pages.iter().all(|page| page.trim().is_empty()) {
                    no_text += 1;
                } else {
                    ready.insert(file.relative.clone(), pages);
                }
            }
            Some(DocLookup::Unreadable) => unreadable += 1,
            None => missed_time += 1,
        }
    }
    Ok(DocumentScan {
        ready,
        missed_time,
        no_text,
        unreadable,
    })
}

fn compile_pattern(query: &str) -> Result<Regex, AppError> {
    if query.chars().count() > TOOL_SEARCH_REGEX_MAX_CHARS {
        return Err(AppError::BadPattern);
    }
    RegexBuilder::new(query)
        .case_insensitive(true)
        .size_limit(10 * (1 << 20))
        .build()
        .map_err(|_| AppError::BadPattern)
}

fn excerpt_line(line: &str, match_start: usize, match_end: usize, max_chars: usize) -> String {
    let chars: Vec<char> = line.chars().collect();
    if chars.len() <= max_chars {
        return line.to_string();
    }
    let max = max_chars.max(2);
    let n = chars.len();
    let mut start_byte = match_start.min(line.len());
    while start_byte > 0 && !line.is_char_boundary(start_byte) {
        start_byte -= 1;
    }
    let mut end_byte = match_end.min(line.len()).max(start_byte);
    while end_byte > 0 && !line.is_char_boundary(end_byte) {
        end_byte -= 1;
    }
    let mstart = line[..start_byte].chars().count().min(n.saturating_sub(1));
    let mend = line[..end_byte].chars().count().max(mstart + 1).min(n);
    let match_len = mend.saturating_sub(mstart).max(1).min(max);
    let left_room = max.saturating_sub(match_len) / 2;
    let mut s = mstart.saturating_sub(left_room);
    let mut e = (s + max).min(n);
    if e < mend {
        e = mend.min(n);
        s = e.saturating_sub(max);
    }
    if s > mstart {
        s = mstart;
        e = (s + max).min(n);
    }
    if e == n && e - s < max && n > max {
        s = n - max;
    }
    loop {
        let left = usize::from(s > 0);
        let right = usize::from(e < n);
        if (e - s) + left + right <= max {
            break;
        }
        let left_slack = mstart.saturating_sub(s);
        let right_slack = e.saturating_sub(mend);
        if left_slack >= right_slack && left_slack > 0 {
            s += 1;
        } else if right_slack > 0 || e > s + 1 {
            e -= 1;
        } else {
            s += 1;
        }
    }
    let mut out = String::new();
    if s > 0 {
        out.push('…');
    }
    out.extend(chars[s..e].iter());
    if e < n {
        out.push('…');
    }
    out
}

struct WordQuery {
    whole: Option<Regex>,
    words: Vec<String>,
    word_char_lens: Vec<usize>,
}

fn build_word_query(query: &str, words: &[String]) -> WordQuery {
    let trimmed = query.trim();
    let whole = if trimmed.is_empty() {
        None
    } else {
        RegexBuilder::new(&regex::escape(trimmed))
            .case_insensitive(true)
            .size_limit(10 * (1 << 20))
            .build()
            .ok()
    };
    let lowered: Vec<String> = words
        .iter()
        .map(|word| word.to_lowercase())
        .filter(|word| !word.is_empty())
        .collect();
    let word_char_lens = lowered.iter().map(|word| word.chars().count()).collect();
    WordQuery {
        whole,
        words: lowered,
        word_char_lens,
    }
}

#[derive(Clone)]
struct LineCandidate {
    has_query: bool,
    distinct: usize,
    order: u32,
    hit: SearchHit,
}

fn compare_line_rank(left: &LineCandidate, right: &LineCandidate) -> std::cmp::Ordering {
    if left.has_query != right.has_query {
        return if left.has_query {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        };
    }
    if left.distinct != right.distinct {
        return right.distinct.cmp(&left.distinct);
    }
    left.order.cmp(&right.order)
}

struct FileAccum {
    path: String,
    length: u32,
    counts: Vec<u32>,
    has_query: bool,
    matching_lines: u32,
    best: Vec<LineCandidate>,
}

impl FileAccum {
    fn new(path: &str, word_count: usize) -> Self {
        Self {
            path: path.to_string(),
            length: 0,
            counts: vec![0; word_count],
            has_query: false,
            matching_lines: 0,
            best: Vec::new(),
        }
    }

    fn consider(
        &mut self,
        has_query: bool,
        distinct: usize,
        order: u32,
        line_display: u32,
        text: String,
    ) {
        self.matching_lines += 1;
        if has_query {
            self.has_query = true;
        }
        let candidate = LineCandidate {
            has_query,
            distinct,
            order,
            hit: SearchHit {
                path: String::new(),
                line: line_display,
                text,
            },
        };
        if self.best.len() < TOOL_SEARCH_MAX_HITS {
            self.best.push(candidate);
            self.best.sort_by(compare_line_rank);
        } else if let Some(worst) = self.best.last()
            && compare_line_rank(&candidate, worst) == std::cmp::Ordering::Less
        {
            self.best.pop();
            self.best.push(candidate);
            self.best.sort_by(compare_line_rank);
        }
    }
}

fn line_tokens(line: &str) -> Vec<(usize, usize, String)> {
    let mut tokens = Vec::new();
    let mut start: Option<usize> = None;
    for (index, ch) in line.char_indices() {
        if ch.is_alphanumeric() {
            if start.is_none() {
                start = Some(index);
            }
        } else if let Some(at) = start.take() {
            tokens.push((at, index, line[at..index].to_lowercase()));
        }
    }
    if let Some(at) = start {
        tokens.push((at, line.len(), line[at..].to_lowercase()));
    }
    tokens
}

fn scan_word_line(
    line: &str,
    line_display: u32,
    order: u32,
    query: &WordQuery,
    acc: &mut FileAccum,
) {
    let tokens = line_tokens(line);
    acc.length += tokens.len() as u32;
    let whole_match = query
        .whole
        .as_ref()
        .and_then(|whole| whole.find(line))
        .map(|found| (found.start(), found.end()));
    let mut earliest = whole_match;
    let mut distinct_flags = vec![false; query.words.len()];
    for (start, end, token) in &tokens {
        for (index, word) in query.words.iter().enumerate() {
            let matched = if query.word_char_lens[index] >= TOOL_SEARCH_PREFIX_MIN {
                token.starts_with(word.as_str())
            } else {
                token == word
            };
            if matched {
                acc.counts[index] += 1;
                distinct_flags[index] = true;
                let range = (*start, *end);
                earliest = Some(match earliest {
                    Some(existing) if existing.0 <= range.0 => existing,
                    _ => range,
                });
            }
        }
    }
    let distinct = distinct_flags.iter().filter(|flag| **flag).count();
    let has_query = whole_match.is_some();
    if !has_query && distinct == 0 {
        return;
    }
    let range = earliest.unwrap_or((0, 0));
    let text = if line.chars().count() > TOOL_SEARCH_LINE_MAX {
        excerpt_line(line, range.0, range.1, TOOL_SEARCH_LINE_MAX)
    } else {
        line.to_string()
    };
    acc.consider(has_query, distinct, order, line_display, text);
}

fn scan_word_text(text: &str, query: &WordQuery, acc: &mut FileAccum) {
    let mut order = 0u32;
    for (index, raw) in text.split('\n').enumerate() {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        order += 1;
        scan_word_line(line, (index + 1) as u32, order, query, acc);
    }
}

fn scan_word_doc(pages: &[String], query: &WordQuery, acc: &mut FileAccum) {
    let mut order = 0u32;
    for (page_index, page) in pages.iter().enumerate() {
        for raw in page.split('\n') {
            let line = raw.strip_suffix('\r').unwrap_or(raw);
            order += 1;
            scan_word_line(line, (page_index + 1) as u32, order, query, acc);
        }
    }
}

fn search_pattern_impl(
    library_root: &Path,
    project_relative: &str,
    path: &str,
    glob: Option<&str>,
    regex: &Regex,
    cache: &Mutex<DocCache>,
    now_ms: u64,
) -> Result<ToolSearchResult, AppError> {
    let (files, capped, cloud_skips) = collect_scope_files(library_root, project_relative, path)?;
    let cloud = cloud_skips.count(glob);
    let files = filter_scope_files(files, glob);
    let DocumentScan {
        ready,
        missed_time,
        no_text,
        unreadable,
    } = classify_documents(&files, cache, now_ms)?;
    let mut hits = Vec::new();
    let mut stopped = false;
    'outer: for file in &files {
        match file.kind {
            SearchFileKind::Text => {
                let Ok(text) = std::fs::read_to_string(&file.full) else {
                    continue;
                };
                for (index, raw) in text.split('\n').enumerate() {
                    let line = raw.strip_suffix('\r').unwrap_or(raw);
                    let Some(found) = regex.find(line) else {
                        continue;
                    };
                    if hits.len() >= TOOL_SEARCH_SCAN_MAX {
                        stopped = true;
                        break 'outer;
                    }
                    hits.push(SearchHit {
                        path: file.relative.clone(),
                        line: (index + 1) as u32,
                        text: excerpt_line(line, found.start(), found.end(), TOOL_SEARCH_LINE_MAX),
                    });
                }
            }
            SearchFileKind::Doc => {
                let Some(pages) = ready.get(&file.relative) else {
                    continue;
                };
                for (page_index, page) in pages.iter().enumerate() {
                    for raw in page.split('\n') {
                        let line = raw.strip_suffix('\r').unwrap_or(raw);
                        let Some(found) = regex.find(line) else {
                            continue;
                        };
                        if hits.len() >= TOOL_SEARCH_SCAN_MAX {
                            stopped = true;
                            break 'outer;
                        }
                        hits.push(SearchHit {
                            path: file.relative.clone(),
                            line: (page_index + 1) as u32,
                            text: excerpt_line(
                                line,
                                found.start(),
                                found.end(),
                                TOOL_SEARCH_LINE_MAX,
                            ),
                        });
                    }
                }
            }
        }
    }
    Ok(ToolSearchResult {
        hits,
        stopped,
        capped,
        files: Vec::new(),
        files_searched: 0,
        total_words: 0,
        missed_time,
        no_text,
        unreadable,
        cloud,
    })
}

fn search_word_impl(
    library_root: &Path,
    request: SearchRequest<'_>,
    cache: &Mutex<DocCache>,
    now_ms: u64,
) -> Result<ToolSearchResult, AppError> {
    let SearchRequest {
        project_relative,
        path,
        query,
        glob,
        words,
        ..
    } = request;
    let words = words.unwrap_or(&[]);
    let (files, capped, cloud_skips) = collect_scope_files(library_root, project_relative, path)?;
    let cloud = cloud_skips.count(glob);
    let files = filter_scope_files(files, glob);
    let DocumentScan {
        ready,
        missed_time,
        no_text,
        unreadable,
    } = classify_documents(&files, cache, now_ms)?;
    let query = build_word_query(query, words);
    let mut accumulators = Vec::new();
    let mut files_searched = 0u32;
    let mut total_words = 0u64;
    for file in &files {
        match file.kind {
            SearchFileKind::Text => {
                let Ok(text) = std::fs::read_to_string(&file.full) else {
                    continue;
                };
                files_searched += 1;
                let mut acc = FileAccum::new(&file.relative, query.words.len());
                scan_word_text(&text, &query, &mut acc);
                total_words += acc.length as u64;
                if acc.matching_lines > 0 {
                    accumulators.push(acc);
                }
            }
            SearchFileKind::Doc => {
                let Some(pages) = ready.get(&file.relative) else {
                    continue;
                };
                files_searched += 1;
                let mut acc = FileAccum::new(&file.relative, query.words.len());
                scan_word_doc(pages, &query, &mut acc);
                total_words += acc.length as u64;
                if acc.matching_lines > 0 {
                    accumulators.push(acc);
                }
            }
        }
    }
    let total_matching: u64 = accumulators
        .iter()
        .map(|acc| acc.matching_lines as u64)
        .sum();
    let per_file_limit = if total_matching <= TOOL_SEARCH_MAX_HITS as u64 {
        TOOL_SEARCH_MAX_HITS
    } else {
        let five_a_file: u64 = accumulators
            .iter()
            .map(|acc| acc.matching_lines.min(TOOL_SEARCH_FILE_HITS as u32) as u64)
            .sum();
        if five_a_file < TOOL_SEARCH_MAX_HITS as u64 {
            TOOL_SEARCH_MAX_HITS
        } else {
            TOOL_SEARCH_FILE_HITS
        }
    };
    let mut results = Vec::new();
    for acc in accumulators {
        let FileAccum {
            path,
            length,
            counts,
            has_query,
            matching_lines,
            mut best,
        } = acc;
        let mut selected = if total_matching <= TOOL_SEARCH_MAX_HITS as u64 {
            best.sort_by_key(|candidate| candidate.order);
            best
        } else {
            best.sort_by(compare_line_rank);
            best.truncate(per_file_limit);
            best.sort_by_key(|candidate| candidate.order);
            best
        };
        let lines = selected
            .drain(..)
            .map(|candidate| SearchHit {
                path: path.clone(),
                line: candidate.hit.line,
                text: candidate.hit.text,
            })
            .collect();
        results.push(SearchFileMatch {
            path,
            length,
            counts,
            has_query,
            matching_lines,
            lines,
        });
    }
    Ok(ToolSearchResult {
        hits: Vec::new(),
        stopped: false,
        capped,
        files: results,
        files_searched,
        total_words,
        missed_time,
        no_text,
        unreadable,
        cloud,
    })
}

#[derive(Clone, Copy)]
struct SearchRequest<'a> {
    project_relative: &'a str,
    path: &'a str,
    query: &'a str,
    glob: Option<&'a str>,
    regex: bool,
    words: Option<&'a [String]>,
}

fn tool_search_impl(
    library_root: &Path,
    request: SearchRequest<'_>,
    cache: &Mutex<DocCache>,
    now_ms: u64,
) -> Result<ToolSearchResult, AppError> {
    let SearchRequest {
        project_relative,
        path,
        query,
        glob,
        regex,
        ..
    } = request;
    if regex {
        let compiled = compile_pattern(query)?;
        return search_pattern_impl(
            library_root,
            project_relative,
            path,
            glob,
            &compiled,
            cache,
            now_ms,
        );
    }
    search_word_impl(library_root, request, cache, now_ms)
}

fn tool_search_docs_pending_impl(
    library_root: &Path,
    project_relative: &str,
    path: &str,
    glob: Option<&str>,
    cache: &Mutex<DocCache>,
) -> Result<Vec<DocCandidate>, AppError> {
    let (files, _capped, _cloud) = collect_scope_files(library_root, project_relative, path)?;
    let files = filter_scope_files(files, glob);
    let mut stamps: Vec<(String, PathBuf, u64, u64)> = Vec::new();
    for file in files {
        if file.kind != SearchFileKind::Doc {
            continue;
        }
        let Ok((size, modified)) = metadata_stamp(&file.full) else {
            continue;
        };
        stamps.push((file.relative, file.full, size, modified));
    }
    let mut pending = Vec::new();
    let mut guard = lock_docs(cache)?;
    for (relative, full, size, modified) in stamps {
        if guard.current(&full, size, modified).is_none() {
            pending.push(DocCandidate {
                path: relative,
                size,
                modified,
            });
        }
    }
    Ok(pending)
}

fn reject_symlink_components(base: &Path, relative: &str) -> Result<(), AppError> {
    let mut current = base.to_path_buf();
    for part in relative.split('/') {
        if part.is_empty() {
            continue;
        }
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => return Err(AppError::BadPath),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(AppError::BadPath),
        }
    }
    Ok(())
}

fn resolve_doc_path(
    library_root: &Path,
    project_relative: &str,
    doc_path: &str,
) -> Result<(PathBuf, u64, u64), AppError> {
    if !is_tool_doc_file(doc_path) {
        return Err(AppError::BadPath);
    }
    let project = safe_path(library_root, project_relative, false)?;
    let full = if doc_path.starts_with('@') {
        let (target, record, rest) = resolve_link_target(&project, doc_path, false)?;
        let link_root = link_root_for(&record)?;
        reject_symlink_components(&link_root, &rest)?;
        target
    } else {
        reject_symlink_components(&project, doc_path)?;
        safe_path(&project, doc_path, false)?
    };
    if !full.is_file() {
        return Err(AppError::BadPath);
    }
    let (size, modified) = metadata_stamp(&full)?;
    Ok((full, size, modified))
}

fn tool_search_doc_put_impl(
    library_root: &Path,
    project_relative: &str,
    doc_path: &str,
    expected: (u64, u64),
    pages: Vec<String>,
    cache: &Mutex<DocCache>,
    now_ms: u64,
) -> Result<bool, AppError> {
    let (full, size, modified) = resolve_doc_path(library_root, project_relative, doc_path)?;
    if (size, modified) != expected {
        return Ok(false);
    }
    let mut guard = lock_docs(cache)?;
    guard.store_pages(full, size, modified, pages, now_ms);
    Ok(true)
}

fn tool_search_doc_unreadable_impl(
    library_root: &Path,
    project_relative: &str,
    doc_path: &str,
    expected: (u64, u64),
    cache: &Mutex<DocCache>,
    now_ms: u64,
) -> Result<bool, AppError> {
    let (full, size, modified) = resolve_doc_path(library_root, project_relative, doc_path)?;
    if (size, modified) != expected {
        return Ok(false);
    }
    let mut guard = lock_docs(cache)?;
    guard.store_unreadable(full, size, modified, now_ms);
    Ok(true)
}

#[tauri::command]
pub async fn tool_search_validate(query: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || compile_pattern(&query).map(|_| ()))
        .await
        .map_err(|error| AppError::Internal(format!("The pattern check failed: {error}")))?
}

#[derive(Deserialize)]
pub struct SearchOptionsInput {
    regex: Option<bool>,
    words: Option<Vec<String>>,
}

#[tauri::command]
pub async fn tool_search(
    app: tauri::AppHandle,
    state: tauri::State<'_, SearchDocsState>,
    root: String,
    path: String,
    query: String,
    glob: Option<String>,
    options: Option<SearchOptionsInput>,
) -> Result<ToolSearchResult, AppError> {
    let library_root = resolve_root(&app)?;
    let store = state.inner().clone();
    let regex = options
        .as_ref()
        .and_then(|item| item.regex)
        .unwrap_or(false);
    let words = options.and_then(|item| item.words);
    tauri::async_runtime::spawn_blocking(move || {
        let project = safe_path(&library_root, &root, false)?;
        if !path.is_empty() && !path.starts_with('@') {
            let _ = safe_path(&project, &path, false)?;
        }
        tool_search_impl(
            &library_root,
            SearchRequest {
                project_relative: &root,
                path: &path,
                query: &query,
                glob: glob.as_deref(),
                regex,
                words: words.as_deref(),
            },
            store.cache.as_ref(),
            now_millis(),
        )
    })
    .await
    .map_err(|error| AppError::Internal(format!("The search failed: {error}")))?
}

#[tauri::command]
pub async fn tool_search_docs_pending(
    app: tauri::AppHandle,
    state: tauri::State<'_, SearchDocsState>,
    root: String,
    path: String,
    glob: Option<String>,
) -> Result<Vec<DocCandidate>, AppError> {
    let library_root = resolve_root(&app)?;
    let store = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let project = safe_path(&library_root, &root, false)?;
        if !path.is_empty() && !path.starts_with('@') {
            let _ = safe_path(&project, &path, false)?;
        }
        tool_search_docs_pending_impl(
            &library_root,
            &root,
            &path,
            glob.as_deref(),
            store.cache.as_ref(),
        )
    })
    .await
    .map_err(|error| AppError::Internal(format!("The pending document search failed: {error}")))?
}

#[tauri::command]
pub async fn tool_search_doc_put(
    app: tauri::AppHandle,
    state: tauri::State<'_, SearchDocsState>,
    root: String,
    path: String,
    size: u64,
    modified: u64,
    pages: Vec<String>,
) -> Result<bool, AppError> {
    let library_root = resolve_root(&app)?;
    let store = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let project = safe_path(&library_root, &root, false)?;
        let _ = project;
        tool_search_doc_put_impl(
            &library_root,
            &root,
            &path,
            (size, modified),
            pages,
            store.cache.as_ref(),
            now_millis(),
        )
    })
    .await
    .map_err(|error| AppError::Internal(format!("Storing document text failed: {error}")))?
}

#[tauri::command]
pub async fn tool_search_doc_unreadable(
    app: tauri::AppHandle,
    state: tauri::State<'_, SearchDocsState>,
    root: String,
    path: String,
    size: u64,
    modified: u64,
) -> Result<bool, AppError> {
    let library_root = resolve_root(&app)?;
    let store = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let project = safe_path(&library_root, &root, false)?;
        let _ = project;
        tool_search_doc_unreadable_impl(
            &library_root,
            &root,
            &path,
            (size, modified),
            store.cache.as_ref(),
            now_millis(),
        )
    })
    .await
    .map_err(|error| {
        AppError::Internal(format!("Recording an unreadable document failed: {error}"))
    })?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PollRequest {
    pub path: String,
    pub fingerprint: FileFingerprint,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PollResult {
    pub path: String,
    pub changed: bool,
    pub missing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<FileFingerprint>,
}

/// Checks open paths against their last fingerprints. Metadata alone decides
/// "unchanged"; only a changed size or time hashes the bytes.
#[tauri::command]
pub async fn library_poll(
    app: tauri::AppHandle,
    items: Vec<PollRequest>,
) -> Result<Vec<PollResult>, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let mut out = Vec::with_capacity(items.len());
        for item in items {
            let target = match safe_path(&root, &item.path, true) {
                Ok(path) => path,
                Err(_) => {
                    out.push(PollResult {
                        path: item.path,
                        changed: false,
                        missing: true,
                        fingerprint: None,
                    });
                    continue;
                }
            };
            let Ok(metadata) = std::fs::metadata(&target) else {
                out.push(PollResult {
                    path: item.path,
                    changed: false,
                    missing: true,
                    fingerprint: None,
                });
                continue;
            };
            let modified_ms = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            if metadata.len() == item.fingerprint.size
                && modified_ms == item.fingerprint.modified_ms
            {
                out.push(PollResult {
                    path: item.path,
                    changed: false,
                    missing: false,
                    fingerprint: Some(item.fingerprint),
                });
                continue;
            }
            if is_cloud_placeholder(&target) {
                out.push(PollResult {
                    path: item.path,
                    changed: false,
                    missing: false,
                    fingerprint: Some(item.fingerprint),
                });
                continue;
            }
            let current = match fingerprint_of(&target) {
                Ok(fingerprint) => fingerprint,
                Err(_) => {
                    out.push(PollResult {
                        path: item.path,
                        changed: false,
                        missing: true,
                        fingerprint: None,
                    });
                    continue;
                }
            };
            out.push(PollResult {
                changed: current != item.fingerprint,
                missing: false,
                path: item.path,
                fingerprint: Some(current),
            });
        }
        Ok(out)
    })
    .await
}

#[tauri::command]
pub async fn library_root(app: tauri::AppHandle) -> Result<String, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let _ = cleanup_stale_temps(&root);
        Ok(root.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn library_list(app: tauri::AppHandle, dir: String) -> Result<Vec<Entry>, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let path = safe_path(&root, &dir, false)?;
        list_dir(&path)
    })
    .await
}

#[tauri::command]
pub async fn library_read(
    app: tauri::AppHandle,
    path: String,
    download: Option<bool>,
) -> Result<SyncRead, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let target = safe_path(&root, &path, false)?;
        read_synced_file_with(&target, download != Some(false))
    })
    .await
}

#[tauri::command]
pub async fn library_fingerprint(
    app: tauri::AppHandle,
    path: String,
) -> Result<Option<FileFingerprint>, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let target = safe_path(&root, &path, true)?;
        if !target.exists() {
            return Ok(None);
        }
        fingerprint_of(&target).map(Some)
    })
    .await
}

fn size_of_target(target: &Path) -> Result<u64, AppError> {
    std::fs::metadata(target)
        .map(|metadata| metadata.len())
        .map_err(io_error)
}

#[tauri::command]
pub async fn library_size(app: tauri::AppHandle, path: String) -> Result<u64, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let target = safe_path(&root, &path, false)?;
        size_of_target(&target)
    })
    .await
}

fn read_bytes_limited_with(
    target: &Path,
    max_bytes: u64,
    allow_download: bool,
) -> Result<Vec<u8>, AppError> {
    read_bytes_and_modified(target, allow_download, Some(max_bytes)).map(|(bytes, _)| bytes)
}

/// Raw bytes for the document views; checked against the cap before reading.
#[tauri::command]
pub async fn library_read_bytes(
    app: tauri::AppHandle,
    path: String,
    max_bytes: u64,
    download: Option<bool>,
) -> Result<tauri::ipc::Response, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let target = safe_path(&root, &path, false)?;
        let bytes = read_bytes_limited_with(&target, max_bytes, download != Some(false))?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

#[tauri::command]
pub async fn library_write(
    app: tauri::AppHandle,
    path: String,
    contents: String,
    fingerprint: Option<FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        require_item(&path)?;
        let target = safe_path(&root, &path, true)?;
        library_write_checked(&target, &contents, fingerprint.as_ref())
    })
    .await
}

fn write_library_bytes_checked(
    target: &Path,
    encoded: &str,
    fingerprint: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if name.ends_with(CHAT_SUFFIX) {
        return Err(AppError::BadPath);
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.trim())
        .map_err(|_| attachment_error("That file could not be read."))?;
    if bytes.len() > ATTACH_FILE_MAX_BYTES {
        return Err(attachment_error("This file is over 20 MB."));
    }
    write_with_fingerprint(target, &bytes, fingerprint, false)
}

#[tauri::command]
pub async fn library_put_bytes(
    app: tauri::AppHandle,
    path: String,
    base64: String,
    fingerprint: Option<FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        require_item(&path)?;
        let target = safe_path(&root, &path, true)?;
        write_library_bytes_checked(&target, &base64, fingerprint.as_ref())
    })
    .await
}

fn has_parent_component(path: &Path) -> bool {
    path.components()
        .any(|part| matches!(part, std::path::Component::ParentDir))
}

fn check_allowed_source(
    allowed_roots: &[PathBuf],
    source: &str,
) -> Result<(PathBuf, PathBuf), AppError> {
    if source.is_empty() {
        return Err(AppError::BadPath);
    }
    let raw = Path::new(source);
    if !raw.is_absolute() || has_parent_component(raw) {
        return Err(AppError::BadPath);
    }
    let canonical = raw.canonicalize().map_err(|_| AppError::BadPath)?;
    let allowed = allowed_roots.iter().any(|root| {
        root.is_absolute()
            && !has_parent_component(root)
            && root
                .canonicalize()
                .ok()
                .is_some_and(|canonical_root| canonical.starts_with(canonical_root))
    });
    if !allowed {
        return Err(AppError::BadPath);
    }
    Ok((raw.to_path_buf(), canonical))
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportScanNode {
    pub name: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<ImportScanNode>>,
}

fn scan_leaf(name: &str, kind: &str) -> ImportScanNode {
    ImportScanNode {
        name: name.to_string(),
        kind: kind.to_string(),
        size: None,
        children: None,
    }
}

fn scan_import_path(path: &Path, name: &str) -> Result<ImportScanNode, AppError> {
    if name.is_empty() || name.starts_with('.') {
        return Ok(scan_leaf(name, "other"));
    }
    let metadata = std::fs::symlink_metadata(path).map_err(io_error)?;
    let file_type = metadata.file_type();
    if file_type.is_symlink() {
        return Ok(scan_leaf(name, "symlink"));
    }
    if file_type.is_file() {
        return Ok(ImportScanNode {
            name: name.to_string(),
            kind: "file".to_string(),
            size: Some(metadata.len()),
            children: None,
        });
    }
    if !file_type.is_dir() {
        return Ok(scan_leaf(name, "other"));
    }
    let mut names = Vec::new();
    for item in std::fs::read_dir(path).map_err(io_error)? {
        let item = item.map_err(io_error)?;
        names.push(item.file_name().to_string_lossy().into_owned());
    }
    names.sort();
    let mut children = Vec::new();
    for child_name in names {
        if child_name.is_empty() || child_name.starts_with('.') {
            children.push(scan_leaf(&child_name, "other"));
            continue;
        }
        let child_path = path.join(&child_name);
        let node = scan_import_path(&child_path, &child_name)
            .unwrap_or_else(|_| scan_leaf(&child_name, "other"));
        children.push(node);
    }
    Ok(ImportScanNode {
        name: name.to_string(),
        kind: "folder".to_string(),
        size: None,
        children: Some(children),
    })
}

fn scan_import_sources(
    allowed_roots: &[PathBuf],
    roots: &[String],
) -> Result<Vec<ImportScanNode>, AppError> {
    let mut out = Vec::with_capacity(roots.len());
    for root in roots {
        let (raw, _) = check_allowed_source(allowed_roots, root)?;
        let name = raw
            .file_name()
            .map(|value| value.to_string_lossy().into_owned())
            .ok_or(AppError::BadPath)?;
        out.push(scan_import_path(&raw, &name)?);
    }
    Ok(out)
}

fn copy_import_file(source: &Path, target: &Path) -> Result<(), AppError> {
    let metadata = std::fs::metadata(source).map_err(io_error)?;
    if !metadata.is_file() {
        return Err(AppError::BadPath);
    }
    let mut input = std::fs::File::open(source).map_err(io_error)?;
    let mut output = match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(AppError::Internal("That name is taken.".to_string()));
        }
        Err(error) => return Err(io_error(error)),
    };
    std::io::copy(&mut input, &mut output).map_err(io_error)?;
    output.sync_all().map_err(io_error)
}

fn copy_import_source(
    library_root: &Path,
    allowed_roots: &[PathBuf],
    source: &str,
    dest: &str,
) -> Result<(), AppError> {
    let (_, canonical) = check_allowed_source(allowed_roots, source)?;
    require_item(dest)?;
    let target = safe_path(library_root, dest, true)?;
    copy_import_file(&canonical, &target)
}

#[tauri::command]
pub async fn library_import_scan(
    state: tauri::State<'_, ImportRoots>,
    roots: Vec<String>,
) -> Result<Vec<ImportScanNode>, AppError> {
    let allowed = state.current();
    blocking(move || scan_import_sources(&allowed, &roots)).await
}

#[tauri::command]
pub async fn library_import_copy(
    app: tauri::AppHandle,
    state: tauri::State<'_, ImportRoots>,
    source: String,
    dest: String,
) -> Result<(), AppError> {
    let allowed = state.current();
    blocking(move || {
        let root = resolve_root(&app)?;
        copy_import_source(&root, &allowed, &source, &dest)
    })
    .await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentPutPath {
    pub name: String,
    pub base64: String,
    pub sha256: String,
    pub bytes: usize,
    pub media_type: String,
    pub ext: String,
}

fn attachment_extension(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() && !extension.is_empty() => {
            extension.to_ascii_lowercase()
        }
        _ => String::new(),
    }
}

fn put_attachment_from_path(
    library_root: &Path,
    allowed_roots: &[PathBuf],
    source: &str,
) -> Result<AttachmentPutPath, AppError> {
    let (_, canonical) = check_allowed_source(allowed_roots, source)?;
    let metadata = std::fs::metadata(&canonical)
        .map_err(|_| attachment_error("That file could not be read."))?;
    if metadata.is_dir() {
        return Err(attachment_error(
            "Folders go into the project: drop them on the file list.",
        ));
    }
    if !metadata.is_file() {
        return Err(attachment_error("That file could not be read."));
    }
    let name = Path::new(source)
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "Dropped file".to_string());
    if metadata.len() > ATTACH_FILE_MAX_BYTES as u64 {
        return Err(attachment_error("This file is over 20 MB."));
    }
    let bytes =
        std::fs::read(&canonical).map_err(|_| attachment_error("That file could not be read."))?;
    let lower_ext = attachment_extension(&name);
    let put = if let Some((ext, media_type)) = sniff_image(&bytes) {
        store_attachment(library_root, &bytes, ext, media_type)?
    } else if lower_ext == "pdf" {
        if !bytes.starts_with(b"%PDF-") {
            return Err(attachment_error("Grapple can't read .pdf"));
        }
        store_attachment(library_root, &bytes, "pdf", "application/pdf")?
    } else if lower_ext == "docx" {
        store_attachment(library_root, &bytes, "docx", attachment_media_type("docx"))?
    } else if ATTACH_TEXT_EXTENSIONS
        .iter()
        .any(|extension| extension[1..] == lower_ext)
    {
        store_attachment(library_root, &bytes, "txt", "text/plain")?
    } else {
        let shown = if lower_ext.is_empty() {
            "file"
        } else {
            lower_ext.as_str()
        };
        return Err(attachment_error(&format!("Grapple can't read .{shown}")));
    };
    let base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(AttachmentPutPath {
        name,
        base64,
        sha256: put.sha256,
        bytes: put.bytes,
        media_type: put.media_type,
        ext: put.ext,
    })
}

#[tauri::command]
pub async fn attachment_put_path(
    app: tauri::AppHandle,
    state: tauri::State<'_, ImportRoots>,
    source: String,
) -> Result<AttachmentPutPath, AppError> {
    let allowed = state.current();
    blocking(move || {
        let root = resolve_root(&app)?;
        put_attachment_from_path(&root, &allowed, &source)
    })
    .await
}

#[tauri::command]
pub async fn tool_write(
    app: tauri::AppHandle,
    path: String,
    contents: String,
    fingerprint: Option<FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        require_item(&path)?;
        let target = safe_path(&root, &path, true)?;
        tool_write_file_checked(&target, &contents, fingerprint.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn library_create_folder(app: tauri::AppHandle, path: String) -> Result<(), AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        require_item(&path)?;
        let target = safe_path(&root, &path, true)?;
        create_folder(&target)
    })
    .await
}

#[tauri::command]
pub async fn library_rename(
    app: tauri::AppHandle,
    from: String,
    to: String,
) -> Result<(), AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        require_item(&from)?;
        require_item(&to)?;
        let source = safe_path(&root, &from, false)?;
        let target = safe_path(&root, &to, true)?;
        rename_entry(&source, &target)
    })
    .await
}

#[tauri::command]
pub async fn library_trash(app: tauri::AppHandle, path: String) -> Result<String, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        require_item(&path)?;
        let source = safe_path(&root, &path, false)?;
        trash_entry(&root, &source)
    })
    .await
}

#[tauri::command]
pub async fn library_untrash(
    app: tauri::AppHandle,
    trash_name: String,
    to_path: String,
) -> Result<(), AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let target = safe_path(&root, &to_path, true)?;
        untrash_entry(&root, &trash_name, &target)
    })
    .await
}

#[tauri::command]
pub async fn library_trash_list(app: tauri::AppHandle) -> Result<Vec<TrashItem>, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        trash_list(&root)
    })
    .await
}

#[tauri::command]
pub async fn library_trash_restore(
    app: tauri::AppHandle,
    trash_name: String,
) -> Result<String, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        restore_trash(&root, &trash_name)
    })
    .await
}

#[tauri::command]
pub async fn library_trash_delete(
    app: tauri::AppHandle,
    trash_name: String,
) -> Result<(), AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        trash_delete(&root, &trash_name)
    })
    .await
}

#[tauri::command]
pub async fn library_trash_empty(app: tauri::AppHandle) -> Result<(), AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        trash_empty(&root)
    })
    .await
}

#[tauri::command]
pub async fn library_trash_purge(
    app: tauri::AppHandle,
    max_age_days: u32,
) -> Result<u32, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        purge_trash(&root, max_age_days)
    })
    .await
}

#[tauri::command]
pub async fn undo_put(app: tauri::AppHandle, id: String, text: String) -> Result<(), AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        put_undo(&root, &id, &text)
    })
    .await
}

#[tauri::command]
pub async fn undo_get(app: tauri::AppHandle, id: String) -> Result<String, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        get_undo(&root, &id)
    })
    .await
}

#[tauri::command]
pub async fn library_layout_read(app: tauri::AppHandle) -> Result<SyncRead, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let path = layout_path(&root)?;
        read_synced_optional(&path)
    })
    .await
}

#[tauri::command]
pub async fn library_layout_write(
    app: tauri::AppHandle,
    contents: String,
    fingerprint: Option<FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        write_layout_checked(&root, &contents, fingerprint.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn library_desktop_read(app: tauri::AppHandle) -> Result<SyncRead, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let path = desktop_path(&root)?;
        read_synced_optional(&path)
    })
    .await
}

#[tauri::command]
pub async fn library_desktop_write(
    app: tauri::AppHandle,
    contents: String,
    fingerprint: Option<FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        write_desktop_checked(&root, &contents, fingerprint.as_ref())
    })
    .await
}

fn profiles_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join(PROFILES_FILE)
}

pub fn read_profiles_at(config_dir: &Path) -> Result<String, AppError> {
    match std::fs::read_to_string(profiles_file_path(config_dir)) {
        Ok(text) => Ok(text),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(io_error(error)),
    }
}

fn validate_profile_roots(contents: &str) -> Result<Vec<String>, AppError> {
    let value: serde_json::Value = serde_json::from_str(contents).map_err(|_| AppError::BadPath)?;
    if value.get("version").and_then(|v| v.as_u64()) != Some(1) {
        return Err(AppError::BadPath);
    }
    let profiles = value
        .get("profiles")
        .and_then(|v| v.as_array())
        .ok_or(AppError::BadPath)?;
    if profiles.is_empty() {
        return Err(AppError::BadPath);
    }
    let mut roots = Vec::new();
    for profile in profiles {
        let root = profile
            .get("root")
            .and_then(|v| v.as_str())
            .ok_or(AppError::BadPath)?;
        roots.push(root.to_string());
    }
    Ok(roots)
}

/// A path with its nearest existing ancestor canonicalized, so symlinks are
/// resolved before any folder is created.
fn canonical_candidate(path: &Path) -> Option<PathBuf> {
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = path.to_path_buf();
    for _ in 0..64 {
        if let Ok(mut canonical) = cursor.canonicalize() {
            for name in missing.iter().rev() {
                canonical.push(name);
            }
            return Some(canonical);
        }
        let name = cursor.file_name()?.to_os_string();
        missing.push(name);
        cursor = cursor.parent()?.to_path_buf();
    }
    None
}

fn check_profile_root(root: &str, home: &Path, config_dir: &Path) -> Result<(), AppError> {
    use std::path::Component;
    let path = Path::new(root);
    if root.is_empty() || !path.is_absolute() {
        return Err(AppError::BadPath);
    }
    if path
        .components()
        .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
    {
        return Err(AppError::BadPath);
    }
    if path.parent().is_none() {
        return Err(AppError::BadPath);
    }
    std::fs::create_dir_all(config_dir).map_err(|_| AppError::BadPath)?;
    let config_canon = config_dir.canonicalize().map_err(|_| AppError::BadPath)?;
    let home_canon = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
    let is_inside = |candidate: &Path| {
        candidate == home_canon
            || candidate == config_canon
            || candidate.starts_with(&config_canon)
            || candidate.parent().is_none()
    };
    let candidate = canonical_candidate(path).ok_or(AppError::BadPath)?;
    if is_inside(&candidate) {
        return Err(AppError::BadPath);
    }
    if path.exists() {
        if !path.is_dir() {
            return Err(AppError::BadPath);
        }
        let canonical = path.canonicalize().map_err(|_| AppError::BadPath)?;
        if is_inside(&canonical) {
            return Err(AppError::BadPath);
        }
        return Ok(());
    }
    std::fs::create_dir_all(path).map_err(|_| AppError::BadPath)?;
    let canonical = path.canonicalize().map_err(|_| AppError::BadPath)?;
    if is_inside(&canonical) {
        return Err(AppError::BadPath);
    }
    Ok(())
}

pub fn write_profiles_at(config_dir: &Path, home: &Path, contents: &str) -> Result<(), AppError> {
    if contents.len() > MAX_LAYOUT_BYTES {
        return Err(AppError::BadPath);
    }
    let roots = validate_profile_roots(contents)?;
    for root in &roots {
        check_profile_root(root, home, config_dir)?;
    }
    let target = profiles_file_path(config_dir);
    let tmp = config_dir.join(format!(".tmp-{}-{PROFILES_FILE}", temp_suffix()));
    write_tmp_then_rename(&tmp, &target, contents).map_err(io_error)
}

/// The one place the per-profile settings path is built, beside desktop.json.
fn settings_path(root: &Path) -> Result<PathBuf, AppError> {
    let dir = root.join(LAYOUT_DIR);
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    Ok(dir.join(SETTINGS_FILE))
}

pub fn read_settings(root: &Path) -> Result<String, AppError> {
    let path = settings_path(root)?;
    read_synced_optional(&path).map(|read| read.contents)
}

pub fn write_settings_checked(
    root: &Path,
    contents: &str,
    fingerprint: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    if contents.len() > MAX_LAYOUT_BYTES {
        return Err(AppError::BadPath);
    }
    let path = settings_path(root)?;
    write_mergeable_checked(&path, contents.as_bytes(), fingerprint)
}

pub fn write_settings(root: &Path, contents: &str) -> Result<(), AppError> {
    write_settings_checked(root, contents, None).map(|_| ())
}

/// The one place the per-profile memory file path is built, beside settings.json.
fn memory_path(root: &Path) -> Result<PathBuf, AppError> {
    let dir = root.join(LAYOUT_DIR);
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    Ok(dir.join(MEMORY_FILE))
}

pub fn read_memory(root: &Path) -> Result<String, AppError> {
    let path = memory_path(root)?;
    read_synced_optional(&path).map(|read| read.contents)
}

pub fn write_memory_checked(
    root: &Path,
    contents: &str,
    fingerprint: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    if contents.len() > MAX_LAYOUT_BYTES {
        return Err(AppError::BadPath);
    }
    let path = memory_path(root)?;
    write_with_fingerprint(&path, contents.as_bytes(), fingerprint, true)
}

pub fn write_memory(root: &Path, contents: &str) -> Result<(), AppError> {
    write_memory_checked(root, contents, None).map(|_| ())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupStatus {
    pub needed: bool,
    pub save_profiles: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupFolder {
    pub existing: bool,
    pub chats: u32,
}

fn profiles_have_entries(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|value| {
            if value.get("version").and_then(|version| version.as_u64()) != Some(1) {
                return None;
            }
            value
                .get("profiles")
                .and_then(|profiles| profiles.as_array())
                .map(|profiles| !profiles.is_empty())
        })
        .unwrap_or(false)
}

/// First launch shows setup when profiles.json is missing or holds no profiles,
/// or when GRAPPLE_SHOW_SETUP=1 asks for it on an existing library.
pub fn setup_status_from(profiles_text: Option<&str>, show_setup: bool) -> SetupStatus {
    let has_profiles = profiles_text.is_some_and(profiles_have_entries);
    if show_setup {
        return SetupStatus {
            needed: true,
            save_profiles: !has_profiles,
        };
    }
    SetupStatus {
        needed: !has_profiles,
        save_profiles: true,
    }
}

fn show_setup_env() -> bool {
    static FLAG: OnceLock<bool> = OnceLock::new();
    *FLAG.get_or_init(|| {
        std::env::var("GRAPPLE_SHOW_SETUP")
            .map(|value| value == "1")
            .unwrap_or(false)
    })
}

#[tauri::command]
pub async fn setup_status(app: tauri::AppHandle) -> Result<SetupStatus, AppError> {
    blocking(move || {
        let config_dir = app_config_dir(&app)?;
        let text = read_profiles_at(&config_dir)?;
        Ok(setup_status_from(
            if text.is_empty() { None } else { Some(&text) },
            show_setup_env(),
        ))
    })
    .await
}

const CHATS_DIR: &str = "Chats";

fn has_grapple_library(root: &Path) -> bool {
    root.join(CHATS_DIR).is_dir() || root.join(LAYOUT_DIR).is_dir()
}

fn count_chats_in(dir: &Path) -> u32 {
    let mut count = 0_u32;
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            count = count.saturating_add(count_chats_in(&path));
        } else if name.ends_with(CHAT_SUFFIX) {
            count = count.saturating_add(1);
        }
    }
    count
}

fn validate_setup_root(root: &str, home: &Path, config_dir: &Path) -> Result<PathBuf, AppError> {
    use std::path::Component;
    let path = Path::new(root);
    if root.is_empty() || !path.is_absolute() {
        return Err(AppError::BadPath);
    }
    if path
        .components()
        .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
    {
        return Err(AppError::BadPath);
    }
    if path.parent().is_none() {
        return Err(AppError::BadPath);
    }
    let config_canon = canonical_candidate(config_dir).ok_or(AppError::BadPath)?;
    let home_canon = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
    let is_inside = |candidate: &Path| {
        candidate == home_canon
            || candidate == config_canon
            || candidate.starts_with(&config_canon)
            || candidate.parent().is_none()
    };
    let candidate = canonical_candidate(path).ok_or(AppError::BadPath)?;
    if is_inside(&candidate) {
        return Err(AppError::BadPath);
    }
    if path.exists() && !path.is_dir() {
        return Err(AppError::BadPath);
    }
    if path.exists() {
        let canonical = path.canonicalize().map_err(|_| AppError::BadPath)?;
        if is_inside(&canonical) {
            return Err(AppError::BadPath);
        }
    }
    Ok(path.to_path_buf())
}

pub fn setup_check_folder_in(
    root: &str,
    home: &Path,
    config_dir: &Path,
) -> Result<SetupFolder, AppError> {
    let path = validate_setup_root(root, home, config_dir)?;
    let existing = path.is_dir() && has_grapple_library(&path);
    Ok(SetupFolder {
        existing,
        chats: if existing { count_chats_in(&path) } else { 0 },
    })
}

pub fn setup_prepare_folder_in(
    root: &str,
    home: &Path,
    config_dir: &Path,
) -> Result<SetupFolder, AppError> {
    let path = validate_setup_root(root, home, config_dir)?;
    let existing = path.is_dir() && has_grapple_library(&path);
    std::fs::create_dir_all(&path).map_err(|_| AppError::BadPath)?;
    let chats_dir = path.join(CHATS_DIR);
    std::fs::create_dir_all(&chats_dir).map_err(|_| AppError::BadPath)?;
    let probe = path.join(format!(".grapple-setup-{}", temp_suffix()));
    std::fs::create_dir(&probe).map_err(|_| AppError::BadPath)?;
    std::fs::remove_dir(&probe).map_err(|_| AppError::BadPath)?;
    Ok(SetupFolder {
        existing,
        chats: if existing { count_chats_in(&path) } else { 0 },
    })
}

#[tauri::command]
pub async fn setup_check_folder(
    app: tauri::AppHandle,
    root: String,
) -> Result<SetupFolder, AppError> {
    blocking(move || {
        let home = app.path().home_dir().map_err(|_| AppError::BadPath)?;
        let config_dir = app_config_dir(&app)?;
        setup_check_folder_in(&root, &home, &config_dir)
    })
    .await
}

#[tauri::command]
pub async fn setup_prepare_folder(
    app: tauri::AppHandle,
    root: String,
) -> Result<SetupFolder, AppError> {
    blocking(move || {
        let home = app.path().home_dir().map_err(|_| AppError::BadPath)?;
        let config_dir = app_config_dir(&app)?;
        setup_prepare_folder_in(&root, &home, &config_dir)
    })
    .await
}

#[tauri::command]
pub async fn profiles_read(app: tauri::AppHandle) -> Result<String, AppError> {
    blocking(move || {
        let config_dir = app_config_dir(&app)?;
        read_profiles_at(&config_dir)
    })
    .await
}

#[tauri::command]
pub async fn profiles_write(app: tauri::AppHandle, contents: String) -> Result<(), AppError> {
    blocking(move || {
        let config_dir = app_config_dir(&app)?;
        let home = app.path().home_dir().map_err(|_| AppError::BadPath)?;
        let old = read_profiles_at(&config_dir).unwrap_or_default();
        write_profiles_at(&config_dir, &home, &contents)?;
        if let Ok(app_data) = app.path().app_data_dir() {
            remove_drafts_for_gone_profiles_at(&drafts_dir_in(&app_data), &old, &contents);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn profile_pick_folder(
    app: tauri::AppHandle,
    suggested: String,
) -> Result<Option<String>, AppError> {
    use tauri_plugin_dialog::DialogExt;
    let mut builder = app.dialog().file();
    if let Some(parent) = Path::new(&suggested).parent()
        && !parent.as_os_str().is_empty()
        && parent.is_dir()
    {
        builder = builder.set_directory(parent);
    }
    let picked = builder.blocking_pick_folder();
    match picked {
        None => Ok(None),
        Some(file_path) => file_path
            .into_path()
            .map(|path| Some(path.to_string_lossy().into_owned()))
            .map_err(|error| AppError::Internal(format!("That folder could not be read: {error}"))),
    }
}

#[tauri::command]
pub async fn settings_read(app: tauri::AppHandle) -> Result<SyncRead, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let path = settings_path(&root)?;
        read_synced_optional(&path)
    })
    .await
}

#[tauri::command]
pub async fn settings_write(
    app: tauri::AppHandle,
    contents: String,
    fingerprint: Option<FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        write_settings_checked(&root, &contents, fingerprint.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn memory_read(app: tauri::AppHandle) -> Result<SyncRead, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let path = memory_path(&root)?;
        read_synced_optional(&path)
    })
    .await
}

#[tauri::command]
pub async fn memory_write(
    app: tauri::AppHandle,
    contents: String,
    fingerprint: Option<FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        write_memory_checked(&root, &contents, fingerprint.as_ref())
    })
    .await
}

const NOTES_SUBDIR: &str = "notes";

fn valid_note_slug(slug: &str) -> bool {
    !slug.is_empty()
        && slug.len() <= 200
        && !slug.starts_with('.')
        && slug
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn note_path(root: &Path, slug: &str) -> Result<PathBuf, AppError> {
    if !valid_note_slug(slug) {
        return Err(AppError::BadPath);
    }
    let dir = root.join(LAYOUT_DIR).join(NOTES_SUBDIR);
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    Ok(dir.join(format!("{slug}.md")))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteEntry {
    pub slug: String,
    pub text: String,
}

pub fn list_notes(root: &Path) -> Result<Vec<NoteEntry>, AppError> {
    let dir = root.join(LAYOUT_DIR).join(NOTES_SUBDIR);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for item in std::fs::read_dir(&dir).map_err(io_error)? {
        let item = item.map_err(io_error)?;
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || !name.ends_with(".md") {
            continue;
        }
        let slug = name[..name.len() - 3].to_string();
        if !valid_note_slug(&slug) {
            continue;
        }
        let full = item.path();
        if !full.is_file() {
            continue;
        }
        let text = read_file(&full)?;
        out.push(NoteEntry { slug, text });
    }
    out.sort_by(|left, right| left.slug.cmp(&right.slug));
    Ok(out)
}

pub fn read_note(root: &Path, slug: &str) -> Result<String, AppError> {
    let path = note_path(root, slug)?;
    read_file(&path)
}

pub fn write_note_checked(
    root: &Path,
    slug: &str,
    contents: &str,
    fingerprint: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    if contents.len() > MAX_LAYOUT_BYTES * 8 {
        return Err(AppError::TooLarge);
    }
    let path = note_path(root, slug)?;
    write_with_fingerprint(&path, contents.as_bytes(), fingerprint, true)
}

pub fn write_note(root: &Path, slug: &str, contents: &str) -> Result<(), AppError> {
    write_note_checked(root, slug, contents, None).map(|_| ())
}

#[tauri::command]
pub async fn notes_list(app: tauri::AppHandle) -> Result<Vec<NoteEntry>, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        list_notes(&root)
    })
    .await
}

#[tauri::command]
pub async fn notes_read(app: tauri::AppHandle, slug: String) -> Result<SyncRead, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let path = note_path(&root, &slug)?;
        read_synced_optional(&path)
    })
    .await
}

#[tauri::command]
pub async fn notes_write(
    app: tauri::AppHandle,
    slug: String,
    contents: String,
    fingerprint: Option<FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        write_note_checked(&root, &slug, &contents, fingerprint.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn notes_trash(app: tauri::AppHandle, slug: String) -> Result<String, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let path = note_path(&root, &slug)?;
        if !path.is_file() {
            return Err(AppError::Internal("No such note.".to_string()));
        }
        trash_entry(&root, &path)
    })
    .await
}

fn valid_skill_folder(folder: &str) -> bool {
    !folder.is_empty()
        && folder.len() <= 200
        && folder != "."
        && folder != ".."
        && !folder.starts_with('.')
        && !folder.contains(['/', '\\', '\0'])
        && !folder.chars().any(|ch| ch.is_control())
}

fn valid_skill_file(file: &str) -> bool {
    if file.is_empty() || file.starts_with('/') || file.contains(['\\', '\0']) {
        return false;
    }
    file.split('/')
        .all(|part| !part.is_empty() && part != "." && part != ".." && !part.starts_with('.'))
}

fn skills_dir(root: &Path) -> PathBuf {
    root.join(LAYOUT_DIR).join(SKILLS_SUBDIR)
}

/// Canonical folder path inside `<root>/.grapple/skills/`, following links and
/// refusing anything outside the skills folder.
fn skill_folder_path(root: &Path, folder: &str, allow_missing: bool) -> Result<PathBuf, AppError> {
    if !valid_skill_folder(folder) {
        return Err(AppError::BadPath);
    }
    let dir = skills_dir(root);
    if allow_missing {
        std::fs::create_dir_all(&dir).map_err(io_error)?;
    }
    let dir_canonical = dir.canonicalize().map_err(|_| AppError::NotFound)?;
    let target = dir_canonical.join(folder);
    match target.canonicalize() {
        Ok(resolved) => {
            if !resolved.starts_with(&dir_canonical) || !resolved.is_dir() {
                return Err(AppError::BadPath);
            }
            Ok(resolved)
        }
        Err(_) if allow_missing => Ok(target),
        Err(_) => Err(AppError::NotFound),
    }
}

fn skill_file_path(
    root: &Path,
    folder: &str,
    file: &str,
    allow_missing: bool,
) -> Result<PathBuf, AppError> {
    if !valid_skill_file(file) {
        return Err(AppError::BadPath);
    }
    let folder_path = skill_folder_path(root, folder, false)?;
    let target = folder_path.join(file);
    if allow_missing {
        match target.canonicalize() {
            Ok(resolved) => {
                if !resolved.starts_with(&folder_path) || !resolved.is_file() {
                    Err(AppError::BadPath)
                } else {
                    Ok(resolved)
                }
            }
            Err(_) => {
                let parent = target.parent().ok_or(AppError::BadPath)?;
                let name = target.file_name().ok_or(AppError::BadPath)?;
                let parent_canonical = parent.canonicalize().map_err(|_| AppError::BadPath)?;
                if !parent_canonical.starts_with(&folder_path) {
                    return Err(AppError::BadPath);
                }
                Ok(parent_canonical.join(name))
            }
        }
    } else {
        let resolved = target.canonicalize().map_err(|_| AppError::NotFound)?;
        if !resolved.starts_with(&folder_path) {
            return Err(AppError::BadPath);
        }
        if !resolved.is_file() {
            return Err(AppError::NotFound);
        }
        Ok(resolved)
    }
}

fn skill_other_files(root: &Path) -> Vec<String> {
    fn walk(dir: &Path, root: &Path, out: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        let mut names: Vec<String> = entries
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        for name in names {
            if name.starts_with('.') || name == "node_modules" {
                continue;
            }
            let full = dir.join(&name);
            let Ok(metadata) = std::fs::symlink_metadata(&full) else {
                continue;
            };
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                walk(&full, root, out);
            } else if metadata.is_file()
                && full != root.join(SKILL_FILE)
                && let Ok(relative) = full.strip_prefix(root)
            {
                out.push(relative.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    let mut out = Vec::new();
    walk(root, root, &mut out);
    out
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SkillEntry {
    pub folder: String,
    pub text: String,
    pub files: Vec<String>,
    #[serde(skip_serializing_if = "is_false")]
    pub cloud: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<FileFingerprint>,
}

fn request_cloud_download(path: &Path) {
    let path = path.to_path_buf();
    std::thread::spawn(move || {
        let _ = std::fs::read(&path);
    });
}

pub fn list_skills(root: &Path) -> Result<Vec<SkillEntry>, AppError> {
    let dir = skills_dir(root);
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(io_error(error)),
    };
    let mut folders: Vec<String> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| !name.starts_with('.') && valid_skill_folder(name))
        .collect();
    folders.sort();
    let mut out = Vec::new();
    for folder in folders {
        let Ok(folder_path) = skill_folder_path(root, &folder, false) else {
            continue;
        };
        let skill_md = match skill_file_path(root, &folder, SKILL_FILE, false) {
            Ok(path) => path,
            Err(_) => continue,
        };
        let mut cloud = is_cloud_placeholder(&folder_path) || is_cloud_placeholder(&skill_md);
        let mut text = String::new();
        let mut fingerprint = None;
        if cloud {
            request_cloud_download(&skill_md);
        } else {
            match read_bytes_and_modified(&skill_md, false, None) {
                Ok((bytes, modified)) => {
                    fingerprint = Some(fingerprint_from_bytes(&bytes, modified));
                    text = String::from_utf8_lossy(&bytes).into_owned();
                }
                Err(AppError::NotDownloaded) | Err(AppError::DownloadFailed) => {
                    cloud = true;
                    request_cloud_download(&skill_md);
                }
                Err(_) => continue,
            }
        }
        let files = if cloud {
            Vec::new()
        } else {
            skill_other_files(&folder_path)
        };
        out.push(SkillEntry {
            folder,
            text,
            files,
            cloud,
            fingerprint,
        });
    }
    Ok(out)
}

pub fn write_skill_checked(
    root: &Path,
    folder: &str,
    contents: &str,
    fingerprint: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    if contents.len() > MAX_LAYOUT_BYTES {
        return Err(AppError::TooLarge);
    }
    if !valid_skill_folder(folder) {
        return Err(AppError::BadPath);
    }
    let folder_path = skill_folder_path(root, folder, true)?;
    std::fs::create_dir_all(&folder_path).map_err(io_error)?;
    let target = skill_file_path(root, folder, SKILL_FILE, true)?;
    write_with_fingerprint(&target, contents.as_bytes(), fingerprint, false)
}

/// save_skill's strict write: a new skill never overwrites one that appeared,
/// and changing a skill never recreates a SKILL.md that is gone. Checked inside the file lock.
pub fn write_skill_tool_checked(
    root: &Path,
    folder: &str,
    contents: &str,
    fingerprint: Option<&FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    if contents.len() > MAX_LAYOUT_BYTES {
        return Err(AppError::TooLarge);
    }
    if !valid_skill_folder(folder) {
        return Err(AppError::BadPath);
    }
    let target = skills_dir(root).join(folder).join(SKILL_FILE);
    with_file_lock(&target, || match fingerprint {
        None => {
            let folder_path = skills_dir(root).join(folder);
            if folder_path.exists() {
                return Err(AppError::Internal(TOOL_FILE_CHANGED.to_string()));
            }
            std::fs::create_dir_all(&folder_path).map_err(io_error)?;
            write_new_file_locked(&target, contents.as_bytes())
        }
        Some(expected) => {
            let folder_path = skill_folder_path(root, folder, false)
                .map_err(|_| AppError::Internal(TOOL_FILE_CHANGED.to_string()))?;
            let target = skill_file_path(root, folder, SKILL_FILE, false)
                .map_err(|_| AppError::Internal(TOOL_FILE_CHANGED.to_string()))?;
            if !target.is_file() || !target.starts_with(&folder_path) {
                return Err(AppError::Internal(TOOL_FILE_CHANGED.to_string()));
            }
            write_with_fingerprint_unlocked(&target, contents.as_bytes(), Some(expected), false)
        }
    })
}

pub fn read_skill_file(root: &Path, folder: &str, file: &str) -> Result<String, AppError> {
    let target = skill_file_path(root, folder, file, false)?;
    let bytes = read_all_bytes(&target, true)?;
    String::from_utf8(bytes).map_err(|_| AppError::NotText)
}

pub fn trash_skill(root: &Path, folder: &str) -> Result<String, AppError> {
    let folder_path = skill_folder_path(root, folder, false)?;
    trash_entry(root, &folder_path)
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FoundSkill {
    pub folder: String,
    pub text: String,
    pub files: Vec<String>,
    #[serde(skip_serializing_if = "is_false")]
    pub cloud: bool,
    #[serde(skip)]
    pub source: PathBuf,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FoundSkillsResult {
    pub root: String,
    pub skills: Vec<FoundSkill>,
}

#[derive(Clone)]
pub struct FoundRoots {
    found: Vec<FoundSkill>,
}

impl FoundRoots {
    pub fn contains(&self, folder: &str) -> bool {
        self.found.iter().any(|item| item.folder == folder)
    }
}

#[derive(Default)]
pub struct SkillFindState {
    inner: Mutex<Option<FoundRoots>>,
}

fn read_found_skill(folder_path: &Path, folder: &str) -> Option<FoundSkill> {
    let skill_md = folder_path.join(SKILL_FILE);
    let bytes = read_all_bytes(&skill_md, true).ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let source = folder_path
        .canonicalize()
        .unwrap_or_else(|_| folder_path.to_path_buf());
    Some(FoundSkill {
        folder: folder.to_string(),
        text,
        files: skill_other_files(&source),
        cloud: false,
        source,
    })
}

pub fn find_skills_in(root: &Path, max: usize) -> Vec<FoundSkill> {
    let Ok(source_root) = root.canonicalize() else {
        return Vec::new();
    };
    if !source_root.is_dir() {
        return Vec::new();
    }
    let root_name = root
        .file_name()
        .or_else(|| source_root.file_name())
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "skill".to_string());
    if source_root.join(SKILL_FILE).is_file() {
        return read_found_skill(&source_root, &root_name)
            .into_iter()
            .collect();
    }
    let Ok(entries) = std::fs::read_dir(&source_root) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    let mut out = Vec::new();
    for name in names {
        if out.len() >= max {
            break;
        }
        if name.starts_with('.') || !valid_skill_folder(&name) {
            continue;
        }
        let path = source_root.join(&name);
        if !path.is_dir() || !path.join(SKILL_FILE).is_file() {
            continue;
        }
        if let Some(skill) = read_found_skill(&path, &name) {
            out.push(skill);
        }
    }
    out
}

pub fn remember_found(_root: &Path, found: &[FoundSkill]) -> FoundRoots {
    FoundRoots {
        found: found.to_vec(),
    }
}

fn display_home_path(path: &Path, home: &Path) -> String {
    if let Ok(home_canonical) = home.canonicalize()
        && let Ok(relative) = path.strip_prefix(&home_canonical)
    {
        if relative.as_os_str().is_empty() {
            return "~".to_string();
        }
        return format!("~/{}", relative.to_string_lossy().replace('\\', "/"));
    }
    if let Ok(relative) = path.strip_prefix(home) {
        if relative.as_os_str().is_empty() {
            return "~".to_string();
        }
        return format!("~/{}", relative.to_string_lossy().replace('\\', "/"));
    }
    path.to_string_lossy().into_owned()
}

fn copy_skill_tree(
    source: &Path,
    target: &Path,
    files: &mut usize,
    bytes: &mut u64,
) -> Result<(), AppError> {
    let entries = std::fs::read_dir(source).map_err(io_error)?;
    let mut names: Vec<String> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    for name in names {
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        let from = source.join(&name);
        let metadata = std::fs::symlink_metadata(&from).map_err(io_error)?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        let to = target.join(&name);
        if metadata.is_dir() {
            std::fs::create_dir_all(&to).map_err(io_error)?;
            copy_skill_tree(&from, &to, files, bytes)?;
        } else if metadata.is_file() {
            *files += 1;
            if *files > SKILL_COPY_MAX_FILES {
                return Err(AppError::Internal(format!(
                    "This skill has more than {SKILL_COPY_MAX_FILES} files."
                )));
            }
            let data = read_all_bytes(&from, true)?;
            *bytes = bytes.saturating_add(data.len() as u64);
            if *bytes > SKILL_COPY_MAX_BYTES {
                return Err(AppError::Internal("This skill is over 10 MB.".to_string()));
            }
            let mut file = std::fs::File::create(&to).map_err(io_error)?;
            file.write_all(&data).map_err(io_error)?;
            file.sync_all().map_err(io_error)?;
        }
    }
    Ok(())
}

pub fn copy_skill_from_source(
    root: &Path,
    source: &Path,
    dest_folder: &str,
) -> Result<(), AppError> {
    if !valid_skill_folder(dest_folder) {
        return Err(AppError::BadPath);
    }
    let source_root = source.canonicalize().map_err(|_| AppError::BadPath)?;
    if !source_root.is_dir() || !source_root.join(SKILL_FILE).is_file() {
        return Err(AppError::BadPath);
    }
    let dest_dir = skills_dir(root);
    std::fs::create_dir_all(&dest_dir).map_err(io_error)?;
    let dest_dir_canonical = dest_dir.canonicalize().map_err(|_| AppError::BadPath)?;
    let dest = dest_dir_canonical.join(dest_folder);
    let trash = trash_dir(root);
    std::fs::create_dir_all(&trash).map_err(io_error)?;
    let tmp_name = format!("skill-tmp-{}", temp_suffix());
    let tmp_dir = trash.join(&tmp_name);
    std::fs::create_dir(&tmp_dir).map_err(io_error)?;
    let mut files = 0_usize;
    let mut bytes = 0_u64;
    if let Err(error) = copy_skill_tree(&source_root, &tmp_dir, &mut files, &mut bytes) {
        let _ = trash_remove(root, &tmp_name);
        return Err(error);
    }
    if !tmp_dir.join(SKILL_FILE).is_file() {
        let _ = trash_remove(root, &tmp_name);
        return Err(AppError::Internal(
            "This skill has no SKILL.md file.".to_string(),
        ));
    }
    if dest.exists() {
        let old_trash = match trash_entry(root, &dest) {
            Ok(name) => name,
            Err(error) => {
                let _ = trash_remove(root, &tmp_name);
                return Err(error);
            }
        };
        if std::fs::rename(&tmp_dir, &dest).is_err() {
            let _ = trash_remove(root, &tmp_name);
            let _ = untrash_entry(root, &old_trash, &dest);
            return Err(AppError::Internal(
                "The skill couldn't be copied.".to_string(),
            ));
        }
    } else if std::fs::rename(&tmp_dir, &dest).is_err() {
        let _ = trash_remove(root, &tmp_name);
        return Err(AppError::Internal(
            "The skill couldn't be copied.".to_string(),
        ));
    }
    Ok(())
}

pub fn copy_found_skill(
    root: &Path,
    remembered: &FoundRoots,
    source_name: &str,
    dest_folder: &str,
) -> Result<(), AppError> {
    if !valid_skill_folder(dest_folder) || !remembered.contains(source_name) {
        return Err(AppError::BadPath);
    }
    let Some(entry) = remembered
        .found
        .iter()
        .find(|item| item.folder == source_name)
    else {
        return Err(AppError::BadPath);
    };
    copy_skill_from_source(root, &entry.source, dest_folder)
}

fn store_found_skills(state: &SkillFindState, root: &Path, found: &[FoundSkill]) {
    if let Ok(mut guard) = state.inner.lock() {
        *guard = Some(remember_found(root, found));
    }
}

#[tauri::command]
pub async fn skills_list(app: tauri::AppHandle) -> Result<Vec<SkillEntry>, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        list_skills(&root)
    })
    .await
}

#[tauri::command]
pub async fn skills_read(
    app: tauri::AppHandle,
    folder: String,
    file: String,
) -> Result<SyncRead, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        let target = skill_file_path(&root, &folder, &file, false)?;
        read_synced_file_with(&target, false)
    })
    .await
}

#[tauri::command]
pub async fn skills_write(
    app: tauri::AppHandle,
    folder: String,
    contents: String,
    fingerprint: Option<FileFingerprint>,
) -> Result<SyncWrite, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        write_skill_tool_checked(&root, &folder, &contents, fingerprint.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn skills_trash(app: tauri::AppHandle, folder: String) -> Result<String, AppError> {
    blocking(move || {
        let root = resolve_root(&app)?;
        trash_skill(&root, &folder)
    })
    .await
}

#[tauri::command]
pub async fn skills_show_in_finder(app: tauri::AppHandle, folder: String) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let app_for_root = app.clone();
    let target = blocking(move || {
        let root = resolve_root(&app_for_root)?;
        skill_folder_path(&root, &folder, false)
    })
    .await?;
    app.opener()
        .reveal_item_in_dir(&target)
        .map_err(|error| AppError::Internal(error.to_string()))
}

#[tauri::command]
pub async fn skills_find_claude(
    app: tauri::AppHandle,
    state: tauri::State<'_, SkillFindState>,
) -> Result<FoundSkillsResult, AppError> {
    let home = app.path().home_dir().map_err(|_| AppError::BadPath)?;
    let source = home.join(".claude").join("skills");
    let display = display_home_path(&source, &home);
    let source_for_scan = source.clone();
    let skills =
        blocking(move || Ok(find_skills_in(&source_for_scan, SKILL_FIND_MAX_FOLDERS))).await?;
    store_found_skills(&state, &source, &skills);
    Ok(FoundSkillsResult {
        root: display,
        skills,
    })
}

#[tauri::command]
pub async fn skills_pick_folder(
    app: tauri::AppHandle,
    state: tauri::State<'_, SkillFindState>,
) -> Result<Option<FoundSkillsResult>, AppError> {
    use tauri_plugin_dialog::DialogExt;
    let home = app.path().home_dir().map_err(|_| AppError::BadPath)?;
    let mut builder = app.dialog().file();
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    let Some(picked) = builder.blocking_pick_folder() else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| AppError::Internal("That folder could not be read.".to_string()))?;
    let display = display_home_path(&path, &home);
    let path_for_scan = path.clone();
    let skills =
        blocking(move || Ok(find_skills_in(&path_for_scan, SKILL_FIND_MAX_FOLDERS))).await?;
    store_found_skills(&state, &path, &skills);
    Ok(Some(FoundSkillsResult {
        root: display,
        skills,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCopyItem {
    source: String,
    dest: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCopyResult {
    folder: String,
    dest: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[tauri::command]
pub async fn skills_copy(
    app: tauri::AppHandle,
    state: tauri::State<'_, SkillFindState>,
    items: Vec<SkillCopyItem>,
) -> Result<Vec<SkillCopyResult>, AppError> {
    let remembered = state.inner.lock().ok().and_then(|guard| guard.clone());
    blocking(move || {
        let root = resolve_root(&app)?;
        let mut out = Vec::with_capacity(items.len());
        for item in items {
            let result = match remembered.as_ref() {
                Some(roots) => copy_found_skill(&root, roots, &item.source, &item.dest),
                None => Err(AppError::BadPath),
            };
            out.push(match result {
                Ok(()) => SkillCopyResult {
                    folder: item.source,
                    dest: item.dest,
                    ok: true,
                    error: None,
                },
                Err(error) => SkillCopyResult {
                    folder: item.source,
                    dest: item.dest,
                    ok: false,
                    error: Some(error.message()),
                },
            });
        }
        Ok(out)
    })
    .await
}

pub const MCP_CONFIG_FILE: &str = "mcp.json";
const MAX_MCP_CONFIG_BYTES: usize = 2 * 1024 * 1024;

/// `<config dir>/mcp.json`, shared by every profile and never in the library.
pub fn mcp_config_path_in(dir: &Path) -> PathBuf {
    dir.join(MCP_CONFIG_FILE)
}

/// Reads mcp.json. None means it doesn't exist; an unreadable or oversized file is an error.
pub fn read_mcp_config(app: &tauri::AppHandle) -> Result<Option<String>, AppError> {
    let dir = app_config_dir(app)?;
    read_optional_text(&mcp_config_path_in(&dir), MAX_MCP_CONFIG_BYTES)
}

/// Writes mcp.json through a temporary file in the same folder, then renames it.
pub fn write_mcp_config(app: &tauri::AppHandle, contents: &str) -> Result<(), AppError> {
    let dir = app_config_dir(app)?;
    write_mcp_config_at(&dir, contents)
}

pub fn write_mcp_config_at(dir: &Path, contents: &str) -> Result<(), AppError> {
    std::fs::create_dir_all(dir).map_err(io_error)?;
    let target = mcp_config_path_in(dir);
    let tmp = dir.join(format!(".tmp-{}-{MCP_CONFIG_FILE}", temp_suffix()));
    write_tmp_then_rename(&tmp, &target, contents).map_err(io_error)
}

fn read_optional_text(path: &Path, max: usize) -> Result<Option<String>, AppError> {
    match std::fs::metadata(path) {
        Ok(metadata) => {
            if metadata.len() as usize > max {
                return Err(AppError::TooLarge);
            }
            let bytes = std::fs::read(path).map_err(io_error)?;
            String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| AppError::NotText)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(io_error(error)),
    }
}

/// The two files other MCP apps keep on this Mac, read only when importing.
pub fn mcp_import_paths(app: &tauri::AppHandle) -> Result<(PathBuf, PathBuf), AppError> {
    let home = app.path().home_dir().map_err(|error| {
        AppError::Internal(format!("The home folder could not be found: {error}"))
    })?;
    Ok((
        home.join("Library")
            .join("Application Support")
            .join("Claude")
            .join("claude_desktop_config.json"),
        home.join(".claude.json"),
    ))
}

pub fn read_mcp_import_file(path: &Path) -> Result<Option<String>, AppError> {
    read_optional_text(path, MAX_MCP_CONFIG_BYTES)
}

/// `<app data>/drafts`, beside `whisper` and outside the library.
pub fn drafts_dir_in(app_data: &Path) -> PathBuf {
    app_data.join(DRAFTS_DIR)
}

fn drafts_app_dir(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    let app_data = app.path().app_data_dir().map_err(|error| {
        AppError::Internal(format!("The app data folder could not be found: {error}"))
    })?;
    Ok(drafts_dir_in(&app_data))
}

pub fn valid_draft_profile(profile: &str) -> bool {
    !profile.is_empty()
        && profile.len() <= 64
        && profile
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn drafts_file_name(profile: &str) -> Result<String, AppError> {
    if !valid_draft_profile(profile) {
        return Err(AppError::BadPath);
    }
    Ok(format!("{profile}.json"))
}

pub fn drafts_path_in(dir: &Path, profile: &str) -> Result<PathBuf, AppError> {
    Ok(dir.join(drafts_file_name(profile)?))
}

fn drafts_top_level_valid(text: &str) -> bool {
    match serde_json::from_str::<serde_json::Value>(text) {
        Ok(value) => {
            value.get("version").and_then(|value| value.as_u64()) == Some(1)
                && value.get("drafts").is_some_and(|value| value.is_object())
        }
        Err(_) => false,
    }
}

fn set_aside_bad_drafts(dir: &Path, profile: &str) -> Result<(), AppError> {
    let path = drafts_path_in(dir, profile)?;
    let bad_name = format!("{profile}.bad.json");
    let _ = whisper_remove_file(dir, &bad_name);
    std::fs::rename(&path, dir.join(&bad_name)).map_err(io_error)
}

pub fn read_drafts_at(dir: &Path, profile: &str) -> Result<String, AppError> {
    let path = drafts_path_in(dir, profile)?;
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(error) => return Err(io_error(error)),
    };
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(_) => {
            set_aside_bad_drafts(dir, profile)?;
            return Ok(String::new());
        }
    };
    if !drafts_top_level_valid(&text) {
        set_aside_bad_drafts(dir, profile)?;
        return Ok(String::new());
    }
    Ok(text)
}

pub fn write_drafts_at(dir: &Path, profile: &str, contents: &str) -> Result<(), AppError> {
    let path = drafts_path_in(dir, profile)?;
    if contents.len() > MAX_DRAFTS_BYTES {
        return Err(AppError::TooLarge);
    }
    std::fs::create_dir_all(dir).map_err(io_error)?;
    let tmp = dir.join(format!(".tmp-{}-{profile}.json", temp_suffix()));
    write_tmp_then_rename(&tmp, &path, contents).map_err(io_error)
}

fn draft_profile_ids(text: &str) -> Vec<String> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };
    let Some(profiles) = value.get("profiles").and_then(|item| item.as_array()) else {
        return Vec::new();
    };
    profiles
        .iter()
        .filter_map(|profile| {
            profile
                .get("id")
                .and_then(|id| id.as_str())
                .map(str::to_string)
        })
        .collect()
}

pub fn remove_profile_drafts_at(dir: &Path, profile: &str) -> Result<(), AppError> {
    if !valid_draft_profile(profile) || !dir.is_dir() {
        return Ok(());
    }
    let _ = whisper_remove_file(dir, &format!("{profile}.json"));
    let _ = whisper_remove_file(dir, &format!("{profile}.bad.json"));
    Ok(())
}

fn remove_drafts_for_gone_profiles_at(dir: &Path, old: &str, new: &str) {
    let next = draft_profile_ids(new);
    for id in draft_profile_ids(old) {
        if !next.contains(&id) {
            let _ = remove_profile_drafts_at(dir, &id);
        }
    }
}

#[tauri::command]
pub async fn drafts_read(app: tauri::AppHandle, profile: String) -> Result<String, AppError> {
    blocking(move || {
        let dir = drafts_app_dir(&app)?;
        read_drafts_at(&dir, &profile)
    })
    .await
}

#[tauri::command]
pub async fn drafts_write(
    app: tauri::AppHandle,
    profile: String,
    contents: String,
) -> Result<(), AppError> {
    blocking(move || {
        let dir = drafts_app_dir(&app)?;
        write_drafts_at(&dir, &profile, &contents)
    })
    .await
}

const WHISPER_DIR: &str = "whisper";

/// `<app data>/whisper`, the one folder that holds downloaded Whisper models and
/// their temporary download files. It is outside the user's library.
pub fn whisper_dir(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| {
            AppError::Internal(format!("The app data folder could not be found: {error}"))
        })?
        .join(WHISPER_DIR);
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    Ok(dir)
}

fn whisper_file_name(file: &str) -> Result<&str, AppError> {
    if file.is_empty()
        || file.starts_with('.')
        || file.contains('/')
        || file.contains('\\')
        || file.contains("..")
        || file.contains('\0')
    {
        return Err(AppError::BadPath);
    }
    Ok(file)
}

pub fn whisper_file_path(dir: &Path, file: &str) -> Result<PathBuf, AppError> {
    Ok(dir.join(whisper_file_name(file)?))
}

pub fn whisper_file_exists(dir: &Path, file: &str) -> Result<bool, AppError> {
    let path = whisper_file_path(dir, file)?;
    let resolved = inside_whisper(dir, &path)?;
    Ok(resolved.is_file())
}

fn inside_whisper(dir: &Path, path: &Path) -> Result<PathBuf, AppError> {
    std::fs::create_dir_all(dir).map_err(io_error)?;
    let dir_canonical = dir.canonicalize().map_err(|_| AppError::BadPath)?;
    if !path.exists() {
        let name = path.file_name().ok_or(AppError::BadPath)?;
        let parent = path.parent().ok_or(AppError::BadPath)?;
        let parent_canonical = parent.canonicalize().map_err(|_| AppError::BadPath)?;
        let candidate = parent_canonical.join(name);
        if !candidate.starts_with(&dir_canonical) {
            return Err(AppError::BadPath);
        }
        return Ok(candidate);
    }
    let resolved = path.canonicalize().map_err(|_| AppError::BadPath)?;
    if !resolved.starts_with(&dir_canonical) {
        return Err(AppError::BadPath);
    }
    Ok(resolved)
}

pub struct WhisperWriter {
    file: std::fs::File,
    dir: PathBuf,
    temp: PathBuf,
    target: PathBuf,
}

impl WhisperWriter {
    pub fn temp_path(&self) -> &Path {
        &self.temp
    }

    pub fn write_all(&mut self, bytes: &[u8]) -> Result<(), AppError> {
        self.file.write_all(bytes).map_err(io_error)
    }

    pub fn finish(self) -> Result<(), AppError> {
        self.file.sync_all().map_err(io_error)?;
        std::fs::rename(&self.temp, &self.target).map_err(io_error)
    }
}

impl Drop for WhisperWriter {
    fn drop(&mut self) {
        // A cancelled or failed download never leaves its temp file behind.
        let _ = whisper_cleanup_temp(&self.dir, &self.temp);
    }
}

pub fn whisper_create_temp(dir: &Path, file: &str) -> Result<WhisperWriter, AppError> {
    std::fs::create_dir_all(dir).map_err(io_error)?;
    let name = whisper_file_name(file)?;
    let temp = dir.join(format!(".tmp-{}-{name}", temp_suffix()));
    let target = dir.join(name);
    let handle = std::fs::File::create(&temp).map_err(io_error)?;
    Ok(WhisperWriter {
        file: handle,
        dir: dir.to_path_buf(),
        temp,
        target,
    })
}

pub fn whisper_cleanup_temp(dir: &Path, path: &Path) -> Result<(), AppError> {
    let checked = inside_whisper(dir, path)?;
    match std::fs::remove_file(&checked) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(io_error(error)),
    }
}

pub fn whisper_remove_file(dir: &Path, file: &str) -> Result<(), AppError> {
    let path = whisper_file_path(dir, file)?;
    let checked = inside_whisper(dir, &path)?;
    match std::fs::remove_file(&checked) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(io_error(error)),
    }
}

mod cloud_test_marks {
    use super::*;

    #[cfg(not(test))]
    pub(crate) fn is_dataless(_path: &Path) -> bool {
        false
    }

    #[cfg(not(test))]
    pub(crate) fn download_fails(_path: &Path) -> bool {
        false
    }

    #[cfg(test)]
    use std::collections::HashSet;

    #[cfg(test)]
    fn key(path: &Path) -> PathBuf {
        path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
    }

    #[cfg(test)]
    fn dataless() -> &'static Mutex<HashSet<PathBuf>> {
        static MARKS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
        MARKS.get_or_init(|| Mutex::new(HashSet::new()))
    }

    #[cfg(test)]
    fn failing() -> &'static Mutex<HashSet<PathBuf>> {
        static MARKS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
        MARKS.get_or_init(|| Mutex::new(HashSet::new()))
    }

    #[cfg(test)]
    pub(crate) fn is_dataless(path: &Path) -> bool {
        dataless()
            .lock()
            .map(|marks| marks.contains(&key(path)))
            .unwrap_or(false)
    }

    #[cfg(test)]
    pub(crate) fn download_fails(path: &Path) -> bool {
        failing()
            .lock()
            .map(|marks| marks.contains(&key(path)))
            .unwrap_or(false)
    }

    #[cfg(test)]
    pub(crate) fn mark_dataless(path: &Path) {
        if let Ok(mut marks) = dataless().lock() {
            marks.insert(key(path));
        }
    }

    #[cfg(test)]
    pub(crate) fn clear_dataless(path: &Path) {
        if let Ok(mut marks) = dataless().lock() {
            marks.remove(&key(path));
        }
    }

    #[cfg(test)]
    pub(crate) fn mark_download_failure(path: &Path) {
        if let Ok(mut marks) = failing().lock() {
            marks.insert(key(path));
        }
    }

    #[cfg(test)]
    pub(crate) fn clear_download_failure(path: &Path) {
        if let Ok(mut marks) = failing().lock() {
            marks.remove(&key(path));
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    fn mark_dataless(path: &Path) {
        cloud_test_marks::mark_dataless(path);
    }

    fn clear_dataless(path: &Path) {
        cloud_test_marks::clear_dataless(path);
    }

    fn fail_download_for_tests(path: &Path) {
        cloud_test_marks::mark_download_failure(path);
    }

    fn clear_download_failure_for_tests(path: &Path) {
        cloud_test_marks::clear_download_failure(path);
    }

    fn read_bytes_limited(target: &Path, max_bytes: u64) -> Result<Vec<u8>, AppError> {
        read_bytes_limited_with(target, max_bytes, true)
    }

    fn search_project(
        library_root: &Path,
        project_relative: &str,
        path: &str,
        query: &str,
        glob: Option<&str>,
    ) -> Result<ToolSearchResult, AppError> {
        let regex = compile_pattern(query)?;
        let cache = Mutex::new(DocCache::default());
        search_pattern_impl(
            library_root,
            project_relative,
            path,
            glob,
            &regex,
            &cache,
            0,
        )
    }

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "grapple-library-{name}-{}-{}",
            std::process::id(),
            temp_suffix()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp root");
        dir
    }

    fn write_raw(root: &Path, name: &str, contents: &str) {
        let path = root.join(name);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("parent");
        }
        std::fs::write(&path, contents).expect("write raw");
    }

    fn inside(root: &Path, name: &str, allow_missing: bool) -> PathBuf {
        safe_path(root, name, allow_missing).expect("safe path")
    }

    #[test]
    fn every_bad_path_shape_is_rejected() {
        let root = temp_root("bad-paths");
        for shape in [
            "..",
            "../outside",
            "folder/../../outside",
            "/etc/passwd",
            ".hidden",
            ".trash/old.grapple.json",
            "folder//chat.grapple.json",
            "folder/./chat.grapple.json",
            "folder/\0chat",
        ] {
            match safe_path(&root, shape, true) {
                Err(error) => assert_eq!(error.kind(), "bad_path", "shape {shape:?}"),
                Ok(path) => panic!("shape {shape:?} was accepted as {path:?}"),
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_empty_path_is_the_root() {
        let root = temp_root("root-path");
        assert_eq!(
            inside(&root, "", false),
            root.canonicalize().expect("canonical root")
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn library_size_reports_bytes_and_refuses_missing_or_outside_paths() {
        let root = temp_root("file-size");
        write_raw(&root, "Project/notes.md", "hello");
        let normal = safe_path(&root, "Project/notes.md", false).expect("normal path");
        assert_eq!(size_of_target(&normal).expect("size"), 5);
        let missing = safe_path(&root, "Project/missing.md", false).expect_err("missing file");
        assert_eq!(missing.kind(), "internal");
        assert_eq!(
            safe_path(&root, "../outside.md", false)
                .expect_err("outside the library")
                .kind(),
            "bad_path"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn read_bytes_returns_the_file_up_to_the_limit_and_refuses_larger() {
        let root = temp_root("read-bytes");
        write_raw(&root, "Project/notes.pdf", "hello");
        let normal = safe_path(&root, "Project/notes.pdf", false).expect("normal path");
        assert_eq!(
            read_bytes_limited(&normal, 5).expect("read at the limit"),
            b"hello"
        );
        let error = read_bytes_limited(&normal, 4).expect_err("over the limit");
        assert_eq!(error.kind(), "too_large");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn read_bytes_refuses_a_missing_file_and_a_path_outside_the_library() {
        let root = temp_root("read-bytes-errors");
        write_raw(&root, "Project/notes.pdf", "hello");
        let missing = safe_path(&root, "Project/missing.pdf", false).expect_err("missing file");
        assert_eq!(missing.kind(), "internal");
        let missing_path = root.join("Project/missing.pdf");
        assert_eq!(
            read_bytes_limited(&missing_path, 100)
                .expect_err("missing read")
                .kind(),
            "internal"
        );
        let outside = safe_path(&root, "../outside.pdf", false).expect_err("outside the library");
        assert_eq!(outside.kind(), "bad_path");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn relative_dot_paths_are_rejected_even_inside_the_root() {
        let root = temp_root("relative-dots");
        std::fs::create_dir(root.join("folder")).expect("folder");
        write_raw(&root, "x.grapple.json", "{}");

        for shape in ["folder/../x.grapple.json", "./x"] {
            let error = safe_path(&root, shape, true).expect_err("relative dot path");
            assert_eq!(error.kind(), "bad_path", "shape {shape:?}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_root_itself_is_not_an_item() {
        assert_eq!(require_item("").expect_err("the root").kind(), "bad_path");
        assert!(require_item("chat.grapple.json").is_ok());
    }

    #[test]
    fn setup_status_shows_only_when_profiles_are_missing_or_flagged() {
        let valid = r#"{"version":1,"active":"personal","profiles":[{"id":"personal","name":"Personal","avatar":"grapple_hookling","root":"/Users/me/Documents/Grapple"}]}"#;
        assert_eq!(
            setup_status_from(None, false),
            SetupStatus {
                needed: true,
                save_profiles: true
            }
        );
        assert_eq!(
            setup_status_from(Some(""), false),
            SetupStatus {
                needed: true,
                save_profiles: true
            }
        );
        assert_eq!(
            setup_status_from(Some(r#"{"version":1,"profiles":[]}"#), false),
            SetupStatus {
                needed: true,
                save_profiles: true
            }
        );
        assert_eq!(
            setup_status_from(Some(valid), false),
            SetupStatus {
                needed: false,
                save_profiles: true
            }
        );
        assert_eq!(
            setup_status_from(Some(valid), true),
            SetupStatus {
                needed: true,
                save_profiles: false
            }
        );
        assert_eq!(
            setup_status_from(None, true),
            SetupStatus {
                needed: true,
                save_profiles: true
            }
        );
        assert_eq!(
            setup_status_from(Some(r#"{"version":2,"profiles":[{"id":"x"}]}"#), false),
            SetupStatus {
                needed: true,
                save_profiles: true
            }
        );
    }

    #[test]
    fn setup_prepares_the_folder_and_counts_an_existing_library() {
        let base = temp_root("setup-folder");
        let home = base.join("home");
        let config = base.join("config");
        std::fs::create_dir_all(&home).expect("home");
        std::fs::create_dir_all(&config).expect("config");
        let root = base.join("Grapple");
        let root_text = root.to_string_lossy().into_owned();

        let checked = setup_check_folder_in(&root_text, &home, &config).expect("check");
        assert_eq!(
            checked,
            SetupFolder {
                existing: false,
                chats: 0
            }
        );
        assert!(!root.exists(), "checking must not create the folder");

        let prepared = setup_prepare_folder_in(&root_text, &home, &config).expect("prepare");
        assert_eq!(
            prepared,
            SetupFolder {
                existing: false,
                chats: 0
            }
        );
        assert!(root.join("Chats").is_dir());

        write_raw(&root, "Chats/a.grapple.json", "{}");
        write_raw(&root, "Chats/sub/b.grapple.json", "{}");
        write_raw(&root, ".trash/c.grapple.json", "{}");
        let found = setup_check_folder_in(&root_text, &home, &config).expect("check again");
        assert_eq!(
            found,
            SetupFolder {
                existing: true,
                chats: 2
            }
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn setup_refuses_a_folder_it_cannot_write_to() {
        let base = temp_root("setup-refuse");
        let home = base.join("home");
        let config = base.join("config");
        std::fs::create_dir_all(&home).expect("home");
        std::fs::create_dir_all(&config).expect("config");
        let file = base.join("not-a-folder");
        std::fs::write(&file, "x").expect("file");
        let file_text = file.to_string_lossy().into_owned();
        assert_eq!(
            setup_prepare_folder_in(&file_text, &home, &config)
                .expect_err("a file is not a folder")
                .kind(),
            "bad_path"
        );
        let home_text = home.to_string_lossy().into_owned();
        assert_eq!(
            setup_prepare_folder_in(&home_text, &home, &config)
                .expect_err("home itself is not a library")
                .kind(),
            "bad_path"
        );
        assert_eq!(
            setup_prepare_folder_in("relative/path", &home, &config)
                .expect_err("relative path")
                .kind(),
            "bad_path"
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn item_commands_refuse_the_root_and_list_may_use_it() {
        let source = include_str!("library.rs");
        let production = source.split("#[cfg(test)]").next().expect("production");

        for (name, calls) in [
            ("library_write", 1_usize),
            ("library_create_folder", 1),
            ("library_rename", 2),
            ("library_trash", 1),
        ] {
            let start = production
                .find(&format!("pub async fn {name}("))
                .expect("command");
            let rest = &production[start..];
            let end = rest.find("#[tauri::command]").unwrap_or(rest.len());
            assert_eq!(
                rest[..end].matches("require_item(").count(),
                calls,
                "{name} must refuse the root"
            );
        }

        let list = production
            .find("pub async fn library_list(")
            .expect("library_list");
        let rest = &production[list..];
        let end = rest.find("#[tauri::command]").unwrap_or(rest.len());
        assert!(
            !rest[..end].contains("require_item("),
            "library_list must still take the root itself"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_pointing_outside_the_root_is_rejected() {
        let root = temp_root("symlink-root");
        let outside = temp_root("symlink-outside");
        let secret = outside.join("secret.grapple.json");
        std::fs::write(&secret, "{}").expect("secret");
        std::os::unix::fs::symlink(&secret, root.join("link.grapple.json")).expect("symlink");

        let error = safe_path(&root, "link.grapple.json", false).expect_err("reads outside");
        assert_eq!(error.kind(), "bad_path");

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn an_atomic_write_leaves_no_temp_file_behind() {
        let root = temp_root("atomic");
        write_file(
            &inside(&root, "chat.grapple.json", true),
            "{\"grapple\":1}\n",
        )
        .expect("write");

        let entries = list_dir(&inside(&root, "", false)).expect("list");
        assert_eq!(
            entries
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            vec!["chat.grapple.json"]
        );
        for entry in std::fs::read_dir(&root).expect("read dir") {
            let name = entry.expect("entry").file_name();
            assert!(
                !name.to_string_lossy().contains(".tmp-"),
                "a temp file survived"
            );
        }
        assert_eq!(
            read_file(&inside(&root, "chat.grapple.json", false)).expect("read"),
            "{\"grapple\":1}\n"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_file_edited_in_the_file_pane_is_saved() {
        let root = temp_root("pane-save");
        for name in [
            "app.js",
            "notes.md",
            "page.html",
            "data.json",
            "Makefile.txt",
        ] {
            let target = root.join(name);
            std::fs::write(&target, "before").expect("seed");
            let read = fingerprint_of(&target).expect("fingerprint");
            let saved = library_write_checked(&target, "after", Some(&read)).expect("save");
            assert!(saved.conflict.is_none());
            assert_eq!(std::fs::read_to_string(&target).expect("read"), "after");

            std::fs::write(&target, "someone else's version").expect("outside edit");
            let clash =
                library_write_checked(&target, "mine", saved.fingerprint.as_ref()).expect("save");
            let copy = root.join(clash.conflict.expect("a copy"));
            assert_eq!(std::fs::read_to_string(&copy).expect("copy"), "mine");
            assert_eq!(
                std::fs::read_to_string(&target).expect("read"),
                "someone else's version"
            );
        }
        let chat = root.join("Odd.GRAPPLE.JSON");
        assert_eq!(
            library_write_checked(&chat, "{}", None)
                .expect_err("a chat under another spelling")
                .kind(),
            "bad_path"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_write_to_a_disallowed_extension_is_refused() {
        let root = temp_root("extension");
        let error = write_file(&inside(&root, "notes.txt", true), "hello").expect_err("refused");
        assert_eq!(error.kind(), "bad_path");
        assert!(!root.join("notes.txt").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn list_hides_dot_entries_and_labels_each_kind() {
        let root = temp_root("list");
        write_raw(&root, ".hidden", "x");
        write_raw(&root, ".trash/old.grapple.json", "x");
        write_raw(&root, "about.md", "# Notes");
        write_raw(&root, "chat.grapple.json", "{}");
        write_raw(&root, "notes.txt", "x");
        std::fs::create_dir(root.join("Project")).expect("folder");

        let entries = list_dir(&inside(&root, "", false)).expect("list");
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["Project", "about.md", "chat.grapple.json", "notes.txt"]
        );
        let kind_of = |name: &str| {
            entries
                .iter()
                .find(|entry| entry.name == name)
                .map(|entry| entry.kind.as_str())
                .unwrap_or("")
        };
        assert_eq!(kind_of("Project"), "folder");
        assert_eq!(kind_of("about.md"), "about");
        assert_eq!(kind_of("chat.grapple.json"), "chat");
        assert_eq!(kind_of("notes.txt"), "other");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn trash_moves_the_item_and_never_deletes_it() {
        let root = temp_root("trash");
        write_file(
            &inside(&root, "chat.grapple.json", true),
            "{\"grapple\":1}\n",
        )
        .expect("write");

        let trashed = trash_entry(
            &root.canonicalize().expect("canonical root"),
            &inside(&root, "chat.grapple.json", false),
        )
        .expect("trash");

        assert!(trashed.starts_with("chat.grapple.json."));
        assert!(!root.join("chat.grapple.json").exists());
        let trashed_file = root.join(TRASH_DIR).join(&trashed);
        assert_eq!(
            std::fs::read_to_string(&trashed_file).expect("read"),
            "{\"grapple\":1}\n"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn layout_uses_one_fixed_path_and_a_missing_file_is_empty() {
        let root = temp_root("layout-missing");
        assert_eq!(read_layout(&root).expect("read"), "");
        assert!(!root.join(LAYOUT_DIR).join(LAYOUT_FILE).exists());

        write_layout(&root, "{\"version\":1,\"folders\":{}}\n").expect("write");
        let fixed = root.join(".grapple").join("layout.json");
        assert_eq!(
            std::fs::read_to_string(&fixed).expect("fixed path"),
            "{\"version\":1,\"folders\":{}}\n"
        );
        assert_eq!(
            read_layout(&root).expect("read back"),
            "{\"version\":1,\"folders\":{}}\n"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_oversize_layout_is_refused() {
        let root = temp_root("layout-big");
        let contents = "x".repeat(MAX_LAYOUT_BYTES + 1);
        let error = write_layout(&root, &contents).expect_err("too large");
        assert_eq!(error.kind(), "bad_path");
        assert!(!root.join(LAYOUT_DIR).join(LAYOUT_FILE).exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn untrash_restores_only_from_the_trash_folder() {
        let root = temp_root("untrash");
        std::fs::create_dir_all(root.join(TRASH_DIR)).expect("trash dir");
        std::fs::create_dir_all(root.join("Project")).expect("project");
        write_raw(&root, ".trash/Plan.grapple.json.1-2", "{}");

        untrash_entry(
            &root,
            "Plan.grapple.json.1-2",
            &inside(&root, "Project/Plan.grapple.json", true),
        )
        .expect("restore");
        assert!(root.join("Project/Plan.grapple.json").exists());
        assert!(!root.join(TRASH_DIR).join("Plan.grapple.json.1-2").exists());

        for shape in ["../escape.grapple.json", ".hidden", "a/b", ""] {
            let error = untrash_entry(
                &root,
                shape,
                &inside(&root, "Project/from-elsewhere.grapple.json", true),
            )
            .expect_err("outside the trash");
            assert_eq!(error.kind(), "bad_path", "shape {shape:?}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn untrash_refuses_an_existing_target() {
        let root = temp_root("untrash-existing");
        std::fs::create_dir_all(root.join(TRASH_DIR)).expect("trash dir");
        write_raw(&root, ".trash/Plan.grapple.json.1-2", "old");
        write_raw(&root, "Plan.grapple.json", "current");

        let error = untrash_entry(
            &root,
            "Plan.grapple.json.1-2",
            &inside(&root, "Plan.grapple.json", true),
        )
        .expect_err("target exists");
        assert_eq!(error.kind(), "internal");
        assert_eq!(
            std::fs::read_to_string(root.join("Plan.grapple.json")).expect("current"),
            "current"
        );
        assert!(root.join(TRASH_DIR).join("Plan.grapple.json.1-2").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_refuses_to_overwrite() {
        let root = temp_root("rename");
        write_file(&inside(&root, "one.grapple.json", true), "1").expect("one");
        write_file(&inside(&root, "two.grapple.json", true), "2").expect("two");

        let error = rename_entry(
            &inside(&root, "one.grapple.json", false),
            &inside(&root, "two.grapple.json", true),
        )
        .expect_err("rename over an existing file");
        assert_eq!(error.kind(), "internal");
        assert_eq!(
            read_file(&inside(&root, "one.grapple.json", false)).expect("one"),
            "1"
        );
        assert_eq!(
            read_file(&inside(&root, "two.grapple.json", false)).expect("two"),
            "2"
        );

        rename_entry(
            &inside(&root, "one.grapple.json", false),
            &inside(&root, "three.grapple.json", true),
        )
        .expect("rename");
        assert!(!root.join("one.grapple.json").exists());
        assert_eq!(
            read_file(&inside(&root, "three.grapple.json", false)).expect("three"),
            "1"
        );
        let _ = std::fs::remove_dir_all(&root);
    }
    fn chat_root(name: &str) -> PathBuf {
        let root = temp_root(name);
        std::fs::create_dir_all(root.join("Project")).expect("project");
        write_file(
            &inside(&root, "Project/Plan.grapple.json", true),
            "{\"grapple\":1}\n",
        )
        .expect("write");
        root
    }

    fn trash_plan(root: &Path) -> String {
        trash_entry(
            &root.canonicalize().expect("canonical root"),
            &inside(root, "Project/Plan.grapple.json", false),
        )
        .expect("trash")
    }

    #[test]
    fn trash_list_shows_the_original_path() {
        let root = chat_root("trash-list");
        let name = trash_plan(&root);

        let items = trash_list(&root).expect("list");
        assert_eq!(items.len(), 1);
        let item = &items[0];
        assert_eq!(item.trash_name, name);
        assert_eq!(item.name, "Plan.grapple.json");
        assert_eq!(item.kind, "chat");
        assert_eq!(
            item.original_path.as_deref(),
            Some("Project/Plan.grapple.json")
        );
        assert!(item.trashed_at > 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn restore_goes_back_to_the_original_folder() {
        let root = chat_root("trash-restore");
        let name = trash_plan(&root);

        let restored = restore_trash(&root, &name).expect("restore");
        assert_eq!(restored, "Project/Plan.grapple.json");
        assert!(root.join("Project/Plan.grapple.json").exists());
        assert!(!trash_dir(&root).join(&name).exists());
        assert!(!read_trash_index(&root).contains_key(&name));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn restore_falls_back_to_the_root_when_the_parent_is_gone() {
        let root = chat_root("trash-restore-root");
        let name = trash_plan(&root);
        std::fs::remove_dir_all(root.join("Project")).expect("remove project");

        let restored = restore_trash(&root, &name).expect("restore");
        assert_eq!(restored, "Plan.grapple.json");
        assert!(root.join("Plan.grapple.json").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn restore_adds_a_number_when_the_name_is_taken() {
        let root = chat_root("trash-restore-clash");
        let name = trash_plan(&root);
        write_file(
            &inside(&root, "Project/Plan.grapple.json", true),
            "{\"grapple\":2}\n",
        )
        .expect("new file");

        let restored = restore_trash(&root, &name).expect("restore");
        assert_eq!(restored, "Project/Plan 2.grapple.json");
        assert_eq!(
            read_file(&inside(&root, "Project/Plan 2.grapple.json", false)).expect("restored"),
            "{\"grapple\":1}\n"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn trash_delete_removes_the_item_and_its_entry() {
        let root = chat_root("trash-delete");
        let name = trash_plan(&root);

        trash_delete(&root, &name).expect("delete forever");
        assert!(!trash_dir(&root).join(&name).exists());
        assert!(!read_trash_index(&root).contains_key(&name));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn emptying_keeps_the_index_file_and_nothing_else() {
        let root = chat_root("trash-empty");
        let first = trash_plan(&root);
        std::fs::create_dir_all(root.join("Project")).expect("project");
        write_file(
            &inside(&root, "Project/Other.grapple.json", true),
            "{\"grapple\":2}\n",
        )
        .expect("write");
        let second = trash_entry(
            &root.canonicalize().expect("canonical root"),
            &inside(&root, "Project/Other.grapple.json", false),
        )
        .expect("trash");
        assert_ne!(first, second);

        trash_empty(&root).expect("empty");
        let names: Vec<String> = std::fs::read_dir(trash_dir(&root))
            .expect("read trash")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert_eq!(names, vec![TRASH_INDEX.to_string()]);
        assert!(read_trash_index(&root).is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn purge_deletes_only_items_older_than_the_limit() {
        let root = temp_root("trash-purge");
        std::fs::create_dir_all(trash_dir(&root)).expect("trash dir");
        write_raw(&root, ".trash/old.grapple.json.1-1", "old");
        write_raw(&root, ".trash/new.grapple.json.1-2", "new");
        let now = now_millis();
        let mut index = HashMap::new();
        index.insert(
            "old.grapple.json.1-1".to_string(),
            TrashEntry {
                original_path: "old.grapple.json".to_string(),
                trashed_at: now - 31 * DAY_MS,
            },
        );
        index.insert(
            "new.grapple.json.1-2".to_string(),
            TrashEntry {
                original_path: "new.grapple.json".to_string(),
                trashed_at: now - DAY_MS,
            },
        );
        write_trash_index(&root, &index).expect("index");

        let deleted = purge_trash(&root, 30).expect("purge");
        assert_eq!(deleted, 1);
        assert!(!trash_dir(&root).join("old.grapple.json.1-1").exists());
        assert!(trash_dir(&root).join("new.grapple.json.1-2").exists());
        let left = read_trash_index(&root);
        assert!(!left.contains_key("old.grapple.json.1-1"));
        assert!(left.contains_key("new.grapple.json.1-2"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn trash_names_cannot_leave_the_trash_folder() {
        let root = temp_root("trash-names");
        let outside = temp_root("trash-names-outside");
        std::fs::create_dir_all(trash_dir(&root)).expect("trash dir");
        std::fs::write(outside.join("secret"), "x").expect("secret");
        std::os::unix::fs::symlink(outside.join("secret"), trash_dir(&root).join("link"))
            .expect("symlink");
        write_raw(&root, ".trash/real.grapple.json.1-1", "x");

        for name in ["../escape", "a/b", "..", "link"] {
            assert_eq!(
                trash_delete(&root, name).expect_err("outside").kind(),
                "bad_path",
                "name {name:?}"
            );
        }
        assert_eq!(
            restore_trash(&root, ".hidden").expect_err("hidden").kind(),
            "bad_path"
        );
        assert!(root.join(".trash/real.grapple.json.1-1").exists());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn a_broken_index_does_not_break_the_list() {
        let root = temp_root("trash-broken-index");
        std::fs::create_dir_all(trash_dir(&root)).expect("trash dir");
        write_raw(&root, ".trash/index.json", "{ not json");
        write_raw(&root, ".trash/Plan.grapple.json.1-1", "{}");

        let items = trash_list(&root).expect("list");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].name, "Plan.grapple.json");
        assert_eq!(items[0].original_path, None);
        assert!(items[0].trashed_at > 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn desktop_json_uses_one_fixed_path_and_a_missing_file_is_empty() {
        let root = temp_root("desktop-missing");
        assert_eq!(read_desktop(&root).expect("read"), "");
        assert!(!root.join(".grapple").join("desktop.json").exists());

        let text = "{\"version\":1,\"pins\":[{\"path\":\"Chats\",\"x\":0,\"y\":0}],\"boxes\":[]}\n";
        write_desktop(&root, text).expect("write");
        assert_eq!(
            std::fs::read_to_string(root.join(".grapple").join("desktop.json"))
                .expect("fixed path"),
            text
        );
        assert_eq!(read_desktop(&root).expect("read back"), text);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_oversize_desktop_is_refused() {
        let root = temp_root("desktop-big");
        let contents = "x".repeat(MAX_LAYOUT_BYTES + 1);
        assert_eq!(
            write_desktop(&root, &contents)
                .expect_err("too large")
                .kind(),
            "bad_path"
        );
        assert!(!root.join(".grapple").join("desktop.json").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    fn profiles_text(root: &str) -> String {
        serde_json::json!({
            "version": 1,
            "active": "p1",
            "profiles": [{ "id": "p1", "name": "Personal", "avatar": "grapple_hookling", "root": root }]
        })
        .to_string()
    }

    #[test]
    fn profiles_missing_is_empty_and_a_round_trip_is_atomic() {
        let dir = temp_root("profiles");
        let config = dir.join("config");
        let home = dir.join("home");
        std::fs::create_dir_all(&home).expect("home");
        assert_eq!(read_profiles_at(&config).expect("missing"), "");

        let root = dir.join("Grapple");
        let text = profiles_text(root.to_str().expect("root"));
        write_profiles_at(&config, &home, &text).expect("write");
        assert_eq!(read_profiles_at(&config).expect("read"), text);
        assert!(root.is_dir());
        for entry in std::fs::read_dir(&config).expect("config entries") {
            let name = entry.expect("entry").file_name();
            assert!(!name.to_string_lossy().contains(".tmp-"));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn profiles_write_refuses_every_bad_root_without_naming_the_path() {
        let dir = temp_root("profiles-bad");
        let config = dir.join("config");
        let home = dir.join("home");
        std::fs::create_dir_all(&home).expect("home");
        let file = dir.join("not-a-folder");
        std::fs::write(&file, "x").expect("file");
        let under_file = file.join("child");
        let inside_config = config.join("nested");
        let cases = vec![
            "relative/path".to_string(),
            "/".to_string(),
            home.to_string_lossy().into_owned(),
            inside_config.to_string_lossy().into_owned(),
            file.to_string_lossy().into_owned(),
            under_file.to_string_lossy().into_owned(),
        ];
        for root in cases {
            let text = profiles_text(&root);
            let error = write_profiles_at(&config, &home, &text).expect_err("refused root");
            assert_eq!(error.kind(), "bad_path", "root {root}");
            assert!(!error.message().contains(&root), "path leaked in message");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_root_reads_the_active_profile_or_falls_back() {
        let dir = temp_root("resolve-root");
        let default = dir.join("Documents").join("Grapple");
        let custom = dir.join("Elsewhere").join("Work");
        assert_eq!(active_root_from_text(None, &default), default);
        assert_eq!(active_root_from_text(Some("{not json"), &default), default);
        let text = profiles_text(custom.to_str().expect("custom"));
        assert_eq!(active_root_from_text(Some(&text), &default), custom);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_missing_is_empty_and_it_round_trips_atomically() {
        let root = temp_root("settings");
        assert_eq!(read_settings(&root).expect("missing"), "");
        let text = "{\"version\":1,\"values\":{\"appearance\":\"dark\"}}\n";
        write_settings(&root, text).expect("write");
        assert_eq!(read_settings(&root).expect("read"), text);
        assert_eq!(
            std::fs::read_to_string(root.join(".grapple").join("settings.json")).expect("path"),
            text
        );
        let big = "x".repeat(MAX_LAYOUT_BYTES + 1);
        assert_eq!(
            write_settings(&root, &big).expect_err("too big").kind(),
            "bad_path"
        );
        for entry in std::fs::read_dir(root.join(".grapple")).expect("entries") {
            let name = entry.expect("entry").file_name();
            assert!(!name.to_string_lossy().contains(".tmp-"));
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn memory_missing_is_empty_and_it_round_trips_atomically() {
        let root = temp_root("memory");
        assert_eq!(read_memory(&root).expect("missing"), "");
        assert!(!root.join(".grapple").join("memory.md").exists());
        let text = "# Memory\n\n- I write in American English.\n";
        write_memory(&root, text).expect("write");
        assert_eq!(read_memory(&root).expect("read"), text);
        assert_eq!(
            std::fs::read_to_string(root.join(".grapple").join("memory.md")).expect("path"),
            text
        );
        let big = "x".repeat(MAX_LAYOUT_BYTES + 1);
        assert_eq!(
            write_memory(&root, &big).expect_err("too big").kind(),
            "bad_path"
        );
        for entry in std::fs::read_dir(root.join(".grapple")).expect("entries") {
            let name = entry.expect("entry").file_name();
            assert!(!name.to_string_lossy().contains(".tmp-"));
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn notes_round_trip_under_dot_grapple_and_refuse_bad_slugs() {
        let root = temp_root("notes");
        assert_eq!(list_notes(&root).expect("missing").len(), 0);
        let first = "---\ntitle: Survey methodology decisions\nkeywords: survey, sampling\nupdated: 2026-12-21\n---\nUse a stratified sample.\n";
        write_note(&root, "survey-methodology-decisions", first).expect("write");
        let second = "Plain body.\n";
        write_note(&root, "a-second-note", second).expect("write");
        assert_eq!(
            std::fs::read_to_string(root.join(".grapple/notes/survey-methodology-decisions.md"))
                .expect("path"),
            first
        );
        assert_eq!(
            read_note(&root, "survey-methodology-decisions").expect("read"),
            first
        );
        let listed = list_notes(&root).expect("list");
        assert_eq!(
            listed
                .iter()
                .map(|entry| entry.slug.as_str())
                .collect::<Vec<_>>(),
            vec!["a-second-note", "survey-methodology-decisions"]
        );
        assert_eq!(listed[1].text, first);
        for bad in ["", "../escape", "a/b", ".hidden", "ok name"] {
            assert_eq!(
                write_note(&root, bad, "x").expect_err("bad slug").kind(),
                "bad_path",
                "{bad}"
            );
            assert_eq!(
                read_note(&root, bad).expect_err("bad slug").kind(),
                "bad_path",
                "{bad}"
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    fn b64(bytes: &[u8]) -> String {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    fn a_png() -> Vec<u8> {
        let mut bytes = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        bytes.extend_from_slice(&[1, 2, 3, 4]);
        bytes
    }

    #[test]
    fn attachment_put_hashes_the_bytes_and_stores_under_dot_grapple() {
        let root = temp_root("attach-put");
        let bytes = a_png();
        let put = put_attachment(&root, &b64(&bytes)).expect("put");
        assert_eq!(
            put.sha256,
            "4353a1de7e0dcc4e87350e22d5c9ee9f3e70e8ce9c31533ec991bee8870c4814"
        );
        assert_eq!(put.bytes, 12);
        assert_eq!(put.media_type, "image/png");
        assert_eq!(put.ext, "png");
        let stored = root
            .join(".grapple")
            .join("attachments")
            .join(format!("{}.png", put.sha256));
        assert!(stored.exists());
        assert_eq!(std::fs::read(&stored).expect("stored bytes"), bytes);
        assert_eq!(
            get_attachment(&root, &put.sha256, "png").expect("get"),
            b64(&bytes)
        );
        for entry in std::fs::read_dir(root.join(".grapple/attachments")).expect("entries") {
            let name = entry.expect("entry").file_name();
            assert!(!name.to_string_lossy().contains(".tmp-"));
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn attachment_put_recognises_all_four_formats() {
        let root = temp_root("attach-formats");
        let cases: Vec<(Vec<u8>, &str, &str)> = vec![
            (a_png(), "image/png", "png"),
            (vec![0xff, 0xd8, 0xff, 0xe0, 0x00], "image/jpeg", "jpg"),
            (b"GIF89a\x01\x00\x01\x00".to_vec(), "image/gif", "gif"),
            (
                b"RIFF\x10\x00\x00\x00WEBPVP8X\x00\x00\x00\x00".to_vec(),
                "image/webp",
                "webp",
            ),
        ];
        for (bytes, media_type, ext) in cases {
            let put = put_attachment(&root, &b64(&bytes)).expect("put");
            assert_eq!(put.media_type, media_type);
            assert_eq!(put.ext, ext);
            assert_eq!(
                get_attachment(&root, &put.sha256, ext).expect("get"),
                b64(&bytes)
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn attachment_get_rejects_every_bad_sha_and_extension_shape() {
        let root = temp_root("attach-bad-names");
        let good = "a".repeat(64);
        for sha in [
            String::new(),
            "a".repeat(63),
            "a".repeat(65),
            "A".repeat(64),
            format!("{}g", "a".repeat(63)),
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/".to_string(),
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string(),
            "../".repeat(21) + "a",
        ] {
            let error = get_attachment(&root, &sha, "png").expect_err("bad sha");
            assert_eq!(error.kind(), "bad_attachment", "sha {sha:?}");
            let error = get_attachment(&root, &good, &sha).expect_err("bad ext");
            assert_eq!(error.kind(), "bad_attachment", "ext {sha:?}");
        }
        for ext in [
            "jpeg", "PNG", "svg", "", "../png", "png/..", "zip", "../txt", "txt/..",
        ] {
            let error = get_attachment(&root, &good, ext).expect_err("bad ext");
            assert_eq!(error.kind(), "bad_attachment", "ext {ext:?}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn attachment_put_and_get_accept_pdf_docx_and_txt() {
        let root = temp_root("attach-files");
        let cases: Vec<(Vec<u8>, &str, &str)> = vec![
            (b"%PDF-1.4\npage one".to_vec(), "pdf", "application/pdf"),
            (
                b"PK\x03\x04not-really-a-docx".to_vec(),
                "docx",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ),
            (b"name,grade\nAda,A\n".to_vec(), "txt", "text/plain"),
        ];
        for (bytes, ext, media_type) in cases {
            let put = put_attachment_file(&root, &b64(&bytes), ext).expect("put");
            assert_eq!(put.ext, ext);
            assert_eq!(put.media_type, media_type);
            assert_eq!(put.bytes, bytes.len());
            assert_eq!(
                get_attachment(&root, &put.sha256, ext).expect("get"),
                b64(&bytes)
            );
            let stored = root
                .join(".grapple")
                .join("attachments")
                .join(format!("{}.{ext}", put.sha256));
            assert_eq!(std::fs::read(&stored).expect("stored"), bytes);
        }
        for bad in ["../pdf", "pdf/..", "zip", "PNG", ""] {
            let error = put_attachment_file(&root, &b64(b"x"), bad).expect_err("bad ext");
            assert_eq!(error.kind(), "bad_attachment", "ext {bad:?}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    fn put_library_bytes_for_test(root: &Path, path: &str, encoded: &str) -> Result<(), AppError> {
        require_item(path)?;
        let target = safe_path(root, path, true)?;
        write_library_bytes_checked(&target, encoded, None).map(|_| ())
    }

    fn link_read_text(project: &Path, raw: &str) -> Result<String, AppError> {
        let (target, _, _) = resolve_link_target(project, raw, false)?;
        if target.is_dir() {
            return Err(AppError::BadPath);
        }
        read_file(&target)
    }

    fn link_write_text(project: &Path, raw: &str, contents: &str) -> Result<(), AppError> {
        let (target, record, _) = resolve_link_target(project, raw, true)?;
        if record.mode != "edit" {
            return Err(AppError::Internal(LINK_READ_ONLY.to_string()));
        }
        if target.is_dir() {
            return Err(AppError::BadPath);
        }
        tool_write_file(&target, contents)
    }

    #[test]
    fn library_put_bytes_writes_inside_the_root_and_refuses_bad_paths() {
        let root = temp_root("put-bytes");
        std::fs::create_dir_all(root.join("Project")).expect("project");
        let bytes = b"%PDF-1.7\nhello";
        put_library_bytes_for_test(&root, "Project/notes.pdf", &b64(bytes)).expect("put bytes");
        assert_eq!(
            std::fs::read(root.join("Project").join("notes.pdf")).expect("read"),
            bytes
        );
        for bad in [
            "",
            "../outside.pdf",
            "Project/../outside.pdf",
            "/tmp/outside.pdf",
            ".grapple/secret.txt",
            "Project/.hidden.txt",
            "Project/chat.grapple.json",
        ] {
            let error = put_library_bytes_for_test(&root, bad, &b64(bytes)).expect_err("bad path");
            assert_eq!(error.kind(), "bad_path", "path {bad:?}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn library_put_bytes_writes_a_docx_document() {
        let root = temp_root("put-bytes-docx");
        std::fs::create_dir_all(root.join("Thesis")).expect("thesis");
        let bytes = b"PK\x03\x04study-guide-docx";
        put_library_bytes_for_test(&root, "Thesis/study-guide.docx", &b64(bytes))
            .expect("put docx");
        assert_eq!(
            std::fs::read(root.join("Thesis").join("study-guide.docx")).expect("read"),
            bytes
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn library_put_bytes_has_the_20_mb_cap() {
        let root = temp_root("put-bytes-cap");
        std::fs::create_dir_all(root.join("Project")).expect("project");
        let big = vec![b'a'; ATTACH_FILE_MAX_BYTES + 1];
        let error =
            put_library_bytes_for_test(&root, "Project/big.txt", &b64(&big)).expect_err("too big");
        assert_eq!(error.kind(), "bad_attachment");
        assert_eq!(error.message(), "This file is over 20 MB.");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn library_import_scan_lists_the_tree_and_flags_symlinks() {
        let base = temp_root("import-scan");
        let dropped = base.join("Dropped");
        let outside = temp_root("import-scan-outside");
        std::fs::create_dir_all(dropped.join("sub")).expect("dropped tree");
        std::fs::write(dropped.join("a.txt"), b"hello").expect("file");
        std::fs::write(dropped.join("sub").join("b.md"), b"world").expect("nested file");
        std::fs::write(dropped.join(".hidden"), b"secret").expect("hidden file");
        let secret = outside.join("secret.txt");
        std::fs::write(&secret, b"outside").expect("outside file");
        std::os::unix::fs::symlink(&secret, dropped.join("link.txt")).expect("symlink");

        let allowed = vec![dropped.clone()];
        let root_text = dropped.to_string_lossy().into_owned();
        let nodes = scan_import_sources(&allowed, &[root_text]).expect("scan");
        assert_eq!(nodes.len(), 1);
        let node = &nodes[0];
        assert_eq!(node.name, "Dropped");
        assert_eq!(node.kind, "folder");
        let children = node.children.as_ref().expect("children");
        let names: Vec<&str> = children.iter().map(|child| child.name.as_str()).collect();
        assert_eq!(names, vec![".hidden", "a.txt", "link.txt", "sub"]);
        assert_eq!(children[0].kind, "other");
        assert_eq!(children[1].kind, "file");
        assert_eq!(children[1].size, Some(5));
        assert_eq!(children[2].kind, "symlink");
        assert_eq!(children[2].children, None);
        let sub = &children[3];
        assert_eq!(sub.kind, "folder");
        assert_eq!(
            sub.children
                .as_ref()
                .and_then(|items| items.first())
                .map(|child| (child.name.as_str(), child.kind.as_str())),
            Some(("b.md", "file"))
        );
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn library_import_copy_copies_only_from_allowed_roots_and_never_overwrites() {
        let base = temp_root("import-copy");
        let allowed = base.join("Allowed");
        let outside = temp_root("import-copy-outside");
        let library = temp_root("import-copy-library");
        std::fs::create_dir_all(&allowed).expect("allowed");
        std::fs::create_dir_all(library.join("Project")).expect("project");
        let source = allowed.join("source.txt");
        std::fs::write(&source, b"new bytes").expect("source");
        let outside_file = outside.join("secret.txt");
        std::fs::write(&outside_file, b"outside").expect("outside");
        let existing = library.join("Project").join("existing.txt");
        std::fs::write(&existing, b"old").expect("existing");
        let allowed_roots = vec![allowed.clone()];

        copy_import_source(
            &library,
            &allowed_roots,
            &source.to_string_lossy(),
            "Project/copy.txt",
        )
        .expect("copy");
        assert_eq!(
            std::fs::read(library.join("Project").join("copy.txt")).expect("copied"),
            b"new bytes"
        );

        let outside_error = copy_import_source(
            &library,
            &allowed_roots,
            &outside_file.to_string_lossy(),
            "Project/outside.txt",
        )
        .expect_err("outside root");
        assert_eq!(outside_error.kind(), "bad_path");
        assert!(!library.join("Project").join("outside.txt").exists());

        let dotdot = format!("{}/../{}", allowed.display(), "source.txt");
        let dotdot_error =
            copy_import_source(&library, &allowed_roots, &dotdot, "Project/dotdot.txt")
                .expect_err("parent component");
        assert_eq!(dotdot_error.kind(), "bad_path");

        let existing_error = copy_import_source(
            &library,
            &allowed_roots,
            &source.to_string_lossy(),
            "Project/existing.txt",
        )
        .expect_err("existing destination");
        assert_eq!(existing_error.message(), "That name is taken.");
        assert_eq!(std::fs::read(&existing).expect("unchanged"), b"old");
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(&outside);
        let _ = std::fs::remove_dir_all(&library);
    }

    #[test]
    fn library_import_roots_are_forgotten_after_ten_minutes() {
        let state = ImportRoots::default();
        let sample = vec![PathBuf::from("/tmp/grapple-sample")];
        state.record(sample.clone());
        assert_eq!(state.current(), sample);
        state.clear();
        assert!(state.current().is_empty());
        let now = SystemTime::now();
        assert!(!roots_expired(
            now,
            now + std::time::Duration::from_secs(600)
        ));
        assert!(roots_expired(
            now,
            now + std::time::Duration::from_secs(601)
        ));
    }

    #[test]
    fn attachment_put_path_checks_allowed_roots_and_kinds() {
        let base = temp_root("attach-path");
        let allowed = base.join("Allowed");
        let library = temp_root("attach-path-library");
        let outside = temp_root("attach-path-outside");
        std::fs::create_dir_all(allowed.join("Folder")).expect("allowed");
        std::fs::write(allowed.join("notes.txt"), b"hello path").expect("notes");
        let outside_file = outside.join("outside.txt");
        std::fs::write(&outside_file, b"outside").expect("outside");
        let allowed_roots = vec![allowed.clone()];

        let put = put_attachment_from_path(
            &library,
            &allowed_roots,
            &allowed.join("notes.txt").to_string_lossy(),
        )
        .expect("put path");
        assert_eq!(put.name, "notes.txt");
        assert_eq!(put.ext, "txt");
        assert_eq!(put.media_type, "text/plain");
        assert_eq!(put.bytes, 10);
        assert_eq!(
            get_attachment(&library, &put.sha256, "txt").expect("stored"),
            b64(b"hello path")
        );
        assert_eq!(
            put_attachment_from_path(
                &library,
                &allowed_roots,
                &allowed.join("Folder").to_string_lossy()
            )
            .expect_err("folder")
            .message(),
            "Folders go into the project: drop them on the file list."
        );
        assert_eq!(
            put_attachment_from_path(&library, &allowed_roots, &outside_file.to_string_lossy())
                .expect_err("outside")
                .kind(),
            "bad_path"
        );
        std::fs::write(allowed.join("archive.zip"), b"PK").expect("zip");
        assert_eq!(
            put_attachment_from_path(
                &library,
                &allowed_roots,
                &allowed.join("archive.zip").to_string_lossy()
            )
            .expect_err("unsupported")
            .message(),
            "Grapple can't read .zip"
        );
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(&library);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn attachment_file_put_has_the_20_mb_cap() {
        let root = temp_root("attach-file-cap");
        let mut big = vec![b'a'; ATTACH_FILE_MAX_BYTES + 1];
        let error = put_attachment_file(&root, &b64(&big), "txt").expect_err("too large");
        assert_eq!(error.kind(), "bad_attachment");
        assert_eq!(error.message(), "This file is over 20 MB.");
        big.clear();
        assert_eq!(ATTACH_FILE_MAX_BYTES, 20 * 1024 * 1024);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn attachment_pick_reports_library_path_only_inside_the_root() {
        let root = temp_root("attach-pick");
        let outside = temp_root("attach-pick-outside");
        std::fs::create_dir_all(root.join("Project")).expect("project");
        let inside = root.join("Project").join("notes.txt");
        std::fs::write(&inside, b"hello").expect("inside file");
        let outside_file = outside.join("outside.txt");
        std::fs::write(&outside_file, b"nope").expect("outside file");

        let picked = picked_attachment(&root, &inside).expect("inside");
        assert_eq!(picked.name, "notes.txt");
        assert_eq!(picked.library_path.as_deref(), Some("Project/notes.txt"));
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(&picked.base64)
                .expect("base64"),
            b"hello"
        );
        let picked_out = picked_attachment(&root, &outside_file).expect("outside");
        assert_eq!(picked_out.library_path, None);

        let error = picked_attachment(&root, &root.join("missing.txt")).expect_err("missing");
        assert_eq!(error, "That file could not be read.");
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn attach_text_extensions_match_the_typescript_config() {
        let config = include_str!("../../src/core/config.ts");
        let start = config
            .find("export const ATTACH_TEXT_EXTENSIONS = [")
            .expect("config list");
        let rest = &config[start..];
        let end = rest.find("] as const").expect("config list end");
        let mut parsed = Vec::new();
        let mut lines = rest[..end].lines();
        lines.next();
        for line in lines {
            let line = line.trim().trim_end_matches(',');
            if line.starts_with('"') && line.ends_with('"') {
                parsed.push(line[1..line.len() - 1].to_string());
            }
        }
        assert_eq!(
            parsed,
            ATTACH_TEXT_EXTENSIONS
                .iter()
                .map(|value| value.to_string())
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn attachment_put_refuses_a_non_image_and_an_oversize_image() {
        let root = temp_root("attach-refuse");
        let error = put_attachment(&root, &b64(b"not an image")).expect_err("non-image");
        assert_eq!(error.kind(), "bad_attachment");

        let mut big = a_png();
        big.resize(ATTACH_IMAGE_MAX_BYTES + 1, 0);
        let error = put_attachment(&root, &b64(&big)).expect_err("too large");
        assert_eq!(error.kind(), "bad_attachment");
        assert_eq!(error.message(), "This image is over 20 MB.");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_second_put_of_the_same_bytes_does_not_rewrite_the_file() {
        let root = temp_root("attach-dedupe");
        let bytes = a_png();
        let put = put_attachment(&root, &b64(&bytes)).expect("first put");
        let stored = root
            .join(".grapple")
            .join("attachments")
            .join(format!("{}.png", put.sha256));
        std::fs::write(&stored, b"sentinel").expect("marker");
        let again = put_attachment(&root, &b64(&bytes)).expect("second put");
        assert_eq!(again.sha256, put.sha256);
        assert_eq!(std::fs::read(&stored).expect("still sentinel"), b"sentinel");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn attachment_max_size_matches_the_config_constant() {
        assert_eq!(ATTACH_IMAGE_MAX_BYTES, 20 * 1024 * 1024);
    }

    #[test]
    fn undo_ids_must_be_32_lowercase_hex_characters() {
        let root = temp_root("undo-id");
        let good = "a".repeat(32);
        assert!(undo_path(&root, &good).is_ok());
        for bad in [
            String::new(),
            "a".repeat(31),
            "a".repeat(33),
            "A".repeat(32),
            format!("{}g", "a".repeat(31)),
            "../".repeat(11),
            format!("{}/", "a".repeat(32)),
        ] {
            assert_eq!(
                undo_path(&root, &bad).expect_err("bad undo id").kind(),
                "bad_path",
                "id {bad:?}"
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn undo_put_and_get_round_trip_under_dot_grapple() {
        let root = temp_root("undo-round-trip");
        let id = "0123456789abcdef0123456789abcdef";
        assert_eq!(get_undo(&root, id).expect_err("missing").kind(), "internal");
        put_undo(&root, id, "previous text\n").expect("put");
        let stored = root.join(".grapple/undo").join(format!("{id}.txt"));
        assert_eq!(
            std::fs::read_to_string(&stored).expect("stored"),
            "previous text\n"
        );
        assert_eq!(get_undo(&root, id).expect("get"), "previous text\n");
        for entry in std::fs::read_dir(root.join(".grapple/undo")).expect("entries") {
            let name = entry.expect("entry").file_name();
            assert!(!name.to_string_lossy().contains(".tmp-"));
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn tool_text_extensions_match_the_typescript_config() {
        let config = include_str!("../../src/core/config.ts");
        let start = config
            .find("export const TOOL_TEXT_EXTENSIONS = [")
            .expect("config list");
        let rest = &config[start..];
        let end = rest.find("] as const").expect("config list end");
        let mut parsed = Vec::new();
        let mut lines = rest[..end].lines();
        lines.next();
        for line in lines {
            let line = line.trim().trim_end_matches(',');
            if line.starts_with('"') && line.ends_with('"') {
                parsed.push(line[1..line.len() - 1].to_string());
            }
        }
        assert_eq!(
            parsed,
            TOOL_TEXT_EXTENSIONS
                .iter()
                .map(|value| value.to_string())
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn tool_write_refuses_non_text_extensions_and_chat_files() {
        let root = temp_root("tool-extensions");
        for extension in ["png", "jpg", "zip", "exe", "command", "bin", "pdf", "doc"] {
            let name = format!("notes.{extension}");
            let target = inside(&root, &name, true);
            let error = tool_write_file(&target, "x").expect_err("refused extension");
            assert_eq!(error.kind(), "bad_path", "extension {extension}");
            assert!(!root.join(&name).exists());
        }
        let chat = inside(&root, "Chat.grapple.json", true);
        assert_eq!(
            tool_write_file(&chat, "{}").expect_err("chat file").kind(),
            "bad_path"
        );
        assert!(!root.join("Chat.grapple.json").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn tool_write_allows_text_files_atomically() {
        let root = temp_root("tool-write");
        for name in ["notes.md", "notes.txt", "app.ts", "data.json"] {
            let target = inside(&root, name, true);
            tool_write_file(&target, "hello\n").expect("allowed write");
            assert_eq!(
                read_file(&inside(&root, name, false)).expect("read"),
                "hello\n"
            );
        }
        for entry in std::fs::read_dir(&root).expect("entries") {
            let name = entry.expect("entry").file_name();
            assert!(!name.to_string_lossy().contains(".tmp-"));
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_trash_purge_also_deletes_old_undo_files() {
        let root = temp_root("undo-purge");
        let old_id = "1".repeat(32);
        let new_id = "2".repeat(32);
        put_undo(&root, &old_id, "old").expect("old put");
        put_undo(&root, &new_id, "new").expect("new put");
        let old_path = undo_path(&root, &old_id).expect("old path");
        let old_time = SystemTime::now() - std::time::Duration::from_secs(31 * 24 * 60 * 60);
        let file = std::fs::File::options()
            .write(true)
            .open(&old_path)
            .expect("open old");
        file.set_times(std::fs::FileTimes::new().set_modified(old_time))
            .expect("set old time");

        let deleted = purge_trash(&root, 30).expect("purge");
        assert_eq!(deleted, 0);
        assert!(!old_path.exists());
        assert!(undo_path(&root, &new_id).expect("new path").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn tool_search_walks_in_path_order_and_skips_excluded_files() {
        let root = temp_root("tool-search");
        let project = root.join("Thesis");
        std::fs::create_dir_all(project.join("notes")).expect("project");
        std::fs::create_dir_all(project.join(".grapple")).expect("grapple dir");
        std::fs::write(project.join("a.md"), "alpha Zotero\nsecond line\n").expect("a");
        std::fs::write(
            project.join("notes/b.md"),
            "no match\r\n  Zotero with CRLF  \r\n",
        )
        .expect("b");
        std::fs::write(project.join("notes/c.txt"), "ZOTERO upper\n").expect("c");
        std::fs::write(project.join("notes/d.png"), "Zotero in an image\n").expect("png");
        std::fs::write(project.join("Chat.grapple.json"), "{\"text\":\"Zotero\"}\n").expect("chat");
        std::fs::write(project.join(".grapple/layout.json"), "Zotero").expect("hidden");
        let mut big = String::from("Zotero\n");
        big.push_str(&"x".repeat((TOOL_SEARCH_MAX_FILE_BYTES as usize) + 1));
        std::fs::write(project.join("big.txt"), big).expect("big");

        let found = search_project(&root, "Thesis", "", "zotero", None).expect("search");
        assert!(!found.stopped);
        assert_eq!(
            found.hits,
            vec![
                SearchHit {
                    path: "a.md".into(),
                    line: 1,
                    text: "alpha Zotero".into(),
                },
                SearchHit {
                    path: "notes/b.md".into(),
                    line: 2,
                    text: "  Zotero with CRLF  ".into(),
                },
                SearchHit {
                    path: "notes/c.txt".into(),
                    line: 1,
                    text: "ZOTERO upper".into(),
                },
            ]
        );
        let sub = search_project(&root, "Thesis", "notes", "zotero", None).expect("sub search");
        assert_eq!(sub.hits.len(), 2);
        assert_eq!(sub.hits[0].path, "notes/b.md");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn tool_search_stops_after_500_hits_and_reports_it() {
        let root = temp_root("tool-search-cap");
        let project = root.join("Thesis");
        std::fs::create_dir_all(&project).expect("project");
        std::fs::write(project.join("hits.md"), "hit\n".repeat(501)).expect("hits");
        let found = search_project(&root, "Thesis", "", "hit", None).expect("search");
        assert!(found.stopped);
        assert_eq!(found.hits.len(), TOOL_SEARCH_SCAN_MAX);
        assert_eq!(found.hits[0].line, 1);
        assert_eq!(found.hits[499].line, 500);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn glob_match_handles_star_question_and_literals() {
        assert!(glob_match("notes.md", "*.md"));
        assert!(!glob_match("notes.txt", "*.md"));
        assert!(glob_match("notes-2026.txt", "notes-*.txt"));
        assert!(glob_match("a.txt", "a*.txt"));
        assert!(glob_match("a.txt", "*.txt"));
        assert!(glob_match("a.txt", "?.txt"));
        assert!(!glob_match("ab.txt", "?.txt"));
        assert!(glob_match("abc", "*"));
        assert!(glob_match("abc", "a*c"));
        assert!(!glob_match("abc", "a*d"));
        assert!(glob_match("", ""));
        assert!(!glob_match("a", ""));
    }

    #[test]
    fn tool_search_filters_by_filename_glob_only() {
        let root = temp_root("tool-search-glob");
        let project = root.join("Thesis");
        std::fs::create_dir_all(project.join("notes")).expect("project");
        std::fs::write(project.join("a.md"), "needle one\n").expect("a");
        std::fs::write(project.join("notes/b.md"), "needle two\n").expect("b");
        std::fs::write(project.join("notes/c.txt"), "needle three\n").expect("c");
        std::fs::write(project.join("notes.md"), "needle four\n").expect("d");
        let markdown = search_project(&root, "Thesis", "", "needle", Some("*.md")).expect("md");
        assert_eq!(
            markdown
                .hits
                .iter()
                .map(|hit| hit.path.as_str())
                .collect::<Vec<_>>(),
            vec!["a.md", "notes.md", "notes/b.md"]
        );
        let text = search_project(&root, "Thesis", "", "needle", Some("*.txt")).expect("txt");
        assert_eq!(
            text.hits
                .iter()
                .map(|hit| hit.path.as_str())
                .collect::<Vec<_>>(),
            vec!["notes/c.txt"]
        );
        let one = search_project(&root, "Thesis", "", "needle", Some("?.md")).expect("one");
        assert_eq!(
            one.hits
                .iter()
                .map(|hit| hit.path.as_str())
                .collect::<Vec<_>>(),
            vec!["a.md", "notes/b.md"]
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn tool_search_limits_match_the_typescript_config() {
        let config = include_str!("../../src/core/config.ts");
        assert!(config.contains("TOOL_SEARCH_MAX_FILE_BYTES = 1_000_000"));
        assert!(config.contains("TOOL_SEARCH_SCAN_MAX = 500"));
        assert!(config.contains("LINK_SEARCH_MAX_FILES = 5000"));
        assert_eq!(TOOL_SEARCH_MAX_FILE_BYTES, 1_000_000);
        assert_eq!(TOOL_SEARCH_SCAN_MAX, 500);
        assert_eq!(LINK_SEARCH_MAX_FILES, 5000);
    }

    fn linked_fixture(name: &str) -> (PathBuf, PathBuf, PathBuf, PathBuf) {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("grapple-link-{name}-{}", temp_suffix()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).expect("base");
        let root = base.join("Grapple");
        let project = root.join("Thesis");
        let home = base.join("home");
        let outside = base.join("outside");
        std::fs::create_dir_all(&project).expect("project");
        std::fs::create_dir_all(&home).expect("home");
        std::fs::create_dir_all(&outside).expect("outside");
        (base, root, project, home)
    }

    #[test]
    fn links_refuse_the_library_home_root_and_system_folders() {
        let (base, root, project, home) = linked_fixture("link-refusals");
        std::fs::create_dir_all(project.join("Inside")).expect("inside");
        std::fs::create_dir_all(base.join("parent-of-library")).expect("parent");
        let parent = root.parent().expect("parent").to_path_buf();
        for (candidate, label) in [
            (root.clone(), "library"),
            (project.join("Inside"), "inside library"),
            (parent, "parent of library"),
            (home.clone(), "home"),
            (PathBuf::from("/"), "root"),
            (PathBuf::from("/System"), "/System"),
        ] {
            let error = add_link_at(&project, &root, &home, &candidate)
                .expect_err(&format!("{label} must be refused"));
            assert_eq!(error.message(), LINK_REFUSAL, "{label}");
        }

        let first = base.join("Survey data");
        let second = base.join("other").join("Survey data");
        std::fs::create_dir_all(&first).expect("first");
        std::fs::create_dir_all(&second).expect("second");
        let one = add_link_at(&project, &root, &home, &first).expect("first link");
        assert_eq!(one.name, "Survey data");
        assert_eq!(one.mode, "read");
        let two = add_link_at(&project, &root, &home, &second).expect("second link");
        assert_eq!(two.name, "Survey data 2");
        let stored =
            std::fs::read_to_string(project.join(".grapple/links.json")).expect("links.json");
        assert!(stored.contains("\"version\":1"));
        assert!(stored.contains("\"mode\":\"read\""));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn at_paths_resolve_to_the_linked_folder_and_refuse_escapes() {
        let (base, root, project, home) = linked_fixture("link-resolve");
        let data = base.join("Survey data");
        std::fs::create_dir_all(data.join("notes")).expect("notes");
        std::fs::write(data.join("notes/a.md"), "linked text").expect("file");
        std::fs::write(data.join(".hidden.md"), "hidden").expect("hidden");
        add_link_at(&project, &root, &home, &data).expect("link");

        assert_eq!(
            link_read_text(&project, "@Survey data/notes/a.md").expect("read linked"),
            "linked text"
        );
        let (root_dir, _, _) = resolve_link_target(&project, "@Survey data", false).expect("root");
        let listed = list_dir(&root_dir).expect("list");
        assert!(listed.iter().any(|entry| entry.name == "notes"));
        assert!(!listed.iter().any(|entry| entry.name.starts_with('.')));
        for bad in [
            "@Survey data/../outside.md",
            "@Survey data/.hidden.md",
            "@Survey data/.git/config",
            "@Survey data//a.md",
        ] {
            assert!(
                resolve_link_target(&project, bad, false).is_err(),
                "must refuse {bad}"
            );
        }
        std::fs::remove_dir_all(&data).expect("remove link folder");
        let missing =
            link_read_text(&project, "@Survey data/notes/a.md").expect_err("missing folder");
        assert_eq!(missing.message(), LINK_UNAVAILABLE);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_a_linked_folder_is_refused() {
        let (base, root, project, home) = linked_fixture("link-symlink");
        let data = base.join("Survey data");
        let outside = base.join("secret");
        std::fs::create_dir_all(&data).expect("data");
        std::fs::create_dir_all(&outside).expect("outside");
        std::fs::write(outside.join("secret.txt"), "secret").expect("secret");
        std::os::unix::fs::symlink(outside.join("secret.txt"), data.join("leak.txt"))
            .expect("symlink file");
        std::os::unix::fs::symlink(&outside, data.join("escape")).expect("symlink dir");
        add_link_at(&project, &root, &home, &data).expect("link");
        set_link_mode_at(&project, "Survey data", "edit").expect("edit mode");

        for bad in [
            "@Survey data/leak.txt",
            "@Survey data/escape/secret.txt",
            "@Survey data/escape/new.md",
        ] {
            let error = resolve_link_target(&project, bad, true).expect_err("symlink out");
            assert_eq!(error.kind(), "bad_path", "{bad}");
        }
        assert!(
            link_write_text(&project, "@Survey data/escape/new.md", "x").is_err(),
            "writing through an escaping symlink is refused"
        );
        assert!(!outside.join("new.md").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn linked_writes_are_refused_when_read_only_and_allowed_when_editable() {
        let (base, root, project, home) = linked_fixture("link-write");
        let data = base.join("Survey data");
        std::fs::create_dir_all(&data).expect("data");
        std::fs::write(data.join("notes.md"), "old").expect("old");
        add_link_at(&project, &root, &home, &data).expect("link");

        let refused = link_write_text(&project, "@Survey data/notes.md", "new")
            .expect_err("read link refuses writes");
        assert_eq!(refused.message(), LINK_READ_ONLY);
        assert_eq!(
            std::fs::read_to_string(data.join("notes.md")).expect("old"),
            "old"
        );
        assert!(link_write_text(&project, "@Survey data/fresh.md", "new").is_err());
        assert!(!data.join("fresh.md").exists());

        set_link_mode_at(&project, "Survey data", "edit").expect("edit");
        link_write_text(&project, "@Survey data/notes.md", "new").expect("edit existing");
        link_write_text(&project, "@Survey data/fresh.md", "created").expect("create new");
        assert_eq!(
            std::fs::read_to_string(data.join("notes.md")).expect("new"),
            "new"
        );
        assert_eq!(
            std::fs::read_to_string(data.join("fresh.md")).expect("created"),
            "created"
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn linked_undo_restores_the_previous_bytes_and_trashes_created_files() {
        let (base, root, project, home) = linked_fixture("link-undo");
        let data = base.join("Survey data");
        std::fs::create_dir_all(&data).expect("data");
        std::fs::write(data.join("notes.md"), "old bytes").expect("old");
        add_link_at(&project, &root, &home, &data).expect("link");
        set_link_mode_at(&project, "Survey data", "edit").expect("edit");

        let id = "0123456789abcdef0123456789abcdef";
        put_undo(&root, id, "old bytes").expect("undo put");
        link_write_text(&project, "@Survey data/notes.md", "new bytes").expect("write");
        assert_eq!(
            std::fs::read_to_string(data.join("notes.md")).expect("new"),
            "new bytes"
        );
        let previous = get_undo(&root, id).expect("undo get");
        link_write_text(&project, "@Survey data/notes.md", &previous).expect("undo");
        assert_eq!(
            std::fs::read_to_string(data.join("notes.md")).expect("restored"),
            "old bytes"
        );

        link_write_text(&project, "@Survey data/created.md", "made").expect("create");
        trash_linked_entry(&root, &project, "@Survey data/created.md").expect("trash created");
        assert!(!data.join("created.md").exists());
        let items = trash_list(&root).expect("trash list");
        assert_eq!(items.len(), 1);
        assert_eq!(
            items[0].original_path.as_deref(),
            Some("@Survey data/created.md")
        );
        assert_eq!(items[0].name, "created.md");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn search_covers_links_skips_hidden_and_reports_the_file_cap() {
        let (base, root, project, home) = linked_fixture("link-search");
        std::fs::write(project.join("project.md"), "needle project\n").expect("project file");
        let data = base.join("Survey data");
        std::fs::create_dir_all(data.join(".git")).expect("git dir");
        std::fs::write(data.join("a.md"), "needle linked\n").expect("a");
        std::fs::write(data.join(".hidden.md"), "needle hidden\n").expect("hidden");
        std::fs::write(data.join(".git/config"), "needle git\n").expect("git");
        add_link_at(&project, &root, &home, &data).expect("link");

        let found = search_project(&root, "Thesis", "", "needle", None).expect("search");
        let paths: Vec<&str> = found.hits.iter().map(|hit| hit.path.as_str()).collect();
        assert_eq!(paths, vec!["@Survey data/a.md", "project.md"]);
        assert!(!found.capped);
        let only_link =
            search_project(&root, "Thesis", "@Survey data", "needle", None).expect("link search");
        assert_eq!(only_link.hits.len(), 1);
        assert_eq!(only_link.hits[0].path, "@Survey data/a.md");

        let big = base.join("Big");
        std::fs::create_dir_all(&big).expect("big");
        for index in 0..=LINK_SEARCH_MAX_FILES {
            std::fs::write(big.join(format!("f{index}.txt")), "x").expect("file");
        }
        add_link_at(&project, &root, &home, &big).expect("big link");
        let capped = search_project(&root, "Thesis", "@Big", "needle", None).expect("capped");
        assert!(capped.capped);
        assert!(capped.hits.is_empty());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn at_names_are_refused_in_project_paths() {
        let root = temp_root("at-names");
        for shape in ["@note.md", "folder/@note.md", "@folder/note.md"] {
            assert_eq!(
                safe_path(&root, shape, true).expect_err("@ name").kind(),
                "bad_path",
                "{shape}"
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_save_with_a_matching_fingerprint_writes_and_returns_a_new_one() {
        let root = temp_root("sync-match");
        let target = inside(&root, "Plan.grapple.json", true);
        std::fs::write(&target, "before").expect("seed");
        let before = fingerprint_of(&target).expect("fingerprint");
        let result = write_file_checked(&target, "after", Some(&before)).expect("write");
        assert!(result.conflict.is_none());
        assert_eq!(std::fs::read_to_string(&target).expect("read"), "after");
        let after = result.fingerprint.expect("new fingerprint");
        assert_ne!(after.sha256, before.sha256);
        assert_eq!(after, fingerprint_of(&target).expect("disk fingerprint"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_changed_file_gets_a_conflict_copy_and_the_original_is_untouched() {
        let root = temp_root("sync-conflict");
        let target = inside(&root, "Plan.grapple.json", true);
        std::fs::write(&target, "first").expect("seed");
        let old = fingerprint_of(&target).expect("fingerprint");
        std::fs::write(&target, "changed on another Mac").expect("outside edit");

        let result = write_file_checked(&target, "my version", Some(&old)).expect("write");
        let copy = result.conflict.expect("conflict copy name");
        assert!(copy.starts_with("Plan (conflict "), "{copy}");
        assert!(copy.ends_with(").grapple.json"), "{copy}");
        assert!(result.fingerprint.is_none());
        assert_eq!(
            std::fs::read_to_string(&target).expect("original"),
            "changed on another Mac"
        );
        assert_eq!(
            std::fs::read_to_string(root.join(&copy)).expect("copy"),
            "my version"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_missing_file_writes_even_with_a_fingerprint() {
        let root = temp_root("sync-missing");
        let target = inside(&root, "New.grapple.json", true);
        let old = FileFingerprint {
            size: 3,
            modified_ms: 1,
            sha256: "a".repeat(64),
        };
        let result = write_file_checked(&target, "created", Some(&old)).expect("write");
        assert!(result.conflict.is_none());
        assert!(result.fingerprint.is_some());
        assert_eq!(std::fs::read_to_string(&target).expect("read"), "created");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn conflict_copy_names_add_a_number_on_a_clash() {
        let root = temp_root("sync-clash");
        let stamp = "2026-12-21 14.03";
        let first = next_conflict_copy_name(&root, "Plan.grapple.json", stamp);
        assert_eq!(first, "Plan (conflict 2026-12-21 14.03).grapple.json");
        std::fs::write(root.join(&first), "one").expect("first");
        let second = next_conflict_copy_name(&root, "Plan.grapple.json", stamp);
        assert_eq!(second, "Plan (conflict 2026-12-21 14.03) 2.grapple.json");
        std::fs::write(root.join(&second), "two").expect("second");
        let third = next_conflict_copy_name(&root, "Plan.grapple.json", stamp);
        assert_eq!(third, "Plan (conflict 2026-12-21 14.03) 3.grapple.json");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_tool_write_with_a_stale_fingerprint_fails_and_writes_nothing() {
        let root = temp_root("sync-tool");
        let target = inside(&root, "notes.md", true);
        std::fs::write(&target, "diffed bytes").expect("seed");
        let old = fingerprint_of(&target).expect("fingerprint");
        std::fs::write(&target, "changed after the diff").expect("outside edit");

        let error =
            tool_write_file_checked(&target, "our edit", Some(&old)).expect_err("stale tool write");
        assert_eq!(
            error.message(),
            "That file changed since the diff was shown. Ask again to see the new diff."
        );
        assert_eq!(
            std::fs::read_to_string(&target).expect("original"),
            "changed after the diff"
        );
        let names: Vec<String> = std::fs::read_dir(&root)
            .expect("dir")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert_eq!(names, vec!["notes.md".to_string()]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn leftover_temp_files_never_show_and_old_ones_are_cleaned_up() {
        let root = temp_root("sync-temps");
        let old = root.join(".tmp-123-Plan.grapple.json");
        let fresh = root.join(".tmp-456-Changed.grapple.json");
        std::fs::write(&old, "old").expect("old temp");
        std::fs::write(&fresh, "fresh").expect("fresh temp");
        let old_time = SystemTime::now() - std::time::Duration::from_secs(25 * 60 * 60);
        let file = std::fs::File::options()
            .write(true)
            .open(&old)
            .expect("open old");
        file.set_times(std::fs::FileTimes::new().set_modified(old_time))
            .expect("set old time");

        let listed = list_dir(&root).expect("list");
        assert!(listed.is_empty(), "hidden temps never show");
        assert!(!old.exists(), "an old temp file is cleaned up");
        assert!(fresh.exists(), "a fresh temp file is left for its writer");
        let _ = std::fs::remove_dir_all(&root);
    }

    fn s80_search(
        library_root: &Path,
        query: &str,
        glob: Option<&str>,
        regex: bool,
        words: Option<&[String]>,
        cache: &Mutex<DocCache>,
        now_ms: u64,
    ) -> Result<ToolSearchResult, AppError> {
        tool_search_impl(
            library_root,
            SearchRequest {
                project_relative: "Thesis",
                path: "",
                query,
                glob,
                regex,
                words,
            },
            cache,
            now_ms,
        )
    }

    fn s80_search_at(
        library_root: &Path,
        path: &str,
        query: &str,
        words: &[String],
        cache: &Mutex<DocCache>,
        now_ms: u64,
    ) -> Result<ToolSearchResult, AppError> {
        tool_search_impl(
            library_root,
            SearchRequest {
                project_relative: "Thesis",
                path,
                query,
                glob: None,
                regex: false,
                words: Some(words),
            },
            cache,
            now_ms,
        )
    }

    fn s80_words(list: &[&str]) -> Vec<String> {
        list.iter().map(|word| (*word).to_string()).collect()
    }

    fn s80_stamp(path: &Path) -> (u64, u64) {
        metadata_stamp(path).expect("document stamp")
    }

    fn s80_store_doc(
        root: &Path,
        project: &str,
        relative: &str,
        pages: Vec<String>,
        cache: &Mutex<DocCache>,
        now_ms: u64,
    ) -> bool {
        let full = root.join(project).join(relative);
        let (size, modified) = s80_stamp(&full);
        tool_search_doc_put_impl(
            root,
            project,
            relative,
            (size, modified),
            pages,
            cache,
            now_ms,
        )
        .expect("store document")
    }

    fn s80_pending_paths(
        root: &Path,
        project: &str,
        path: &str,
        glob: Option<&str>,
        cache: &Mutex<DocCache>,
    ) -> Vec<String> {
        tool_search_docs_pending_impl(root, project, path, glob, cache)
            .expect("pending documents")
            .into_iter()
            .map(|candidate| candidate.path)
            .collect()
    }

    #[test]
    fn stage80_word_search_matches_any_word_prefix_short_whole_text_and_punctuation() {
        let root = temp_root("s80-words");
        let project = root.join("Thesis");
        std::fs::create_dir_all(&project).expect("project");
        write_raw(
            &root,
            "Thesis/a.md",
            "alpha\nbeta\nprecalculus notes\nAI systems\nuse => arrow\nThe and only\nsaid in a word\nThe cat and dog\n",
        );
        write_raw(&root, "Thesis/b.md", "alpha only\n");
        write_raw(&root, "Thesis/whole.md", "contains alpha beta.\n");
        write_raw(&root, "Thesis/c.md", "xprecalculus\n");
        write_raw(&root, "Thesis/d.md", "precalculus\n");
        let cache = Mutex::new(DocCache::default());

        let any = s80_search(
            &root,
            "alpha beta",
            None,
            false,
            Some(&s80_words(&["alpha", "beta"])),
            &cache,
            1,
        )
        .expect("any word");
        assert_eq!(
            any.files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            vec!["a.md", "b.md", "whole.md"]
        );
        let whole = any
            .files
            .iter()
            .find(|file| file.path == "whole.md")
            .expect("whole");
        assert!(whole.has_query);
        let a = any
            .files
            .iter()
            .find(|file| file.path == "a.md")
            .expect("a");
        assert!(!a.has_query);

        let prefix = s80_search(
            &root,
            "precalc",
            None,
            false,
            Some(&s80_words(&["precalc"])),
            &cache,
            2,
        )
        .expect("prefix");
        let d = prefix
            .files
            .iter()
            .find(|file| file.path == "d.md")
            .expect("d");
        assert_eq!(d.counts, vec![1]);
        let c = prefix
            .files
            .iter()
            .find(|file| file.path == "c.md")
            .expect("c");
        assert_eq!(
            c.counts,
            vec![0],
            "precalc is not at the start of xprecalculus"
        );
        assert!(
            c.has_query,
            "the whole query still matches inside the longer word"
        );

        let short = s80_search(
            &root,
            "ai",
            None,
            false,
            Some(&s80_words(&["ai"])),
            &cache,
            3,
        )
        .expect("short word");
        let a = short
            .files
            .iter()
            .find(|file| file.path == "a.md")
            .expect("a");
        assert_eq!(
            a.counts,
            vec![1],
            "only AI is a two-letter word match, not said"
        );
        assert_eq!(
            a.matching_lines, 2,
            "said still matches the whole query inside it"
        );

        let arrow =
            s80_search(&root, "=>", None, false, Some(&s80_words(&[])), &cache, 4).expect("arrow");
        assert_eq!(
            arrow
                .files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            vec!["a.md"]
        );
        let line = &arrow.files[0].lines[0];
        assert_eq!(line.text, "use => arrow");

        let stop = s80_search(
            &root,
            "the and",
            None,
            false,
            Some(&s80_words(&[])),
            &cache,
            5,
        )
        .expect("stop words");
        assert_eq!(
            stop.files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            vec!["a.md"]
        );
        assert_eq!(stop.files[0].matching_lines, 1);
        assert_eq!(stop.files[0].lines[0].text, "The and only");

        let inside = s80_search(
            &root,
            "calc",
            None,
            false,
            Some(&s80_words(&["calc"])),
            &cache,
            6,
        )
        .expect("inside longer word");
        let d = inside
            .files
            .iter()
            .find(|file| file.path == "d.md")
            .expect("d");
        assert!(d.has_query);
        assert_eq!(d.counts, vec![0]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage80_word_search_returns_all_25_lines_or_five_a_file_and_counts_every_line() {
        let root = temp_root("s80-amounts");
        let project = root.join("Thesis");
        std::fs::create_dir_all(project.join("notes")).expect("notes");
        write_raw(&root, "Thesis/one.md", &"hit\n".repeat(25));
        let cache = Mutex::new(DocCache::default());
        let words = s80_words(&["hit"]);
        let found =
            s80_search(&root, "hit", None, false, Some(&words), &cache, 1).expect("25 lines");
        assert_eq!(found.files.len(), 1);
        assert_eq!(found.files[0].matching_lines, 25);
        assert_eq!(found.files[0].lines.len(), 25);
        assert_eq!(found.files[0].lines[0].line, 1);
        assert_eq!(found.files[0].lines[24].line, 25);

        write_raw(&root, "Thesis/notes/a.md", &"hit\n".repeat(20));
        write_raw(&root, "Thesis/notes/b.md", &"hit\n".repeat(6));
        let many =
            s80_search(&root, "hit", None, false, Some(&words), &cache, 2).expect("26 lines");
        assert_eq!(
            many.files
                .iter()
                .map(|file| (file.path.as_str(), file.matching_lines, file.lines.len()))
                .collect::<Vec<_>>(),
            vec![
                ("notes/a.md", 20, 20),
                ("notes/b.md", 6, 6),
                ("one.md", 25, 25)
            ]
        );
        assert_eq!(many.files[0].lines[0].line, 1);
        assert_eq!(many.files[0].lines[4].line, 5);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage80_word_search_ranks_whole_query_then_distinct_words_then_earliest() {
        let root = temp_root("s80-best-lines");
        let project = root.join("Thesis");
        std::fs::create_dir_all(&project).expect("project");
        let mut text = String::new();
        for index in 0..29 {
            if index % 2 == 0 {
                text.push_str("alpha only\n");
            } else {
                text.push_str("beta only\n");
            }
        }
        text.push_str("alpha beta both\n");
        write_raw(&root, "Thesis/notes.md", &text);
        let cache = Mutex::new(DocCache::default());
        let found = s80_search(
            &root,
            "alpha beta",
            None,
            false,
            Some(&s80_words(&["alpha", "beta"])),
            &cache,
            1,
        )
        .expect("best lines");
        let file = &found.files[0];
        assert_eq!(file.matching_lines, 30);
        assert_eq!(file.lines.len(), TOOL_SEARCH_MAX_HITS);
        assert!(
            file.lines
                .iter()
                .any(|line| line.line == 30 && line.text.contains("alpha beta"))
        );
        let line_order: Vec<u32> = file.lines.iter().map(|line| line.line).collect();
        let mut sorted = line_order.clone();
        sorted.sort_unstable();
        assert_eq!(line_order, sorted);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage80_pattern_search_handles_case_paths_pages_and_bad_patterns() {
        let root = temp_root("s80-pattern");
        let project = root.join("Thesis");
        std::fs::create_dir_all(&project).expect("project");
        write_raw(&root, "Thesis/b.md", "ZOTERO upper\n");
        write_raw(&root, "Thesis/a.md", "zotero lower\n");
        write_raw(&root, "Thesis/paper.pdf", "pdf bytes");
        let cache = Mutex::new(DocCache::default());
        let found = s80_search(&root, "zotero", None, true, None, &cache, 1).expect("pattern");
        assert_eq!(
            found
                .hits
                .iter()
                .map(|hit| (hit.path.as_str(), hit.line, hit.text.as_str()))
                .collect::<Vec<_>>(),
            vec![("a.md", 1, "zotero lower"), ("b.md", 1, "ZOTERO upper")]
        );

        assert!(s80_store_doc(
            &root,
            "Thesis",
            "paper.pdf",
            vec!["page one".into(), "page two needle".into()],
            &cache,
            2
        ));
        let with_doc =
            s80_search(&root, "needle", None, true, None, &cache, 3).expect("pattern doc");
        assert_eq!(with_doc.hits.len(), 1);
        assert_eq!(with_doc.hits[0].path, "paper.pdf");
        assert_eq!(with_doc.hits[0].line, 2);
        assert_eq!(with_doc.hits[0].text, "page two needle");

        for bad in ["(?=look)", "(?P<", "\\1"] {
            let error =
                s80_search(&root, bad, None, true, None, &cache, 4).expect_err("bad pattern");
            assert_eq!(error.kind(), "bad_pattern", "{bad}");
        }
        let long = "a".repeat(1001);
        let error = s80_search(&root, &long, None, true, None, &cache, 5).expect_err("too long");
        assert_eq!(error.kind(), "bad_pattern");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage80_long_lines_return_a_window_around_the_first_match() {
        let short = "short needle";
        assert_eq!(excerpt_line(short, 6, 12, TOOL_SEARCH_LINE_MAX), short);

        let start_line = format!("needle {}", "x".repeat(400));
        let start = excerpt_line(&start_line, 0, 6, TOOL_SEARCH_LINE_MAX);
        assert!(start.starts_with("needle"));
        assert!(start.ends_with('…'));
        assert!(start.chars().count() <= TOOL_SEARCH_LINE_MAX);

        let middle_line = format!("{}needle{}", "x".repeat(300), "y".repeat(300));
        let middle = excerpt_line(&middle_line, 300, 306, TOOL_SEARCH_LINE_MAX);
        assert!(middle.starts_with('…'));
        assert!(middle.ends_with('…'));
        assert!(middle.contains("needle"));
        assert!(middle.chars().count() <= TOOL_SEARCH_LINE_MAX);

        let end_line = format!("{}needle", "x".repeat(300));
        let end = excerpt_line(&end_line, 300, 306, TOOL_SEARCH_LINE_MAX);
        assert!(end.starts_with('…'));
        assert!(end.ends_with("needle"));
        assert!(end.chars().count() <= TOOL_SEARCH_LINE_MAX);

        let unicode_line = format!("{}needle{}", "é😀".repeat(120), "é😀".repeat(120));
        let at = unicode_line.find("needle").expect("find needle");
        let cut = excerpt_line(&unicode_line, at, at + "needle".len(), TOOL_SEARCH_LINE_MAX);
        assert!(cut.starts_with('…'));
        assert!(cut.ends_with('…'));
        assert!(cut.contains("needle"));
        assert!(cut.chars().count() <= TOOL_SEARCH_LINE_MAX);
        let inner = cut.trim_start_matches('…').trim_end_matches('…');
        assert!(unicode_line.contains(inner));

        let root = temp_root("s80-long-search");
        let project = root.join("Thesis");
        std::fs::create_dir_all(&project).expect("project");
        write_raw(
            &root,
            "Thesis/long.md",
            &format!("{}needle{}\n", "x".repeat(300), "y".repeat(300)),
        );
        let cache = Mutex::new(DocCache::default());
        let found = s80_search(
            &root,
            "needle",
            None,
            false,
            Some(&s80_words(&["needle"])),
            &cache,
            1,
        )
        .expect("long search");
        let text = &found.files[0].lines[0].text;
        assert!(text.contains("needle"));
        assert!(text.chars().count() <= TOOL_SEARCH_LINE_MAX);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage80_document_text_is_reused_changed_and_counted_for_word_and_pattern_search() {
        let root = temp_root("s80-docs");
        let project = root.join("Thesis");
        std::fs::create_dir_all(&project).expect("project");
        write_raw(&root, "Thesis/paper.pdf", "pdf one");
        write_raw(&root, "Thesis/letter.docx", "doc one");
        let cache = Mutex::new(DocCache::default());
        assert_eq!(
            s80_pending_paths(&root, "Thesis", "", None, &cache),
            vec!["letter.docx", "paper.pdf"]
        );
        assert!(s80_store_doc(
            &root,
            "Thesis",
            "paper.pdf",
            vec!["page one".into(), "page two needle".into()],
            &cache,
            10
        ));
        assert!(s80_store_doc(
            &root,
            "Thesis",
            "letter.docx",
            vec!["word needle".into()],
            &cache,
            11
        ));
        assert!(s80_pending_paths(&root, "Thesis", "", None, &cache).is_empty());

        let words = s80_words(&["needle"]);
        let first =
            s80_search(&root, "needle", None, false, Some(&words), &cache, 12).expect("doc search");
        assert_eq!(
            first
                .files
                .iter()
                .map(|file| (
                    file.path.as_str(),
                    file.lines[0].line,
                    file.lines[0].text.as_str()
                ))
                .collect::<Vec<_>>(),
            vec![
                ("letter.docx", 1, "word needle"),
                ("paper.pdf", 2, "page two needle")
            ]
        );
        assert_eq!(first.files_searched, 2);
        assert_eq!(first.no_text, 0);
        assert_eq!(first.unreadable, 0);
        assert_eq!(first.missed_time, 0);

        let again = s80_search(&root, "needle", None, false, Some(&words), &cache, 13)
            .expect("reused search");
        assert_eq!(again.files.len(), 2);
        assert!(s80_pending_paths(&root, "Thesis", "", None, &cache).is_empty());

        // A change on disk makes the cached text stale and asks for a new read.
        write_raw(&root, "Thesis/paper.pdf", "pdf one changed to be longer");
        assert_eq!(
            s80_pending_paths(&root, "Thesis", "", None, &cache),
            vec!["paper.pdf"]
        );
        let stale = s80_search(&root, "needle", None, false, Some(&words), &cache, 14)
            .expect("stale search");
        assert_eq!(stale.missed_time, 1);
        assert_eq!(stale.files.len(), 1);
        assert_eq!(stale.files[0].path, "letter.docx");
        assert!(s80_store_doc(
            &root,
            "Thesis",
            "paper.pdf",
            vec!["fresh needle".into()],
            &cache,
            15
        ));
        let fresh = s80_search(&root, "needle", None, false, Some(&words), &cache, 16)
            .expect("fresh search");
        let paper = fresh
            .files
            .iter()
            .find(|file| file.path == "paper.pdf")
            .expect("paper");
        assert_eq!(paper.lines[0].text, "fresh needle");
        assert_eq!(paper.lines[0].line, 1);

        // Pattern search sees the same cached document pages.
        let pattern = s80_search(&root, "fresh\\s+needle", None, true, None, &cache, 17)
            .expect("pattern doc");
        assert_eq!(pattern.hits.len(), 1);
        assert_eq!(pattern.hits[0].path, "paper.pdf");
        assert_eq!(pattern.hits[0].line, 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage80_documents_marked_unreadable_or_empty_are_skipped_until_changed() {
        let root = temp_root("s80-doc-states");
        let project = root.join("Thesis");
        std::fs::create_dir_all(&project).expect("project");
        write_raw(&root, "Thesis/empty.pdf", "empty");
        write_raw(&root, "Thesis/broken.pdf", "broken");
        write_raw(&root, "Thesis/never.pdf", "never");
        write_raw(&root, "Thesis/good.md", "needle text\n");
        let cache = Mutex::new(DocCache::default());
        assert!(s80_store_doc(
            &root,
            "Thesis",
            "empty.pdf",
            vec!["".into(), "  \n".into()],
            &cache,
            1
        ));
        let (size, modified) = s80_stamp(&project.join("broken.pdf"));
        assert!(
            tool_search_doc_unreadable_impl(
                &root,
                "Thesis",
                "broken.pdf",
                (size, modified),
                &cache,
                2,
            )
            .expect("unreadable")
        );
        let words = s80_words(&["needle"]);
        let found =
            s80_search(&root, "needle", None, false, Some(&words), &cache, 3).expect("search");
        assert_eq!(found.no_text, 1);
        assert_eq!(found.unreadable, 1);
        assert_eq!(found.missed_time, 1);
        assert_eq!(
            found
                .files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            vec!["good.md"]
        );
        assert_eq!(
            s80_pending_paths(&root, "Thesis", "", None, &cache),
            vec!["never.pdf"]
        );
        write_raw(&root, "Thesis/broken.pdf", "broken with new bytes");
        assert_eq!(
            s80_pending_paths(&root, "Thesis", "", None, &cache),
            vec!["broken.pdf", "never.pdf"]
        );
        write_raw(&root, "Thesis/empty.pdf", "empty with new bytes");
        let (size, modified) = s80_stamp(&project.join("empty.pdf"));
        assert!(
            tool_search_doc_put_impl(
                &root,
                "Thesis",
                "empty.pdf",
                (size, modified),
                vec!["now has needle".into()],
                &cache,
                4,
            )
            .expect("update empty")
        );
        let updated = s80_search(&root, "needle", None, false, Some(&words), &cache, 5)
            .expect("updated search");
        assert_eq!(updated.no_text, 0);
        assert_eq!(
            updated
                .files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            vec!["empty.pdf", "good.md"]
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage80_document_cache_drops_texts_used_longest_ago_and_keeps_the_memory_limit_in_sync() {
        let mut cache = DocCache::with_limit(12);
        assert!(cache.store_pages(PathBuf::from("/a"), 1, 1, vec!["aaaaaa".into()], 1));
        assert!(cache.store_pages(PathBuf::from("/b"), 1, 1, vec!["bbbbbb".into()], 2));
        assert!(cache.lookup(Path::new("/a"), 1, 1, 3).is_some());
        assert!(cache.store_pages(PathBuf::from("/c"), 1, 1, vec!["cccc".into()], 4));
        assert!(cache.lookup(Path::new("/a"), 1, 1, 5).is_some());
        assert!(cache.lookup(Path::new("/b"), 1, 1, 5).is_none());
        assert!(cache.lookup(Path::new("/c"), 1, 1, 5).is_some());

        let config = include_str!("../../src/core/config.ts");
        for needle in [
            "TOOL_SEARCH_REGEX_MAX_CHARS = 1000",
            "TOOL_SEARCH_DOC_TIME_MS = 10_000",
            "TOOL_SEARCH_DOC_MEMORY_BYTES = 64 * 1024 * 1024",
            "TOOL_SEARCH_FILE_HITS = 5",
            "TOOL_SEARCH_PREFIX_MIN = 3",
            "FILE_DOC_MAX_BYTES = 50 * 1024 * 1024",
        ] {
            assert!(config.contains(needle), "config.ts is missing {needle}");
        }
        assert_eq!(TOOL_SEARCH_REGEX_MAX_CHARS, 1000);
        assert_eq!(TOOL_SEARCH_DOC_TIME_MS, 10_000);
        assert_eq!(TOOL_SEARCH_DOC_MEMORY_BYTES, 64 * 1024 * 1024);
        assert_eq!(TOOL_SEARCH_FILE_HITS, 5);
        assert_eq!(TOOL_SEARCH_PREFIX_MIN, 3);
        assert_eq!(FILE_DOC_MAX_BYTES, 50 * 1024 * 1024);
        assert!(DocCache::default().max_text_bytes == TOOL_SEARCH_DOC_MEMORY_BYTES);
    }

    #[test]
    fn stage80_document_search_covers_linked_folders_and_glob() {
        let (base, root, project, home) = linked_fixture("s80-docs-link");
        let data = base.join("Survey data");
        std::fs::create_dir_all(&data).expect("data");
        std::fs::write(data.join("paper.pdf"), "linked pdf").expect("linked pdf");
        std::fs::write(project.join("notes.pdf"), "project pdf").expect("project pdf");
        std::fs::write(project.join("letter.docx"), "project docx").expect("project docx");
        add_link_at(&project, &root, &home, &data).expect("link");
        let cache = Mutex::new(DocCache::default());

        assert_eq!(
            s80_pending_paths(&root, "Thesis", "", Some("*.pdf"), &cache),
            vec!["@Survey data/paper.pdf", "notes.pdf"]
        );
        assert_eq!(
            s80_pending_paths(&root, "Thesis", "@Survey data", None, &cache),
            vec!["@Survey data/paper.pdf"]
        );
        let linked_full = data.join("paper.pdf");
        let (size, modified) = s80_stamp(&linked_full);
        assert!(
            tool_search_doc_put_impl(
                &root,
                "Thesis",
                "@Survey data/paper.pdf",
                (size, modified),
                vec!["linked needle".into()],
                &cache,
                1,
            )
            .expect("store linked")
        );
        let (size, modified) = s80_stamp(&project.join("notes.pdf"));
        assert!(
            tool_search_doc_put_impl(
                &root,
                "Thesis",
                "notes.pdf",
                (size, modified),
                vec!["project needle".into()],
                &cache,
                2,
            )
            .expect("store project")
        );
        let words = s80_words(&["needle"]);
        let pdfs = s80_search(
            &root,
            "needle",
            Some("*.pdf"),
            false,
            Some(&words),
            &cache,
            3,
        )
        .expect("glob search");
        assert_eq!(
            pdfs.files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            vec!["@Survey data/paper.pdf", "notes.pdf"]
        );
        assert_eq!(pdfs.missed_time, 0, "letter.docx is outside the *.pdf glob");
        let only_link = s80_search_at(&root, "@Survey data", "needle", &words, &cache, 4)
            .expect("linked folder search");
        assert_eq!(only_link.files.len(), 1);
        assert_eq!(only_link.files[0].path, "@Survey data/paper.pdf");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stage80_storing_document_text_refuses_outside_symlink_and_text_paths() {
        let root = temp_root("s80-doc-safety");
        let project = root.join("Thesis");
        std::fs::create_dir_all(&project).expect("project");
        write_raw(&root, "outside.pdf", "outside");
        write_raw(&root, "Thesis/notes.txt", "text");
        write_raw(&root, "Thesis/real.pdf", "real");
        let cache = Mutex::new(DocCache::default());

        let outside = tool_search_doc_put_impl(
            &root,
            "Thesis",
            "../outside.pdf",
            (7, 1),
            vec!["x".into()],
            &cache,
            1,
        )
        .expect_err("outside");
        assert_eq!(outside.kind(), "bad_path");
        let text = tool_search_doc_put_impl(
            &root,
            "Thesis",
            "notes.txt",
            (4, 1),
            vec!["x".into()],
            &cache,
            2,
        )
        .expect_err("txt");
        assert_eq!(text.kind(), "bad_path");
        let unreadable_text =
            tool_search_doc_unreadable_impl(&root, "Thesis", "notes.txt", (4, 1), &cache, 2)
                .expect_err("txt unreadable");
        assert_eq!(unreadable_text.kind(), "bad_path");

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("outside.pdf"), project.join("link.pdf"))
                .expect("symlink");
            let symlink = tool_search_doc_put_impl(
                &root,
                "Thesis",
                "link.pdf",
                (7, 1),
                vec!["x".into()],
                &cache,
                3,
            )
            .expect_err("symlink");
            assert_eq!(symlink.kind(), "bad_path");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage81_list_dir_marks_files_and_folders_not_on_this_mac() {
        let root = temp_root("s81-cloud-list");
        write_raw(&root, "Project/notes.md", "hello");
        write_raw(&root, "Project/here.md", "hello");
        std::fs::create_dir(root.join("Project/Cloud")).expect("cloud folder");
        write_raw(&root, "Project/Cloud/inside.md", "hello");
        mark_dataless(&root.join("Project/notes.md"));
        mark_dataless(&root.join("Project/Cloud"));

        let listed = list_dir(&root.join("Project")).expect("list");
        let cloud = |name: &str| {
            listed
                .iter()
                .find(|entry| entry.name == name)
                .map(|entry| entry.cloud)
                .unwrap_or(true)
        };
        assert!(cloud("notes.md"));
        assert!(!cloud("here.md"));
        assert!(cloud("Cloud"));
        let json = serde_json::to_value(
            listed
                .iter()
                .find(|entry| entry.name == "here.md")
                .expect("here"),
        )
        .expect("json");
        assert!(
            json.get("cloud").is_none(),
            "a here file has no cloud field"
        );
        let cloud_json = serde_json::to_value(
            listed
                .iter()
                .find(|entry| entry.name == "notes.md")
                .expect("notes"),
        )
        .expect("json");
        assert_eq!(cloud_json["cloud"], true);
        clear_dataless(&root.join("Project/notes.md"));
        clear_dataless(&root.join("Project/Cloud"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage81_no_download_reads_refuse_and_failed_downloads_are_typed() {
        let root = temp_root("s81-read");
        write_raw(&root, "Project/notes.md", "hello");
        let target = inside(&root, "Project/notes.md", false);
        mark_dataless(&target);
        let refused = read_synced_file_with(&target, false).expect_err("no download");
        assert_eq!(refused.kind(), "not_downloaded");
        assert!(read_synced_file(&target).is_ok(), "a download is allowed");
        fail_download_for_tests(&target);
        let failed = read_synced_file(&target).expect_err("failed download");
        assert_eq!(failed.kind(), "download_failed");
        clear_download_failure_for_tests(&target);
        clear_dataless(&target);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage81_search_skips_cloud_files_and_folders_and_counts_only_covered_files() {
        let root = temp_root("s81-search-cloud");
        let project = root.join("Thesis");
        std::fs::create_dir_all(project.join("Cloud folder")).expect("project");
        write_raw(&root, "Thesis/here.md", "needle here\n");
        write_raw(&root, "Thesis/cloud.txt", "needle cloud\n");
        write_raw(&root, "Thesis/paper.pdf", "pdf bytes");
        write_raw(&root, "Thesis/image.png", "needle image\n");
        write_raw(&root, "Thesis/Cloud folder/inside.md", "needle inside\n");
        mark_dataless(&project.join("cloud.txt"));
        mark_dataless(&project.join("paper.pdf"));
        mark_dataless(&project.join("image.png"));
        mark_dataless(&project.join("Cloud folder"));
        let cache = Mutex::new(DocCache::default());
        let words = s80_words(&["needle"]);
        let found =
            s80_search(&root, "needle", None, false, Some(&words), &cache, 1).expect("search");
        assert_eq!(found.cloud, 3);
        assert_eq!(found.missed_time, 0);
        assert_eq!(found.unreadable, 0);
        assert_eq!(found.no_text, 0);
        assert_eq!(
            found
                .files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            vec!["here.md"]
        );
        assert!(s80_pending_paths(&root, "Thesis", "", None, &cache).is_empty());
        for path in ["cloud.txt", "paper.pdf", "image.png", "Cloud folder"] {
            clear_dataless(&project.join(path));
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage81_writes_refuse_cloud_files_without_a_fingerprint_and_keep_bytes() {
        let root = temp_root("s81-write-refuse");
        std::fs::create_dir_all(root.join("Project")).expect("project");

        let chat = root.join("Project/Chat.grapple.json");
        std::fs::write(&chat, "chat before").expect("chat");
        mark_dataless(&chat);
        assert_eq!(
            write_file_checked(&chat, "chat after", None)
                .expect_err("chat refuse")
                .kind(),
            "not_downloaded"
        );
        assert_eq!(
            std::fs::read_to_string(&chat).expect("unchanged"),
            "chat before"
        );

        let text = root.join("Project/notes.md");
        std::fs::write(&text, "text before").expect("text");
        mark_dataless(&text);
        assert_eq!(
            tool_write_file_checked(&text, "text after", None)
                .expect_err("text refuse")
                .kind(),
            "not_downloaded"
        );
        assert_eq!(
            std::fs::read_to_string(&text).expect("unchanged"),
            "text before"
        );

        std::fs::create_dir_all(root.join(".grapple")).expect("grapple dir");
        let settings = root.join(".grapple/settings.json");
        std::fs::write(&settings, "settings before").expect("settings");
        mark_dataless(&settings);
        assert_eq!(
            write_settings_checked(&root, "settings after", None)
                .expect_err("settings refuse")
                .kind(),
            "not_downloaded"
        );
        assert_eq!(
            std::fs::read_to_string(&settings).expect("unchanged"),
            "settings before"
        );

        let memory = root.join(".grapple/memory.md");
        std::fs::write(&memory, "memory before").expect("memory");
        mark_dataless(&memory);
        assert_eq!(
            write_memory_checked(&root, "memory after", None)
                .expect_err("memory refuse")
                .kind(),
            "not_downloaded"
        );
        assert_eq!(
            std::fs::read_to_string(&memory).expect("unchanged"),
            "memory before"
        );

        for path in [&chat, &text, &settings, &memory] {
            clear_dataless(path);
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage81_matching_fingerprint_writes_without_downloading() {
        let root = temp_root("s81-write-match");
        std::fs::create_dir_all(root.join("Project")).expect("project");
        std::fs::create_dir_all(root.join(".grapple")).expect("grapple dir");
        let chat = root.join("Project/Chat.grapple.json");
        let text = root.join("Project/notes.md");
        let settings = root.join(".grapple/settings.json");
        let memory = root.join(".grapple/memory.md");
        for (path, contents) in [
            (&chat, "chat before"),
            (&text, "text before"),
            (&settings, "settings before"),
            (&memory, "memory before"),
        ] {
            std::fs::write(path, contents).expect("seed");
        }
        let chat_fp = fingerprint_of(&chat).expect("chat fp");
        let text_fp = fingerprint_of(&text).expect("text fp");
        let settings_fp = fingerprint_of(&settings).expect("settings fp");
        let memory_fp = fingerprint_of(&memory).expect("memory fp");
        for path in [&chat, &text, &settings, &memory] {
            mark_dataless(path);
            fail_download_for_tests(path);
        }
        write_file_checked(&chat, "chat after", Some(&chat_fp)).expect("chat write");
        tool_write_file_checked(&text, "text after", Some(&text_fp)).expect("text write");
        write_settings_checked(&root, "settings after", Some(&settings_fp))
            .expect("settings write");
        write_memory_checked(&root, "memory after", Some(&memory_fp)).expect("memory write");
        assert_eq!(std::fs::read_to_string(&chat).expect("read"), "chat after");
        assert_eq!(std::fs::read_to_string(&text).expect("read"), "text after");
        assert_eq!(
            std::fs::read_to_string(&settings).expect("read"),
            "settings after"
        );
        assert_eq!(
            std::fs::read_to_string(&memory).expect("read"),
            "memory after"
        );
        for path in [&chat, &text, &settings, &memory] {
            clear_dataless(path);
            clear_download_failure_for_tests(path);
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage81_changed_metadata_downloads_to_compare_and_never_writes_on_failure() {
        let root = temp_root("s81-write-diff");
        std::fs::create_dir_all(root.join("Project")).expect("project");
        let text = root.join("Project/notes.md");
        std::fs::write(&text, "text on disk").expect("seed");
        let old = FileFingerprint {
            size: 1,
            modified_ms: 1,
            sha256: "a".repeat(64),
        };
        mark_dataless(&text);
        fail_download_for_tests(&text);
        let failed =
            tool_write_file_checked(&text, "new text", Some(&old)).expect_err("failed download");
        assert_eq!(failed.kind(), "download_failed");
        assert_eq!(
            std::fs::read_to_string(&text).expect("unchanged"),
            "text on disk"
        );

        clear_download_failure_for_tests(&text);
        let stale =
            tool_write_file_checked(&text, "new text", Some(&old)).expect_err("changed file");
        assert_eq!(stale.message(), TOOL_FILE_CHANGED);
        assert_eq!(
            std::fs::read_to_string(&text).expect("unchanged"),
            "text on disk"
        );

        let chat = root.join("Project/Chat.grapple.json");
        std::fs::write(&chat, "chat on disk").expect("chat");
        mark_dataless(&chat);
        let result = write_file_checked(&chat, "our version", Some(&old)).expect("conflict");
        assert!(result.conflict.is_some());
        assert_eq!(
            std::fs::read_to_string(&chat).expect("unchanged"),
            "chat on disk"
        );
        clear_dataless(&text);
        clear_dataless(&chat);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage81_two_writes_to_one_file_do_not_mix() {
        let root = temp_root("s81-locks-one");
        std::fs::create_dir_all(root.join("Project")).expect("project");
        let target = root.join("Project/notes.md");
        std::fs::write(&target, "old").expect("seed");
        let fp = fingerprint_of(&target).expect("fp");
        let first = target.clone();
        let first_fp = fp.clone();
        let second = target.clone();
        let second_fp = fp.clone();
        let handle_one = std::thread::spawn(move || {
            tool_write_file_checked(&first, "one", Some(&first_fp)).map(|_| "one")
        });
        let handle_two = std::thread::spawn(move || {
            tool_write_file_checked(&second, "two", Some(&second_fp)).map(|_| "two")
        });
        let results = [
            handle_one.join().expect("join one"),
            handle_two.join().expect("join two"),
        ];
        let winners: Vec<&str> = results
            .iter()
            .filter_map(|result| result.as_ref().ok().copied())
            .collect();
        let errors: Vec<&AppError> = results
            .iter()
            .filter_map(|result| result.as_ref().err())
            .collect();
        assert_eq!(winners.len(), 1, "exactly one write wins the fingerprint");
        assert_eq!(errors.len(), 1, "the other sees the changed file");
        assert_eq!(errors[0].message(), TOOL_FILE_CHANGED);
        assert_eq!(
            std::fs::read_to_string(&target).expect("read"),
            winners[0],
            "the file holds one whole write"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage81_a_stuck_read_of_one_file_does_not_block_a_write_to_another() {
        let root = temp_root("s81-locks-two");
        std::fs::create_dir_all(root.join("Project")).expect("project");
        let stuck = root.join("Project/stuck.md");
        let other = root.join("Project/other.md");
        std::fs::write(&stuck, "stuck").expect("stuck");
        std::fs::write(&other, "old").expect("other");
        let held = file_lock_for(&stuck);
        let _guard = held.lock().expect("hold the stuck file");
        let (sender, receiver) = std::sync::mpsc::channel();
        let path = other.clone();
        std::thread::spawn(move || {
            let _ = sender.send(tool_write_file_checked(&path, "new", None).map(|_| ()));
        });
        let result = receiver
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("another file's write finished");
        result.expect("write other");
        assert_eq!(std::fs::read_to_string(&other).expect("read"), "new");
        drop(_guard);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage81_reads_return_while_the_file_lock_is_held() {
        let root = temp_root("s81-lock-reads");
        std::fs::create_dir_all(root.join("Project")).expect("project");
        let target = root.join("Project/notes.md");
        std::fs::write(&target, "hello").expect("seed");
        mark_dataless(&target);
        let held = file_lock_for(&target);
        let guard = held.lock().expect("hold the file");

        let (refused_tx, refused_rx) = std::sync::mpsc::channel();
        let refused_path = target.clone();
        std::thread::spawn(move || {
            let result = read_synced_file_with(&refused_path, false)
                .map(|_| ())
                .map_err(|error| error.kind().to_string());
            let _ = refused_tx.send(result);
        });
        let refused = refused_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("a refused read does not wait for the lock")
            .expect_err("refused");
        assert_eq!(refused, "not_downloaded");

        let (normal_tx, normal_rx) = std::sync::mpsc::channel();
        let normal_path = target.clone();
        std::thread::spawn(move || {
            let result = read_synced_file(&normal_path)
                .map(|read| read.contents)
                .map_err(|error| error.kind().to_string());
            let _ = normal_tx.send(result);
        });
        let normal = normal_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("a normal read does not wait for the lock")
            .expect("read");
        assert_eq!(normal, "hello");

        let (bytes_tx, bytes_rx) = std::sync::mpsc::channel();
        let bytes_path = target.clone();
        std::thread::spawn(move || {
            let result = read_bytes_limited_with(&bytes_path, 100, false)
                .map(|_| ())
                .map_err(|error| error.kind().to_string());
            let _ = bytes_tx.send(result);
        });
        let bytes = bytes_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("a limited refused read does not wait")
            .expect_err("refused");
        assert_eq!(bytes, "not_downloaded");

        drop(guard);
        clear_dataless(&target);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage81_rename_waits_for_a_save_lock_and_leaves_only_the_new_name() {
        let root = temp_root("s81-lock-rename");
        std::fs::create_dir_all(root.join("Project")).expect("project");
        let source = root.join("Project/notes.md");
        let target = root.join("Project/renamed.md");
        std::fs::write(&source, "content").expect("seed");
        let held = file_lock_for(&source);
        let guard = held.lock().expect("hold the file");

        let (started_tx, started_rx) = std::sync::mpsc::channel();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let rename_from = source.clone();
        let rename_to = target.clone();
        std::thread::spawn(move || {
            let _ = started_tx.send(());
            let result = rename_entry(&rename_from, &rename_to)
                .map(|_| ())
                .map_err(|error| error.kind().to_string());
            let _ = done_tx.send(result);
        });
        started_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("rename thread started");
        assert!(
            done_rx
                .recv_timeout(std::time::Duration::from_millis(100))
                .is_err(),
            "rename waits for the lock"
        );
        drop(guard);
        done_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("rename finished after the lock")
            .expect("rename ok");
        assert!(!source.exists(), "the old name is gone");
        assert!(target.exists(), "the new name is left");
        assert_eq!(std::fs::read_to_string(&target).expect("read"), "content");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage81_search_cloud_count_applies_the_glob_only_to_files() {
        let root = temp_root("s81-search-glob-cloud");
        let project = root.join("Thesis");
        std::fs::create_dir_all(project.join("Cloud folder")).expect("project");
        write_raw(&root, "Thesis/here.md", "needle here\n");
        write_raw(&root, "Thesis/cloud.txt", "needle cloud\n");
        write_raw(&root, "Thesis/paper.pdf", "pdf bytes");
        write_raw(&root, "Thesis/image.png", "needle image\n");
        write_raw(&root, "Thesis/Cloud folder/inside.md", "needle inside\n");
        mark_dataless(&project.join("cloud.txt"));
        mark_dataless(&project.join("paper.pdf"));
        mark_dataless(&project.join("image.png"));
        mark_dataless(&project.join("Cloud folder"));
        let cache = Mutex::new(DocCache::default());
        let words = s80_words(&["needle"]);
        let md = s80_search(
            &root,
            "needle",
            Some("*.md"),
            false,
            Some(&words),
            &cache,
            1,
        )
        .expect("md search");
        assert_eq!(md.cloud, 1, "only the skipped folder counts under *.md");
        let txt = s80_search(
            &root,
            "needle",
            Some("*.txt"),
            false,
            Some(&words),
            &cache,
            2,
        )
        .expect("txt search");
        assert_eq!(
            txt.cloud, 2,
            "cloud.txt matches *.txt and the folder always counts"
        );
        let pdf = s80_search(
            &root,
            "needle",
            Some("*.pdf"),
            false,
            Some(&words),
            &cache,
            3,
        )
        .expect("pdf search");
        assert_eq!(
            pdf.cloud, 2,
            "paper.pdf matches *.pdf and the folder always counts"
        );
        for path in ["cloud.txt", "paper.pdf", "image.png", "Cloud folder"] {
            clear_dataless(&project.join(path));
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage82_drafts_write_then_read_and_two_profiles_do_not_mix() {
        let base = temp_root("s82-drafts-roundtrip");
        let dir = drafts_dir_in(&base);
        assert_eq!(read_drafts_at(&dir, "personal").expect("missing"), "");
        write_drafts_at(
            &dir,
            "personal",
            r#"{"version":1,"drafts":{"k":{"text":"one","quotes":[],"at":1}}}"#,
        )
        .expect("write personal");
        write_drafts_at(
            &dir,
            "work",
            r#"{"version":1,"drafts":{"k":{"text":"two","quotes":[],"at":2}}}"#,
        )
        .expect("write work");
        let personal = read_drafts_at(&dir, "personal").expect("read personal");
        let work = read_drafts_at(&dir, "work").expect("read work");
        assert!(personal.contains("\"one\""));
        assert!(!personal.contains("\"two\""));
        assert!(work.contains("\"two\""));
        assert!(!work.contains("\"one\""));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stage82_drafts_path_is_in_app_data_not_the_library() {
        let base = temp_root("s82-drafts-path");
        let app_data = base.join("app-data");
        let library = base.join("library");
        std::fs::create_dir_all(&library).expect("library");
        let dir = drafts_dir_in(&app_data);
        write_drafts_at(&dir, "p1", r#"{"version":1,"drafts":{}}"#).expect("write");
        let expected = app_data.join("drafts").join("p1.json");
        assert!(expected.is_file(), "draft lives under app data drafts");
        assert!(!library.join("p1.json").exists());
        assert!(!library.join("drafts").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stage82_drafts_refuses_bad_profiles_and_contents_over_4mb() {
        let base = temp_root("s82-drafts-limits");
        let dir = drafts_dir_in(&base);
        for bad in [
            "".to_string(),
            "a".repeat(65),
            "../x".to_string(),
            "a/b".to_string(),
            "a b".to_string(),
            "a.b".to_string(),
            "é".to_string(),
        ] {
            assert_eq!(
                read_drafts_at(&dir, &bad).expect_err("bad read id").kind(),
                "bad_path",
                "read {bad:?}"
            );
            assert_eq!(
                write_drafts_at(&dir, &bad, "{}")
                    .expect_err("bad write id")
                    .kind(),
                "bad_path",
                "write {bad:?}"
            );
        }
        for good in ["personal", "p-1", "A_b9", &"z".repeat(64)] {
            write_drafts_at(&dir, good, r#"{"version":1,"drafts":{}}"#).expect("valid id");
            assert!(drafts_path_in(&dir, good).is_ok());
        }
        let big = format!(
            r#"{{"version":1,"drafts":{{"k":{{"text":"{}","quotes":[],"at":1}}}}}}"#,
            "x".repeat(MAX_DRAFTS_BYTES)
        );
        assert!(big.len() > MAX_DRAFTS_BYTES);
        assert_eq!(
            write_drafts_at(&dir, "over", &big)
                .expect_err("too large")
                .kind(),
            "too_large"
        );
        assert!(!dir.join("over.json").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stage82_an_invalid_drafts_file_is_set_aside_replacing_an_older_one() {
        let base = temp_root("s82-drafts-invalid");
        let dir = drafts_dir_in(&base);
        std::fs::create_dir_all(&dir).expect("dir");
        std::fs::write(dir.join("p1.json"), "not json").expect("bad file");
        std::fs::write(dir.join("p1.bad.json"), "older bad").expect("old bad");
        assert_eq!(read_drafts_at(&dir, "p1").expect("read invalid"), "");
        assert!(!dir.join("p1.json").exists());
        assert_eq!(
            std::fs::read_to_string(dir.join("p1.bad.json")).expect("bad copy"),
            "not json"
        );
        std::fs::write(dir.join("p1.json"), r#"{"version":2,"drafts":{}}"#).expect("wrong version");
        assert_eq!(read_drafts_at(&dir, "p1").expect("read wrong version"), "");
        assert_eq!(
            std::fs::read_to_string(dir.join("p1.bad.json")).expect("replaced bad copy"),
            r#"{"version":2,"drafts":{}}"#
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stage82_writing_a_valid_drafts_file_does_not_touch_a_bad_copy() {
        let base = temp_root("s82-drafts-valid");
        let dir = drafts_dir_in(&base);
        let valid = r#"{"version":1,"drafts":{"k":{"text":"ok","quotes":["q"],"at":1}}}"#;
        write_drafts_at(&dir, "p1", valid).expect("write");
        assert_eq!(read_drafts_at(&dir, "p1").expect("read"), valid);
        assert!(!dir.join("p1.bad.json").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stage82_deleting_a_profile_deletes_its_drafts_file() {
        let base = temp_root("s82-drafts-delete");
        let dir = drafts_dir_in(&base);
        for id in ["p1", "p2"] {
            write_drafts_at(&dir, id, r#"{"version":1,"drafts":{}}"#).expect("seed");
        }
        let old = r#"{"version":1,"active":"p1","profiles":[{"id":"p1"},{"id":"p2"}]}"#;
        let new = r#"{"version":1,"active":"p1","profiles":[{"id":"p1"}]}"#;
        remove_drafts_for_gone_profiles_at(&dir, old, new);
        assert!(dir.join("p1.json").is_file());
        assert!(!dir.join("p2.json").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stage84_skills_list_reads_skill_md_other_files_and_cloud_without_waiting() {
        let root = temp_root("s84-list");
        write_raw(
            &root,
            ".grapple/skills/meeting-notes/SKILL.md",
            "---\nname: meeting-notes\ndescription: Notes\n---\nBody",
        );
        write_raw(
            &root,
            ".grapple/skills/meeting-notes/references/template.md",
            "Template",
        );
        write_raw(&root, ".grapple/skills/meeting-notes/.hidden", "Hidden");
        write_raw(
            &root,
            ".grapple/skills/meeting-notes/node_modules/x.js",
            "X",
        );
        write_raw(
            &root,
            ".grapple/skills/cloudy/SKILL.md",
            "---\nname: cloudy\ndescription: Cloud\n---\nBody",
        );
        mark_dataless(&root.join(".grapple/skills/cloudy/SKILL.md"));
        let entries = list_skills(&root).expect("list");
        assert_eq!(entries.len(), 2);
        let meeting = entries
            .iter()
            .find(|entry| entry.folder == "meeting-notes")
            .expect("meeting");
        assert!(!meeting.cloud);
        assert_eq!(meeting.files, vec!["references/template.md".to_string()]);
        assert!(meeting.text.contains("name: meeting-notes"));
        let cloudy = entries
            .iter()
            .find(|entry| entry.folder == "cloudy")
            .expect("cloudy");
        assert!(cloudy.cloud);
        assert_eq!(cloudy.text, "");
        clear_dataless(&root.join(".grapple/skills/cloudy/SKILL.md"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage84_skill_write_checks_fingerprints_and_bad_paths() {
        let root = temp_root("s84-write");
        std::fs::create_dir_all(root.join(".grapple/skills")).expect("skills dir");
        let first = write_skill_checked(&root, "meeting-notes", "one", None).expect("write");
        let fingerprint = first.fingerprint.expect("fingerprint");
        assert_eq!(
            read_skill_file(&root, "meeting-notes", "SKILL.md").expect("read"),
            "one"
        );
        let changed =
            write_skill_checked(&root, "meeting-notes", "two", Some(&fingerprint)).expect("same");
        assert!(changed.conflict.is_none());
        let stale = write_skill_checked(&root, "meeting-notes", "three", Some(&fingerprint))
            .expect_err("changed");
        assert_eq!(stale.message(), TOOL_FILE_CHANGED);
        assert_eq!(
            read_skill_file(&root, "meeting-notes", "SKILL.md").expect("original kept"),
            "two"
        );
        let skill_dir = root.join(".grapple/skills/meeting-notes");
        let names: Vec<String> = std::fs::read_dir(&skill_dir)
            .expect("skill dir")
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["SKILL.md".to_string()]);
        for bad in ["../outside", "/tmp/x", "a/b", ".hidden", "a\\b"] {
            assert_eq!(
                write_skill_checked(&root, bad, "x", None)
                    .expect_err("bad folder")
                    .kind(),
                "bad_path",
                "{bad}"
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage85_changed_skill_writes_nothing_and_notes_keep_their_conflict_copy() {
        let root = temp_root("s85-skill-no-conflict");
        std::fs::create_dir_all(root.join(".grapple/skills")).expect("skills dir");
        let first = write_skill_checked(&root, "meeting-notes", "one", None).expect("write");
        let fingerprint = first.fingerprint.expect("fingerprint");
        write_skill_checked(&root, "meeting-notes", "two", None).expect("changed on disk");
        let changed = write_skill_checked(&root, "meeting-notes", "three", Some(&fingerprint));
        assert!(changed.is_err());
        assert_eq!(changed.expect_err("changed").message(), TOOL_FILE_CHANGED);
        assert_eq!(
            read_skill_file(&root, "meeting-notes", "SKILL.md").expect("original kept"),
            "two"
        );
        let names: Vec<String> = std::fs::read_dir(root.join(".grapple/skills/meeting-notes"))
            .expect("skill dir")
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["SKILL.md".to_string()]);

        let note = write_note_checked(&root, "plan", "one", None).expect("note");
        let note_fingerprint = note.fingerprint.expect("note fingerprint");
        write_note(&root, "plan", "two").expect("note changed on disk");
        let stale = write_note_checked(&root, "plan", "three", Some(&note_fingerprint))
            .expect("note conflict");
        assert!(stale.conflict.is_some());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage84_skill_reads_stay_inside_the_skill_after_links() {
        let root = temp_root("s84-read");
        write_raw(
            &root,
            ".grapple/skills/meeting-notes/SKILL.md",
            "---\nname: meeting-notes\ndescription: Notes\n---\nBody",
        );
        write_raw(
            &root,
            ".grapple/skills/meeting-notes/references/template.md",
            "Template",
        );
        write_raw(&root, "secret.txt", "Secret");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                root.join("secret.txt"),
                root.join(".grapple/skills/meeting-notes/references/link.md"),
            )
            .expect("link");
        }
        assert_eq!(
            read_skill_file(&root, "meeting-notes", "references/template.md").expect("read"),
            "Template"
        );
        for bad in [
            "../secret.txt",
            "/etc/passwd",
            "references/../../secret.txt",
            "references\\template.md",
        ] {
            assert_eq!(
                read_skill_file(&root, "meeting-notes", bad)
                    .expect_err("bad file")
                    .kind(),
                "bad_path",
                "{bad}"
            );
        }
        #[cfg(unix)]
        assert_eq!(
            read_skill_file(&root, "meeting-notes", "references/link.md")
                .expect_err("symlink")
                .kind(),
            "bad_path"
        );
        assert_eq!(
            read_skill_file(&root, "missing", "SKILL.md")
                .expect_err("missing")
                .kind(),
            "not_found"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage84_finding_looks_at_the_folder_or_its_children_with_a_limit() {
        let base = temp_root("s84-find");
        let picked = base.join("picked");
        let single = base.join("single");
        std::fs::create_dir_all(picked.join("a")).expect("a");
        std::fs::create_dir_all(picked.join("b")).expect("b");
        std::fs::create_dir_all(picked.join("empty")).expect("empty");
        std::fs::create_dir_all(&single).expect("single");
        std::fs::write(picked.join("a/SKILL.md"), "a").expect("a md");
        std::fs::write(picked.join("b/SKILL.md"), "b").expect("b md");
        std::fs::write(single.join("SKILL.md"), "single").expect("single md");
        let found = find_skills_in(&picked, 500);
        let folders: Vec<_> = found.iter().map(|item| item.folder.as_str()).collect();
        assert_eq!(folders, vec!["a", "b"]);
        let one = find_skills_in(&single, 500);
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].folder, "single");

        #[cfg(unix)]
        {
            let linked = base.join("linked");
            std::fs::create_dir_all(base.join("real")).expect("real");
            std::fs::write(base.join("real/SKILL.md"), "real").expect("real md");
            std::os::unix::fs::symlink(base.join("real"), &linked).expect("link folder");
            let linked_found = find_skills_in(&linked, 500);
            assert_eq!(linked_found.len(), 1);
        }

        let many = base.join("many");
        std::fs::create_dir_all(&many).expect("many");
        for index in 0..505 {
            let dir = many.join(format!("s{index:03}"));
            std::fs::create_dir_all(&dir).expect("skill dir");
            std::fs::write(dir.join("SKILL.md"), "x").expect("md");
        }
        assert_eq!(find_skills_in(&many, 500).len(), 500);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stage84_copying_skips_links_hidden_and_node_modules_and_checks_limits() {
        let root = temp_root("s84-copy-root");
        std::fs::create_dir_all(root.join(".grapple/skills")).expect("skills dir");
        let base = temp_root("s84-copy-src");
        let source = base.join("meeting-notes");
        std::fs::create_dir_all(source.join("references")).expect("refs");
        std::fs::create_dir_all(source.join("node_modules")).expect("modules");
        std::fs::create_dir_all(source.join(".git")).expect("hidden dir");
        std::fs::write(source.join("SKILL.md"), "skill").expect("md");
        std::fs::write(source.join("references/template.md"), "template").expect("template");
        std::fs::write(source.join("node_modules/x.js"), "x").expect("module");
        std::fs::write(source.join(".hidden"), "h").expect("hidden file");
        std::fs::write(source.join(".git/config"), "config").expect("hidden dir file");
        std::fs::write(base.join("outside.txt"), "outside").expect("outside");
        #[cfg(unix)]
        std::os::unix::fs::symlink(base.join("outside.txt"), source.join("references/link.md"))
            .expect("link");

        copy_skill_from_source(&root, &source, "meeting-notes").expect("copy");
        let copied = root.join(".grapple/skills/meeting-notes");
        assert_eq!(
            std::fs::read_to_string(copied.join("SKILL.md")).expect("md"),
            "skill"
        );
        assert_eq!(
            std::fs::read_to_string(copied.join("references/template.md")).expect("template"),
            "template"
        );
        assert!(!copied.join("references/link.md").exists());
        assert!(!copied.join("node_modules").exists());
        assert!(!copied.join(".hidden").exists());
        assert!(!copied.join(".git").exists());

        let too_many = base.join("too-many");
        std::fs::create_dir_all(&too_many).expect("too many dir");
        std::fs::write(too_many.join("SKILL.md"), "x").expect("md");
        for index in 0..200 {
            std::fs::write(too_many.join(format!("f{index}.txt")), "x").expect("file");
        }
        assert_eq!(
            copy_skill_from_source(&root, &too_many, "too-many")
                .expect_err("too many")
                .kind(),
            "internal"
        );
        assert!(!root.join(".grapple/skills/too-many").exists());
        let leftovers: Vec<_> = std::fs::read_dir(root.join(".trash"))
            .map(|entries| {
                entries
                    .filter_map(|entry| entry.ok())
                    .map(|entry| entry.file_name().to_string_lossy().into_owned())
                    .filter(|name| name.starts_with("skill-tmp-"))
                    .collect()
            })
            .unwrap_or_default();
        assert!(leftovers.is_empty(), "temp left behind: {leftovers:?}");

        let huge = base.join("huge");
        std::fs::create_dir_all(&huge).expect("huge dir");
        std::fs::write(huge.join("SKILL.md"), "x").expect("md");
        let big = vec![b'a'; 10 * 1024 * 1024 + 1];
        std::fs::write(huge.join("big.bin"), &big).expect("big");
        assert_eq!(
            copy_skill_from_source(&root, &huge, "huge")
                .expect_err("too big")
                .kind(),
            "internal"
        );
        assert!(!root.join(".grapple/skills/huge").exists());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stage84_replacing_trashes_the_old_skill_and_restores_it_if_the_copy_fails() {
        let root = temp_root("s84-replace-root");
        write_raw(&root, ".grapple/skills/meeting-notes/SKILL.md", "old skill");
        write_raw(
            &root,
            ".grapple/skills/meeting-notes/old-file.txt",
            "old other",
        );
        let base = temp_root("s84-replace-src");
        let good = base.join("good");
        std::fs::create_dir_all(&good).expect("good");
        std::fs::write(good.join("SKILL.md"), "new skill").expect("new md");
        copy_skill_from_source(&root, &good, "meeting-notes").expect("replace");
        assert_eq!(
            std::fs::read_to_string(root.join(".grapple/skills/meeting-notes/SKILL.md"))
                .expect("md"),
            "new skill"
        );
        assert!(
            !root
                .join(".grapple/skills/meeting-notes/old-file.txt")
                .exists()
        );
        let trashed = trash_list(&root).expect("trash");
        assert!(trashed.iter().any(|item| item.name == "meeting-notes"));

        let bad = base.join("bad");
        std::fs::create_dir_all(&bad).expect("bad");
        std::fs::write(bad.join("SKILL.md"), "broken replace").expect("md");
        mark_dataless(&bad.join("SKILL.md"));
        fail_download_for_tests(&bad.join("SKILL.md"));
        assert!(copy_skill_from_source(&root, &bad, "meeting-notes").is_err());
        clear_download_failure_for_tests(&bad.join("SKILL.md"));
        clear_dataless(&bad.join("SKILL.md"));
        assert_eq!(
            std::fs::read_to_string(root.join(".grapple/skills/meeting-notes/SKILL.md"))
                .expect("restored"),
            "new skill"
        );
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stage84_trashing_a_skill_restores_it_into_the_skills_folder() {
        let root = temp_root("s84-trash");
        write_raw(&root, ".grapple/skills/meeting-notes/SKILL.md", "notes");
        write_raw(
            &root,
            ".grapple/skills/meeting-notes/references/template.md",
            "template",
        );
        let trash_name = trash_skill(&root, "meeting-notes").expect("trash");
        assert!(!root.join(".grapple/skills/meeting-notes").exists());
        let restored = restore_trash(&root, &trash_name).expect("restore");
        assert_eq!(restored, ".grapple/skills/meeting-notes");
        assert_eq!(
            std::fs::read_to_string(root.join(".grapple/skills/meeting-notes/SKILL.md"))
                .expect("md"),
            "notes"
        );
        assert!(
            root.join(".grapple/skills/meeting-notes/references/template.md")
                .is_file()
        );
        assert_eq!(
            trash_skill(&root, "../outside")
                .expect_err("bad folder")
                .kind(),
            "bad_path"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage84_remembered_folders_only_copy_names_that_were_found() {
        let root = temp_root("s84-found-root");
        std::fs::create_dir_all(root.join(".grapple/skills")).expect("skills dir");
        let base = temp_root("s84-found-src");
        let source = base.join("meeting-notes");
        std::fs::create_dir_all(&source).expect("source");
        std::fs::write(source.join("SKILL.md"), "found").expect("md");
        std::fs::write(base.join("outside.txt"), "no").expect("outside");
        let found = find_skills_in(&base, 500);
        let remembered = remember_found(&base, &found);
        assert!(remembered.contains("meeting-notes"));
        assert_eq!(
            copy_found_skill(&root, &remembered, "../outside.txt", "x")
                .expect_err("not found")
                .kind(),
            "bad_path"
        );
        assert_eq!(
            copy_found_skill(&root, &remembered, "meeting-notes", "../x")
                .expect_err("bad dest")
                .kind(),
            "bad_path"
        );
        copy_found_skill(&root, &remembered, "meeting-notes", "meeting-notes").expect("copied");
        assert_eq!(
            std::fs::read_to_string(root.join(".grapple/skills/meeting-notes/SKILL.md"))
                .expect("md"),
            "found"
        );
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&base);
    }
    #[test]
    fn stage86_mcp_config_is_written_atomically_and_read_back() {
        let base = temp_root("s86-mcp-config");
        write_mcp_config_at(&base, r#"{"version":1,"servers":[]}"#).expect("write");
        let path = mcp_config_path_in(&base);
        assert_eq!(
            std::fs::read_to_string(&path).expect("read"),
            r#"{"version":1,"servers":[]}"#
        );
        write_mcp_config_at(&base, r#"{"version":1,"servers":[{"id":"a"}]}"#).expect("replace");
        assert_eq!(
            std::fs::read_to_string(&path).expect("read"),
            r#"{"version":1,"servers":[{"id":"a"}]}"#
        );
        let names: Vec<String> = std::fs::read_dir(&base)
            .expect("dir")
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["mcp.json".to_string()]);
        assert_eq!(
            read_optional_text(&path, 10).expect_err("large").kind(),
            "too_large"
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stage86_skill_tool_save_refuses_new_or_missing_skill_files() {
        let root = temp_root("s86-skill-strict");
        std::fs::create_dir_all(root.join(".grapple/skills")).expect("skills dir");
        // A new skill's folder appeared before the commit.
        write_raw(&root, ".grapple/skills/appeared/SKILL.md", "other");
        let clash =
            write_skill_tool_checked(&root, "appeared", "mine", None).expect_err("folder exists");
        assert_eq!(clash.message(), TOOL_FILE_CHANGED);
        assert_eq!(
            read_skill_file(&root, "appeared", "SKILL.md").expect("kept"),
            "other"
        );
        // Changing a skill whose SKILL.md disappeared writes nothing.
        let first = write_skill_tool_checked(&root, "notes", "one", None).expect("new");
        let fp = first.fingerprint.expect("fp");
        std::fs::remove_file(root.join(".grapple/skills/notes/SKILL.md")).expect("remove");
        let missing =
            write_skill_tool_checked(&root, "notes", "two", Some(&fp)).expect_err("missing skill");
        assert_eq!(missing.message(), TOOL_FILE_CHANGED);
        assert!(!root.join(".grapple/skills/notes/SKILL.md").exists());
        // A normal change still checks the fingerprint.
        let second = write_skill_tool_checked(&root, "fresh", "one", None).expect("fresh");
        let fp2 = second.fingerprint.expect("fp2");
        let changed = write_skill_tool_checked(&root, "fresh", "two", Some(&fp2)).expect("changed");
        assert!(changed.conflict.is_none());
        let stale =
            write_skill_tool_checked(&root, "fresh", "three", Some(&fp2)).expect_err("stale");
        assert_eq!(stale.message(), TOOL_FILE_CHANGED);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stage97_can_install_checks_bundle_location_and_writable_folders() {
        let base = temp_root("s97-can-install");
        let bundle = base.join("Grapple.app");
        let macos = bundle.join("Contents/MacOS");
        std::fs::create_dir_all(&macos).expect("bundle");
        let exe = macos.join("Grapple");
        std::fs::write(&exe, "").expect("exe");
        assert!(can_replace_app_at(&exe));

        let bundle_perms = std::fs::metadata(&bundle).expect("meta").permissions();
        let mut readonly = bundle_perms.clone();
        readonly.set_readonly(true);
        std::fs::set_permissions(&bundle, readonly).expect("read-only bundle");
        assert!(!can_replace_app_at(&exe));
        std::fs::set_permissions(&bundle, bundle_perms).expect("restore bundle");

        let parent_perms = std::fs::metadata(&base).expect("meta").permissions();
        let mut readonly_parent = parent_perms.clone();
        readonly_parent.set_readonly(true);
        std::fs::set_permissions(&base, readonly_parent).expect("read-only parent");
        assert!(!can_replace_app_at(&exe));
        std::fs::set_permissions(&base, parent_perms).expect("restore parent");

        assert!(!can_replace_app_at(Path::new(
            "/Volumes/Grapple/Grapple.app/Contents/MacOS/Grapple"
        )));
        assert!(!can_replace_app_at(Path::new(
            "/private/var/folders/x/AppTranslocation/ABC/Grapple.app/Contents/MacOS/Grapple"
        )));
        assert!(!can_replace_app_at(
            &base.join("Grapple/Contents/MacOS/Grapple")
        ));
        // Its owner may write it, but this user may not.
        assert!(!writable_folder(Path::new("/System/Library")));
        let _ = std::fs::remove_dir_all(&base);
    }
}
