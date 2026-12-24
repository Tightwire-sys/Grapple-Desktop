use crate::error::AppError;
use crate::text::encode_component;
use tauri::webview::NewWindowResponse;
use tauri_plugin_opener::OpenerExt;

pub const LINK_MAX_CHARS: usize = 2048;
pub const FEEDBACK_ADDRESS: &str = "team@tightwiresystems.com";
const FEEDBACK_SUBJECT: &str = "Grapple feedback";

/// The one feedback mailto address. The recipient and subject are fixed; only the app and macOS versions vary.
pub fn feedback_url(version: &str, macos: Option<&str>) -> String {
    let mut body = format!("\n\n\nGrapple {version}");
    if let Some(macos) = macos {
        body.push_str(&format!("\nmacOS {macos}"));
    }
    format!(
        "mailto:{FEEDBACK_ADDRESS}?subject={}&body={}",
        encode_component(FEEDBACK_SUBJECT),
        encode_component(&body)
    )
}

/// The one gate for links that leave the app window.
pub fn allowed_link(url: &str) -> Result<(), AppError> {
    crate::send::parse_web_link(url, LINK_MAX_CHARS).map(|_| ())
}

pub fn open_in_browser(app: &tauri::AppHandle, url: &str) -> Result<(), AppError> {
    open_checked(app, url, LINK_MAX_CHARS)
}

/// Sign-in addresses can be longer than an ordinary shared link.
pub fn open_auth_url(app: &tauri::AppHandle, url: &str) -> Result<(), AppError> {
    open_checked(app, url, 8192)
}

fn open_checked(app: &tauri::AppHandle, url: &str, max_chars: usize) -> Result<(), AppError> {
    let parsed = crate::send::parse_web_link(url, max_chars)?;
    app.opener()
        .open_url(parsed, None::<&str>)
        .map_err(|_| AppError::Internal("That link could not be opened.".to_string()))
}

/// A document never opens a Grapple window. Allowed web links open in the browser; always deny.
pub fn new_window_response<R: tauri::Runtime, F: FnOnce(&str) -> Result<(), AppError>>(
    url: &str,
    open: F,
) -> NewWindowResponse<R> {
    if allowed_link(url).is_ok() {
        let _ = open(url);
    }
    NewWindowResponse::Deny
}

#[derive(Debug, PartialEq, Eq)]
pub enum Navigation {
    Allow,
    OpenInBrowser,
    Block,
}

