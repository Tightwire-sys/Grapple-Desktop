use crate::error::AppError;
use crate::library::{copy_file_to, resolve_root, safe_path};
use std::path::{Path, PathBuf};
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

/// Resolves one existing file inside the library root for Show in Finder and Export.
pub fn resolve_library_file(root: &Path, relative: &str) -> Result<PathBuf, AppError> {
    if relative.is_empty() {
        return Err(AppError::BadPath);
    }
    let target = safe_path(root, relative, false)?;
    if !target.is_file() {
        return Err(AppError::BadPath);
    }
    Ok(target)
}

/// Copies one library file byte for byte to a chosen target path.
pub fn export_file_to(root: &Path, relative: &str, target: &Path) -> Result<(), AppError> {
    let source = resolve_library_file(root, relative)?;
    copy_file_to(&source, target)
}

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
pub async fn file_export(app: tauri::AppHandle, path: String) -> Result<(), AppError> {
    use tauri_plugin_dialog::DialogExt;
    let app_for_source = app.clone();
    let source = blocking(move || {
        let root = resolve_root(&app_for_source)?;
        resolve_library_file(&root, &path)
    })
    .await?;
    let name = source
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "File".to_string());
    let mut builder = app.dialog().file().set_file_name(name);
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    let Some(picked) = builder.blocking_save_file() else {
        return Ok(());
    };
    let target = picked
        .into_path()
        .map_err(|_| AppError::Internal("That file could not be saved.".to_string()))?;
    blocking(move || copy_file_to(&source, &target)).await
}

#[tauri::command]
pub async fn file_reveal(app: tauri::AppHandle, path: String) -> Result<(), AppError> {
    let app_for_target = app.clone();
    let target = blocking(move || {
        let root = resolve_root(&app_for_target)?;
        resolve_library_file(&root, &path)
    })
    .await?;
    app.opener()
        .reveal_item_in_dir(&target)
        .map_err(|error| AppError::Internal(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_root(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "grapple-export-{name}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp root");
        dir
    }

    fn write_raw(root: &Path, name: &str, contents: &[u8]) {
        let path = root.join(name);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("parent");
        }
        std::fs::write(path, contents).expect("write raw");
    }

    #[test]
    fn export_and_reveal_refuse_paths_outside_the_library() {
        let root = temp_root("outside");
        write_raw(&root, "Project/notes.txt", b"inside");
        let outside = root
            .parent()
            .expect("parent")
            .join(format!("grapple-export-outside-{}.txt", std::process::id()));
        std::fs::write(&outside, "outside").expect("outside file");
        let target = root.join("picked.txt");

        for relative in [
            "../outside.txt",
            "../outside",
            "/etc/passwd",
            ".grapple/memory.md",
        ] {
            assert_eq!(
                export_file_to(&root, relative, &target)
                    .err()
                    .map(|error| error.kind()),
                Some("bad_path"),
                "export {relative}"
            );
            assert_eq!(
                resolve_library_file(&root, relative)
                    .err()
                    .map(|error| error.kind()),
                Some("bad_path"),
                "reveal {relative}"
            );
        }

        #[cfg(unix)]
        {
            let link = root.join("Project").join("link.txt");
            std::os::unix::fs::symlink(&outside, &link).expect("symlink");
            assert_eq!(
                export_file_to(&root, "Project/link.txt", &target)
                    .err()
                    .map(|error| error.kind()),
                Some("bad_path")
            );
            assert_eq!(
                resolve_library_file(&root, "Project/link.txt")
                    .err()
                    .map(|error| error.kind()),
                Some("bad_path")
            );
        }
        assert!(!target.exists());
        let _ = std::fs::remove_file(&outside);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn export_copies_the_exact_bytes_to_the_target() {
        let root = temp_root("copy");
        let bytes: &[u8] = &[0, 1, 255, 37, 80, 68, 70, 10, 0, 128];
        write_raw(&root, "Project/paper.pdf", bytes);
        let target = root.join("Saved copy.pdf");

        export_file_to(&root, "Project/paper.pdf", &target).expect("export");
        assert_eq!(std::fs::read(&target).expect("saved"), bytes);
        assert_eq!(
            std::fs::read(root.join("Project/paper.pdf")).expect("source"),
            bytes
        );
        let leftovers: Vec<_> = std::fs::read_dir(&root)
            .expect("dir")
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().starts_with(".tmp-"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn no_old_print_scheme_string_is_left_in_rust_sources() {
        let banned = ["grapple", "print"].join("-");
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut checked = 0;
        for entry in std::fs::read_dir(&src).expect("src dir") {
            let path = entry.expect("entry").path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("rs") {
                continue;
            }
            let text = std::fs::read_to_string(&path).expect("read source");
            assert!(
                !text.contains(&banned),
                "{} still mentions the old scheme",
                path.display()
            );
            checked += 1;
        }
        assert!(checked > 0);
    }
}
