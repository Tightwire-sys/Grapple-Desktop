use crate::error::AppError;
use crate::library;
use crate::theme_file::clean_file_stem;
use std::path::Path;
use tauri::Manager;

pub const CHAT_EXPORT_MAX_BYTES: usize = 50 * 1024 * 1024;

/// Suggested Mac save name for an exported chat page.
pub fn suggested_chat_file_name(name: &str) -> String {
    format!("{}.html", clean_file_stem(name, "Chat"))
}

/// Writes one exported chat page, refusing text over 50 MB.
pub fn export_chat_file(target: &Path, text: &str) -> Result<(), AppError> {
    if text.len() > CHAT_EXPORT_MAX_BYTES {
        return Err(AppError::Internal(
            "That chat page is too large to save.".to_string(),
        ));
    }
    library::write_export_file(target, text)
}

#[tauri::command]
pub async fn chat_export(
    app: tauri::AppHandle,
    name: String,
    text: String,
) -> Result<bool, AppError> {
    use tauri_plugin_dialog::DialogExt;
    if text.len() > CHAT_EXPORT_MAX_BYTES {
        return Err(AppError::Internal(
            "That chat page is too large to save.".to_string(),
        ));
    }
    let mut builder = app
        .dialog()
        .file()
        .add_filter("Web page", &["html"])
        .set_file_name(suggested_chat_file_name(&name));
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    let Some(picked) = builder.blocking_save_file() else {
        return Ok(false);
    };
    let target = picked
        .into_path()
        .map_err(|_| AppError::Internal("That file could not be saved.".to_string()))?;
    export_chat_file(&target, &text)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_path(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grapple-chat-export-{name}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir.join("chat.html")
    }

    #[test]
    fn suggested_chat_file_name_sanitizes_and_uses_chat_for_an_empty_title() {
        assert_eq!(
            suggested_chat_file_name("Lisbon trip budget"),
            "Lisbon trip budget.html"
        );
        assert_eq!(
            suggested_chat_file_name(".My/Chat: One\u{1}"),
            "My-Chat- One-.html"
        );
        assert_eq!(suggested_chat_file_name(""), "Chat.html");
        assert_eq!(suggested_chat_file_name("..."), "Chat.html");
    }

    #[test]
    fn export_chat_file_refuses_over_50_mb_and_writes_a_small_page() {
        let target = temp_path("export");
        let too_large = "a".repeat(CHAT_EXPORT_MAX_BYTES + 1);
        assert_eq!(
            export_chat_file(&target, &too_large)
                .err()
                .map(|error| error.kind()),
            Some("internal")
        );
        assert!(!target.exists());
        let text = "<!doctype html><title>Hi</title>";
        export_chat_file(&target, text).expect("writes");
        assert_eq!(std::fs::read_to_string(&target).expect("read"), text);
        let leftovers: Vec<_> = std::fs::read_dir(target.parent().expect("parent"))
            .expect("dir")
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().starts_with(".tmp-"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = std::fs::remove_dir_all(target.parent().expect("parent"));
    }
}