/// Decide what the main window does with a navigation request: stay, open the link in the browser, or refuse.
pub fn navigation_decision(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> Navigation {
    if navigation_allowed(url, dev_url) {
        Navigation::Allow
    } else if allowed_link(url.as_str()).is_ok() {
        Navigation::OpenInBrowser
    } else {
        Navigation::Block
    }
}

/// The main window stays on Grapple's own origin (the app scheme, or the dev server in development).
pub fn navigation_allowed(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    if matches!(url.as_str(), "about:srcdoc" | "about:blank") {
        return true;
    }
    if url.scheme() == "tauri" && url.host_str() == Some("localhost") {
        return true;
    }
    if cfg!(dev)
        && let Some(dev) = dev_url
        && url.scheme() == dev.scheme()
        && url.host_str() == dev.host_str()
        && url.port_or_known_default() == dev.port_or_known_default()
    {
        return true;
    }
    false
}

#[tauri::command]
pub fn open_link(app: tauri::AppHandle, url: String) -> Result<(), AppError> {
    open_in_browser(&app, &url)
}

#[tauri::command]
pub fn feedback_email(app: tauri::AppHandle) -> Result<(), AppError> {
    let version = app.package_info().version.to_string();
    let macos = crate::library::macos_version();
    app.opener()
        .open_url(feedback_url(&version, macos.as_deref()), None::<&str>)
        .map_err(|_| {
            AppError::Internal("Your mail app didn't open. Copy the address instead.".to_string())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_link_check_allows_only_http_and_https_up_to_the_limit() {
        assert!(allowed_link("https://example.com").is_ok());
        assert!(allowed_link("http://example.com/path?q=1").is_ok());
        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,x",
            "mailto:a@b.c",
            "myapp://localhost/x",
            "https://",
            "",
        ] {
            assert!(allowed_link(bad).is_err(), "{bad}");
        }
        let base = "https://example.com/";
        let exact = format!("{base}{}", "a".repeat(LINK_MAX_CHARS - base.len()));
        assert_eq!(exact.len(), LINK_MAX_CHARS);
        assert!(allowed_link(&exact).is_ok());
        let too_long = format!("{exact}a");
        assert_eq!(too_long.len(), LINK_MAX_CHARS + 1);
        assert!(allowed_link(&too_long).is_err());
    }

    #[test]
    fn the_new_window_handler_always_denies() {
        let mut opened = Vec::new();
        let response: NewWindowResponse<tauri::Wry> =
            new_window_response("https://example.com", |url| {
                opened.push(url.to_string());
                Ok(())
            });
        assert!(matches!(response, NewWindowResponse::Deny));
        assert_eq!(opened, vec!["https://example.com"]);

        let mut opened_bad = Vec::new();
        let response: NewWindowResponse<tauri::Wry> =
            new_window_response("javascript:alert(1)", |url| {
                opened_bad.push(url.to_string());
                Ok(())
            });
        assert!(matches!(response, NewWindowResponse::Deny));
        assert!(opened_bad.is_empty());
    }

    #[test]
    fn link_limit_matches_the_typescript_config() {
        let config = include_str!("../../src/core/config.ts");
        assert!(config.contains("export const LINK_MAX_CHARS = 2048;"));
        assert_eq!(LINK_MAX_CHARS, 2048);
    }

    #[test]
    fn feedback_url_has_the_exact_subject_and_body() {
        assert_eq!(
            feedback_url("0.1.0", Some("27.0")),
            "mailto:team@tightwiresystems.com?subject=Grapple%20feedback&body=%0A%0A%0AGrapple%200.1.0%0AmacOS%2027.0"
        );
        assert_eq!(
            feedback_url("0.1.0", None),
            "mailto:team@tightwiresystems.com?subject=Grapple%20feedback&body=%0A%0A%0AGrapple%200.1.0"
        );
        assert_eq!(
            feedback_url("1.0 beta+ü&/?", Some("14.5")),
            "mailto:team@tightwiresystems.com?subject=Grapple%20feedback&body=%0A%0A%0AGrapple%201.0%20beta%2B%C3%BC%26%2F%3F%0AmacOS%2014.5"
        );
    }

    #[test]
    fn open_link_and_allowed_link_still_refuse_mailto() {
        let mailto = feedback_url("0.1.0", Some("27.0"));
        for url in [mailto.as_str(), "mailto:a@b.c"] {
            assert!(allowed_link(url).is_err(), "{url}");
        }
    }

    #[test]
    fn feedback_address_matches_the_typescript_config() {
        let config = include_str!("../../src/core/config.ts");
        assert!(config.contains("export const FEEDBACK_ADDRESS = \"team@tightwiresystems.com\";"));
        assert_eq!(FEEDBACK_ADDRESS, "team@tightwiresystems.com");
    }

    #[test]
    fn navigation_decision_allows_the_app_and_opens_web_links_in_the_browser() {
        let decide =
            |value: &str| navigation_decision(&tauri::Url::parse(value).expect("url"), None);
        assert_eq!(decide("tauri://localhost"), Navigation::Allow);
        assert_eq!(decide("about:srcdoc"), Navigation::Allow);
        assert_eq!(decide("about:blank"), Navigation::Allow);
        assert_eq!(decide("https://example.com"), Navigation::OpenInBrowser);
        assert_eq!(
            decide("http://example.com/a?b=1"),
            Navigation::OpenInBrowser
        );
        for blocked in [
            "file:///x",
            "javascript:alert(1)",
            "data:text/html,x",
            "about:config",
            "mailto:a@b.c",
        ] {
            assert_eq!(decide(blocked), Navigation::Block, "{blocked}");
        }
        let base = "https://example.com/";
        let too_long = format!("{base}{}a", "a".repeat(LINK_MAX_CHARS - base.len()));
        assert_eq!(too_long.len(), LINK_MAX_CHARS + 1);
        assert_eq!(decide(&too_long), Navigation::Block);
    }

    #[test]
    fn navigation_allows_the_frame_about_urls_and_refuses_everything_else() {
        let allowed =
            |value: &str| navigation_allowed(&tauri::Url::parse(value).expect("url"), None);
        assert!(allowed("tauri://localhost"));
        assert!(allowed("about:srcdoc"));
        assert!(allowed("about:blank"));
        assert!(!allowed("about:config"));
        assert!(!allowed("https://example.com"));
        assert!(!allowed("file:///x"));
    }
}
