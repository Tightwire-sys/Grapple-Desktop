use serde::Serialize;
use std::sync::Arc;
use tauri::Manager;

pub mod chat_export;
pub mod error;
pub mod file_export;
pub mod keys;
pub mod library;
pub mod links;
pub mod live_page;
pub mod mcp;
pub mod mcp_auth;
pub mod mcp_http;
pub mod ollama;
pub mod openrouter;
pub mod pdf;
pub mod send;
pub mod text;
pub mod theme_file;
pub mod updates;
pub mod web;
pub mod whisper;

#[derive(Serialize)]
pub struct AppInfo {
    pub name: String,
    pub version: String,
}

fn app_info_from(name: &str, version: &str) -> AppInfo {
    AppInfo {
        name: name.to_string(),
        version: version.to_string(),
    }
}

#[tauri::command]
fn app_info(app: tauri::AppHandle) -> AppInfo {
    let package = app.package_info();
    app_info_from(&package.name, &package.version.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(keys::KeychainStore::default())
        .manage(updates::UpdateStore::new(tauri::is_dev()))
        .manage(library::ImportRoots::default())
        .manage(library::SearchDocsState::default())
        .manage(library::SkillFindState::default())
        .manage(Arc::new(send::CancelState::default()))
        .manage(Arc::new(openrouter::SignInState::default()))
        .manage(Arc::new(whisper::VoiceState::default()))
        .manage(Arc::new(whisper::WhisperDownloadState::default()))
        .manage(mcp::McpState::default())
        .manage(live_page::LivePageState::default())
        .register_asynchronous_uri_scheme_protocol("page", live_page::protocol_handler)
        .setup(|app| {
            let window_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .cloned()
                .ok_or_else(|| {
                    std::io::Error::new(
                        std::io::ErrorKind::NotFound,
                        "The main window config is missing.",
                    )
                })?;
            let dev_url = app.config().build.dev_url.clone();
            let nav_app = app.handle().clone();
            let links_app = app.handle().clone();
            tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?
                .on_navigation(
                    move |url| match links::navigation_decision(url, dev_url.as_ref()) {
                        links::Navigation::Allow => true,
                        links::Navigation::OpenInBrowser => {
                            let _ = links::open_in_browser(&nav_app, url.as_str());
                            false
                        }
                        links::Navigation::Block => false,
                    },
                )
                .on_new_window(move |url, _features| {
                    links::new_window_response(url.as_str(), |link| {
                        links::open_in_browser(&links_app, link)
                    })
                })
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let state = window.state::<mcp::McpState>();
                mcp::shutdown(&state);
            }
        })
        .on_webview_event(|webview, event| {
            if webview.label() != "main" {
                return;
            }
            let tauri::WebviewEvent::DragDrop(drag) = event else {
                return;
            };
            let roots = webview.state::<library::ImportRoots>();
            match drag {
                tauri::DragDropEvent::Enter { .. } => roots.clear(),
                tauri::DragDropEvent::Drop { paths, .. } => roots.record(paths.clone()),
                _ => {}
            }
        })
        .invoke_handler({
            let handler: Box<dyn Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync> =
                Box::new(tauri::generate_handler![
                    app_info,
                    updates::update_check,
                    updates::update_state,
                    updates::update_restart,
                    openrouter::openrouter_sign_in,
                    openrouter::openrouter_sign_in_cancel,
                    openrouter::open_openrouter_keys,
                    openrouter::openrouter_models,
                    ollama::ollama_models,
                    ollama::ollama_show,
                    ollama::open_ollama_keys,
                    ollama::open_ollama_download,
                    keys::key_status,
                    keys::save_key,
                    keys::delete_key,
                    keys::search_key_status,
                    keys::search_key_set,
                    keys::search_key_clear,
                    send::send,
                    send::cancel_send,
                    web::web_fetch,
                    web::web_search_own,
                    whisper::whisper_models,
                    whisper::whisper_download,
                    whisper::whisper_download_cancel,
                    whisper::whisper_remove,
                    whisper::whisper_set_model,
                    whisper::whisper_transcribe,
                    pdf::pdf_build,
                    library::attachment_put,
                    library::attachment_put_path,
                    library::attachment_get,
                    library::attachment_pick,
                    library::library_root,
                    library::library_list,
                    library::library_cloud,
                    library::library_read,
                    library::library_fingerprint,
                    library::library_poll,
                    library::library_size,
                    library::library_read_bytes,
                    library::library_write,
                    library::library_put_bytes,
                    library::library_import_scan,
                    library::library_import_copy,
                    library::tool_write,
                    library::tool_search,
                    library::tool_search_validate,
                    library::tool_search_docs_pending,
                    library::tool_search_doc_put,
                    library::tool_search_doc_unreadable,
                    library::project_links,
                    library::link_path,
                    library::link_pick_folder,
                    library::link_relink,
                    library::link_unlink,
                    library::link_set_mode,
                    library::link_show_in_finder,
                    library::link_list,
                    library::link_cloud,
                    library::link_read,
                    library::link_fingerprint,
                    library::link_size,
                    library::link_read_bytes,
                    library::link_write,
                    library::link_put_bytes,
                    library::link_trash,
                    library::library_create_folder,
                    library::library_rename,
                    library::library_trash,
                    library::library_untrash,
                    library::library_trash_list,
                    library::library_trash_restore,
                    library::library_trash_delete,
                    library::library_trash_empty,
                    library::library_trash_purge,
                    library::undo_put,
                    library::undo_get,
                    library::library_layout_read,
                    library::library_layout_write,
                    library::library_desktop_read,
                    library::library_desktop_write,
                    library::setup_status,
                    library::setup_check_folder,
                    library::setup_prepare_folder,
                    library::profiles_read,
                    library::profiles_write,
                    library::drafts_read,
                    library::drafts_write,
                    library::profile_pick_folder,
                    library::settings_read,
                    library::settings_write,
                    library::memory_read,
                    library::memory_write,
                    library::notes_list,
                    library::notes_read,
                    library::notes_write,
                    library::notes_trash,
                    library::skills_list,
                    library::skills_read,
                    library::skills_write,
                    library::skills_trash,
                    library::skills_show_in_finder,
                    library::skills_find_claude,
                    library::skills_pick_folder,
                    library::skills_copy,
                    file_export::file_export,
                    file_export::file_reveal,
                    chat_export::chat_export,
                    theme_file::theme_import,
                    theme_file::theme_export,
                    links::open_link,
                    links::feedback_email,
                    mcp::mcp_list,
                    mcp::mcp_save_server,
                    mcp::mcp_toggle_server,
                    mcp::mcp_toggle_tool,
                    mcp::mcp_remove_server,
                    mcp::mcp_check_server,
                    mcp::mcp_server_ready,
                    mcp::mcp_call,
                    mcp::mcp_cancel_call,
                    mcp::mcp_import_candidates,
                    mcp::mcp_import_servers,
                    mcp::mcp_sign_in,
                    mcp::mcp_cancel_sign_in,
                    mcp::mcp_sign_out,
                    live_page::live_page_start,
                    live_page::live_page_bounds,
                    live_page::live_page_show,
                    live_page::live_page_surface,
                    live_page::live_page_stop
                ]);
            move |invoke: tauri::ipc::Invoke<tauri::Wry>| {
                if invoke.message.webview_ref().label() != "main" {
                    invoke.resolver.reject("Not allowed.");
                    return true;
                }
                handler(invoke)
            }
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|error| {
            eprintln!("error while running Grapple: {error}");
            std::process::exit(1);
        })
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                live_page::stop_on_exit(app_handle);
                let state = app_handle.state::<mcp::McpState>();
                mcp::shutdown(&state);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_info_from_keeps_name_and_version() {
        let info = app_info_from("Grapple", "0.1.0");
        assert_eq!(info.name, "Grapple");
        assert_eq!(info.version, "0.1.0");
    }

    #[test]
    fn app_info_serializes_as_expected() {
        let info = app_info_from("Grapple", "0.1.0");
        let serialized = serde_json::to_string(&info);
        assert_eq!(
            serialized.ok().as_deref(),
            Some(r#"{"name":"Grapple","version":"0.1.0"}"#)
        );
    }
}
