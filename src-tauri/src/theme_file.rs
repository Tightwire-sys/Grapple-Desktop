use crate::error::AppError;
use crate::library;
use std::path::Path;
use tauri::Manager;

pub const THEME_FILE_MAX_BYTES: usize = 32 * 1024;

/// Reads one picked theme file, at most 32 KB plus one byte.
pub fn read_theme_file(path: &Path) -> Result<String, AppError> {
    library::read_text_limited(path, THEME_FILE_MAX_BYTES)
}

/// Cleans a title for a Save dialog file name, using the fallback when nothing is left.
pub fn clean_file_stem(name: &str, fallback: &str) -> String {
    let mut cleaned = String::new();
    for ch in name.chars() {
        if ch == '/' || ch == ':' || ch.is_control() {
            cleaned.push('-');
        } else {
            cleaned.push(ch);
        }
    }
    let trimmed = cleaned.trim().trim_start_matches('.');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Suggested Mac save name for a theme.
pub fn suggested_theme_file_name(name: &str) -> String {
    format!("{}.grapple-theme.json", clean_file_stem(name, "theme"))
}

/// Writes one exported theme file, refusing text over 32 KB.
pub fn export_theme_file(target: &Path, text: &str) -> Result<(), AppError> {
    if text.len() > THEME_FILE_MAX_BYTES {
        return Err(AppError::Internal(
            "That theme file is too large.".to_string(),
        ));
    }
    library::write_export_file(target, text)
}

#[tauri::command]
pub async fn theme_import(app: tauri::AppHandle) -> Result<Option<String>, AppError> {
    use tauri_plugin_dialog::DialogExt;
    let mut builder = app.dialog().file().add_filter("Grapple theme", &["json"]);
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    let Some(picked) = builder.blocking_pick_file() else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| AppError::Internal("That theme file could not be read.".to_string()))?;
    let text = read_theme_file(&path)?;
    Ok(Some(text))
}

#[tauri::command]
pub async fn theme_export(
    app: tauri::AppHandle,
    name: String,
    text: String,
) -> Result<(), AppError> {
    use tauri_plugin_dialog::DialogExt;
    if text.len() > THEME_FILE_MAX_BYTES {
        return Err(AppError::Internal(
            "That theme file is too large.".to_string(),
        ));
    }
    let mut builder = app
        .dialog()
        .file()
        .set_file_name(suggested_theme_file_name(&name));
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    let Some(picked) = builder.blocking_save_file() else {
        return Ok(());
    };
    let target = picked
        .into_path()
        .map_err(|_| AppError::Internal("That theme file could not be saved.".to_string()))?;
    export_theme_file(&target, &text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_path(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grapple-theme-{name}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir.join("theme.json")
    }

    #[test]
    fn read_theme_file_allows_32_kb_and_refuses_a_larger_file() {
        let path = temp_path("size");
        std::fs::write(&path, "a".repeat(THEME_FILE_MAX_BYTES)).expect("write at limit");
        assert_eq!(
            read_theme_file(&path).expect("reads at limit").len(),
            THEME_FILE_MAX_BYTES
        );
        std::fs::write(&path, "a".repeat(THEME_FILE_MAX_BYTES + 1)).expect("write over limit");
        assert!(read_theme_file(&path).is_err());
        let _ = std::fs::remove_dir_all(path.parent().expect("parent"));
    }

    #[test]
    fn read_theme_file_refuses_text_that_is_not_utf8() {
        let path = temp_path("utf8");
        std::fs::write(&path, [0xff, 0xfe, 0x00, 0x80]).expect("write invalid utf8");
        assert!(read_theme_file(&path).is_err());
        let _ = std::fs::remove_dir_all(path.parent().expect("parent"));
    }

    #[test]
    fn suggested_theme_file_name_sanitizes_and_adds_the_suffix() {
        assert_eq!(suggested_theme_file_name("Moss"), "Moss.grapple-theme.json");
        assert_eq!(
            suggested_theme_file_name(".My/Theme: One\u{1}"),
            "My-Theme- One-.grapple-theme.json"
        );
        assert_eq!(suggested_theme_file_name("..."), "theme.grapple-theme.json");
    }

    #[test]
    fn export_theme_file_refuses_text_over_32_kb_and_writes_a_small_one() {
        let target = temp_path("export");
        assert!(export_theme_file(&target, &"a".repeat(THEME_FILE_MAX_BYTES + 1)).is_err());
        assert!(!target.exists());
        let text = "{\"grappleTheme\":1}\n";
        export_theme_file(&target, text).expect("writes");
        assert_eq!(std::fs::read_to_string(&target).expect("read"), text);
        let _ = std::fs::remove_dir_all(target.parent().expect("parent"));
    }
}
