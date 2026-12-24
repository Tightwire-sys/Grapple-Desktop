use serde::Serialize;
use std::fmt;

#[derive(Clone)]
pub enum AppError {
    Internal(String),
    BadPath,
    NoKey,
    Keychain(String),
    HostNotAllowed(String),
    Network(String),
    Timeout,
    Cancelled,
    SignInCancelled,
    SignInTimedOut,
    SignInDenied,
    SignInFailed { status: u16 },
    OllamaNotRunning,
    BadAttachment(String),
    Voice(String),
    Web(String),
    TooLarge,
    BadPattern,
    NotDownloaded,
    DownloadFailed,
    NotFound,
    NotText,
}

impl AppError {
    pub fn kind(&self) -> &'static str {
        match self {
            AppError::Internal(_) => "internal",
            AppError::BadPath => "bad_path",
            AppError::NoKey => "no_key",
            AppError::Keychain(_) => "keychain",
            AppError::HostNotAllowed(_) => "host_not_allowed",
            AppError::Network(_) => "network",
            AppError::Timeout => "timeout",
            AppError::Cancelled => "cancelled",
            AppError::SignInCancelled => "sign_in_cancelled",
            AppError::SignInTimedOut => "sign_in_timed_out",
            AppError::SignInDenied => "sign_in_denied",
            AppError::SignInFailed { .. } => "sign_in_failed",
            AppError::OllamaNotRunning => "ollama_not_running",
            AppError::BadAttachment(_) => "bad_attachment",
            AppError::Voice(_) => "voice",
            AppError::Web(_) => "web",
            AppError::TooLarge => "too_large",
            AppError::BadPattern => "bad_pattern",
            AppError::NotDownloaded => "not_downloaded",
            AppError::DownloadFailed => "download_failed",
            AppError::NotFound => "not_found",
            AppError::NotText => "not_text",
        }
    }

    pub fn message(&self) -> String {
        match self {
            AppError::Internal(message) => message.clone(),
            AppError::BadPath => "That path is not inside the Grapple library.".to_string(),
            AppError::NoKey => "No API key is saved for Anthropic.".to_string(),
            AppError::Keychain(detail) => format!("The keychain could not be used: {detail}"),
            AppError::HostNotAllowed(host) => format!("Grapple cannot send requests to {host}."),
            AppError::Network(detail) => format!("The request failed: {detail}"),
            AppError::Timeout => "The request timed out.".to_string(),
            AppError::Cancelled => "The send was cancelled.".to_string(),
            AppError::SignInCancelled => "Sign-in was cancelled.".to_string(),
            AppError::SignInTimedOut => "Sign-in timed out. Try again.".to_string(),
            AppError::SignInDenied => "Sign-in was cancelled in the browser.".to_string(),
            AppError::SignInFailed { status } => {
                format!("OpenRouter didn't accept the sign-in (status {status}). Try again.")
            }
            AppError::OllamaNotRunning => {
                "Ollama isn't running on this Mac. Start it and try again.".to_string()
            }
            AppError::BadAttachment(message) => message.clone(),
            AppError::Voice(message) => message.clone(),
            AppError::Web(message) => message.clone(),
            AppError::TooLarge => "This file is too large to show here.".to_string(),
            AppError::BadPattern => "That pattern isn't valid.".to_string(),
            AppError::NotDownloaded => "This file is in iCloud and not on this Mac.".to_string(),
            AppError::DownloadFailed => {
                "Couldn't download this file from iCloud. Check your internet connection."
                    .to_string()
            }
            AppError::NotFound => "That skill or file doesn't exist.".to_string(),
            AppError::NotText => "That file isn't text.".to_string(),
        }
    }
}

// Written by hand so a Debug print can never include a message that holds a key.
impl fmt::Debug for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let name = match self {
            AppError::Internal(_) => "Internal",
            AppError::BadPath => "BadPath",
            AppError::NoKey => "NoKey",
            AppError::Keychain(_) => "Keychain",
            AppError::HostNotAllowed(_) => "HostNotAllowed",
            AppError::Network(_) => "Network",
            AppError::Timeout => "Timeout",
            AppError::Cancelled => "Cancelled",
            AppError::SignInCancelled => "SignInCancelled",
            AppError::SignInTimedOut => "SignInTimedOut",
            AppError::SignInDenied => "SignInDenied",
            AppError::SignInFailed { .. } => "SignInFailed",
            AppError::OllamaNotRunning => "OllamaNotRunning",
            AppError::BadAttachment(_) => "BadAttachment",
            AppError::Voice(_) => "Voice",
            AppError::Web(_) => "Web",
            AppError::TooLarge => "TooLarge",
            AppError::BadPattern => "BadPattern",
            AppError::NotDownloaded => "NotDownloaded",
            AppError::DownloadFailed => "DownloadFailed",
            AppError::NotFound => "NotFound",
            AppError::NotText => "NotText",
        };
        write!(f, "AppError::{name}")
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message())
    }
}

impl std::error::Error for AppError {}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        use serde::ser::SerializeStruct;

        let mut state = serializer.serialize_struct("AppError", 2)?;
        state.serialize_field("kind", self.kind())?;
        state.serialize_field("message", &self.message())?;
        state.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new_variants() -> Vec<(AppError, &'static str)> {
        vec![
            (AppError::BadPath, "bad_path"),
            (AppError::NoKey, "no_key"),
            (AppError::Keychain("detail".to_string()), "keychain"),
            (
                AppError::HostNotAllowed("api.example.com".to_string()),
                "host_not_allowed",
            ),
            (AppError::Network("detail".to_string()), "network"),
            (AppError::Timeout, "timeout"),
            (AppError::Cancelled, "cancelled"),
            (AppError::SignInCancelled, "sign_in_cancelled"),
            (AppError::SignInTimedOut, "sign_in_timed_out"),
            (AppError::SignInDenied, "sign_in_denied"),
            (AppError::SignInFailed { status: 403 }, "sign_in_failed"),
            (AppError::OllamaNotRunning, "ollama_not_running"),
            (
                AppError::BadAttachment("detail".to_string()),
                "bad_attachment",
            ),
            (AppError::Voice("detail".to_string()), "voice"),
            (AppError::TooLarge, "too_large"),
        ]
    }

    #[test]
    fn internal_error_serializes_with_kind_and_message() {
        let error = AppError::Internal("boom".to_string());
        let serialized = serde_json::to_string(&error);
        assert_eq!(
            serialized.ok().as_deref(),
            Some(r#"{"kind":"internal","message":"boom"}"#)
        );
    }

    #[test]
    fn internal_error_display_mentions_the_message() {
        let error = AppError::Internal("boom".to_string());
        assert!(error.to_string().contains("boom"));
    }

    #[test]
    fn each_new_variant_serializes_with_its_kind() {
        for (error, kind) in new_variants() {
            let value = serde_json::to_value(&error).expect("serializes");
            assert_eq!(value["kind"], kind);
            assert!(
                value["message"].as_str().is_some_and(|m| !m.is_empty()),
                "{kind} needs a user-facing message"
            );
            assert_eq!(error.to_string(), error.message());
        }
    }

    #[test]
    fn cancelled_error_is_cloneable_inside_send_events() {
        let error = AppError::Cancelled;
        let clone = error.clone();
        assert_eq!(clone.kind(), "cancelled");
    }

    #[test]
    fn debug_names_the_variant_and_never_its_message() {
        let error = AppError::Internal("sk-ant-TEST-0000".to_string());
        assert_eq!(format!("{error:?}"), "AppError::Internal");
        assert!(!format!("{error:?}").contains("sk-ant-TEST-0000"));
    }
}
