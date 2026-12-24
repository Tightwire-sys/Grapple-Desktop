use crate::error::AppError;
use crate::keys::{self, KeyStore};
use crate::mcp_http::{
    self, MCP_AUTH_MISMATCH_MESSAGE, MCP_BAD_CERTIFICATE_MESSAGE, MCP_NO_CONNECTION_MESSAGE,
    MCP_PKCE_MESSAGE, MCP_TIMEOUT_MESSAGE, MCP_WANTS_KEY_MESSAGE,
};
use crate::text::percent_decode;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

pub const MCP_AUTH_HTTP_TIMEOUT_MS: u64 = 15_000;
pub const MCP_AUTH_CALLBACK_TIMEOUT_MS: u64 = 300_000;
pub const MCP_AUTH_REVOKE_TIMEOUT_MS: u64 = 2_000;
pub const MCP_TOKEN_REFRESH_SKEW_MS: u64 = 60_000;
pub const MCP_TYPED_CLIENT_PORT: u16 = 47615;
const AUTH_JSON_MAX_BYTES: usize = 1_000_000;
const CALLBACK_PAGE: &str = "<!doctype html><html><head><meta charset=\"utf-8\"><title>Grapple</title></head><body><p>You're signed in. You can close this tab and go back to Grapple.</p></body></html>";
const FAILURE_PAGE: &str = "<!doctype html><html><head><meta charset=\"utf-8\"><title>Grapple</title></head><body><p>That didn't work. Go back to Grapple to try again.</p></body></html>";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct McpAuthPublic {
    pub issuer: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redirect_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization_endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub registration_endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revocation_endpoint: Option<String>,
    #[serde(default)]
    pub iss_parameter_supported: bool,
    #[serde(default)]
    pub token_auth_methods: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct McpSignInEntry {
    pub client_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_secret: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_auth_method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at_ms: Option<u64>,
    #[serde(default)]
    pub issuer: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redirect_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revocation_endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization_endpoint: Option<String>,
    #[serde(default)]
    pub has_signed_in: bool,
}

impl McpSignInEntry {
    fn usable_for(&self, public: &McpAuthPublic) -> bool {
        !self.client_id.is_empty() && self.issuer == public.issuer
    }
}

pub fn load_entry(store: &dyn KeyStore, id: &str) -> Result<Option<McpSignInEntry>, AppError> {
    let Some(raw) = keys::mcp_auth_get(store, id)? else {
        return Ok(None);
    };
    serde_json::from_str(&raw)
        .map(Some)
        .map_err(|_| AppError::Internal("A saved sign-in couldn't be read.".to_string()))
}

pub fn save_entry(store: &dyn KeyStore, id: &str, entry: &McpSignInEntry) -> Result<(), AppError> {
    let text = serde_json::to_string(entry)
        .map_err(|_| AppError::Internal("The sign-in couldn't be saved.".to_string()))?;
    keys::mcp_auth_set(store, id, &text)
}

pub fn delete_entry(store: &dyn KeyStore, id: &str) -> Result<(), AppError> {
    keys::mcp_auth_delete(store, id)
}

/// Saves or deletes one sign-in under the caller's file lock. `Ok(false)` means the
/// server changed or went away, so nothing was written.
pub type EntryStore<'a> = &'a dyn Fn(Option<&McpSignInEntry>) -> Result<bool, AppError>;

fn direct_store<'a>(
    store: &'a dyn KeyStore,
    id: &'a str,
) -> impl Fn(Option<&McpSignInEntry>) -> Result<bool, AppError> + 'a {
    move |entry| {
        match entry {
            Some(entry) => save_entry(store, id, entry)?,
            None => delete_entry(store, id)?,
        }
        Ok(true)
    }
}

/// The resource identifier sent to the sign-in service: the address without query or fragment.
pub fn resource_identifier(server_url: &str) -> String {
    match tauri::Url::parse(server_url) {
        Ok(mut url) => {
            url.set_query(None);
            url.set_fragment(None);
            url.as_str().to_string()
        }
        Err(_) => server_url
            .split(['?', '#'])
            .next()
            .unwrap_or(server_url)
            .to_string(),
    }
}

fn save_with(
    store: EntryStore<'_>,
    entry: Option<&McpSignInEntry>,
    cancel: Option<&AtomicBool>,
) -> Result<(), AppError> {
    if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
        return Err(AppError::SignInCancelled);
    }
    if store(entry)? {
        Ok(())
    } else {
        Err(AppError::Internal(
            "That server is gone or changed.".to_string(),
        ))
    }
}

/// Saves or deletes tokens for a refresh while the caller checks the server's address
/// and the refresh token that was used under its file lock.
pub trait TokenStoreGuard {
    fn save(&self, entry: &McpSignInEntry) -> Result<bool, AppError>;
    fn save_refresh(&self, entry: &McpSignInEntry, used_refresh: &str) -> Result<bool, AppError>;
    fn delete(&self, used_refresh: &str) -> Result<bool, AppError>;
}

struct DirectTokenGuard<'a> {
    store: &'a dyn KeyStore,
    id: &'a str,
}

impl TokenStoreGuard for DirectTokenGuard<'_> {
    fn save(&self, entry: &McpSignInEntry) -> Result<bool, AppError> {
        save_entry(self.store, self.id, entry)?;
        Ok(true)
    }

    fn save_refresh(&self, entry: &McpSignInEntry, _used_refresh: &str) -> Result<bool, AppError> {
        save_entry(self.store, self.id, entry)?;
        Ok(true)
    }

    fn delete(&self, _used_refresh: &str) -> Result<bool, AppError> {
        delete_entry(self.store, self.id)?;
        Ok(true)
    }
}

/// Removes tokens after a refused refresh, keeping the client registration.
pub fn clear_tokens_keep_registration(store: &dyn KeyStore, id: &str) -> Result<(), AppError> {
    let Some(mut entry) = load_entry(store, id)? else {
        return Ok(());
    };
    clear_tokens(&mut entry);
    save_entry(store, id, &entry)
}

#[derive(Clone, Copy, Debug)]
pub struct AuthLimits {
    pub http: Duration,
    pub callback: Duration,
    pub revoke: Duration,
}

impl Default for AuthLimits {
    fn default() -> Self {
        Self {
            http: Duration::from_millis(MCP_AUTH_HTTP_TIMEOUT_MS),
            callback: Duration::from_millis(MCP_AUTH_CALLBACK_TIMEOUT_MS),
            revoke: Duration::from_millis(MCP_AUTH_REVOKE_TIMEOUT_MS),
        }
    }
}

impl AuthLimits {
    fn http_ms(&self) -> u64 {
        self.http.as_millis().max(1).min(u128::from(u64::MAX)) as u64
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AuthChallenge {
    pub resource_metadata: Option<String>,
    pub scope: Option<String>,
    pub error: Option<String>,
}

/// Reads the Bearer challenge parameters without ever showing them in the UI.
pub fn parse_challenge(header: &str) -> AuthChallenge {
    let bytes = header.as_bytes();
    let mut out = AuthChallenge::default();
    let mut index = 0usize;
    while index < bytes.len() {
        while index < bytes.len()
            && !(bytes[index].is_ascii_alphanumeric()
                || bytes[index] == b'_'
                || bytes[index] == b'-')
        {
            index += 1;
        }
        let start = index;
        while index < bytes.len()
            && (bytes[index].is_ascii_alphanumeric()
                || bytes[index] == b'_'
                || bytes[index] == b'-')
        {
            index += 1;
        }
        let key = String::from_utf8_lossy(&bytes[start..index]).to_ascii_lowercase();
        if index >= bytes.len() || bytes[index] != b'=' {
            continue;
        }
        index += 1;
        let value = if index < bytes.len() && bytes[index] == b'"' {
            index += 1;
            let mut text = String::new();
            while index < bytes.len() {
                let byte = bytes[index];
                if byte == b'\\' && index + 1 < bytes.len() {
                    index += 1;
                    text.push(char::from(bytes[index]));
                    index += 1;
                    continue;
                }
                index += 1;
                if byte == b'"' {
                    break;
                }
                text.push(char::from(byte));
            }
            text
        } else {
            let value_start = index;
            while index < bytes.len() && bytes[index] != b',' && bytes[index] != b' ' {
                index += 1;
            }
            String::from_utf8_lossy(&bytes[value_start..index]).into_owned()
        };
        match key.as_str() {
            "resource_metadata" if out.resource_metadata.is_none() => {
                out.resource_metadata = Some(value);
            }
            "scope" if out.scope.is_none() => out.scope = Some(value),
            "error" if out.error.is_none() => out.error = Some(value),
            _ => {}
        }
    }
    out
}

pub fn scopes_from_text(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for part in text.split_whitespace() {
        if !part.is_empty() && !out.iter().any(|seen| seen == part) {
            out.push(part.to_string());
        }
    }
    out
}

#[derive(Clone, Debug)]
pub struct AuthDiscovery {
    pub public: McpAuthPublic,
    pub needs_client_id: bool,
    pub resource: String,
    pub challenge_scopes: Option<Vec<String>>,
    pub scopes_supported: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DiscoveryError {
    NotSupported,
    Message(String),
}

#[derive(Clone, Debug)]
struct AsMetadata {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: Option<String>,
    revocation_endpoint: Option<String>,
    scopes_supported: Vec<String>,
    iss_parameter_supported: bool,
    token_auth_methods: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ServiceFail {
    Mismatch,
    UnsafePkce,
    Other,
}

fn json_object(body: &str) -> Option<serde_json::Map<String, Value>> {
    serde_json::from_str::<Value>(body)
        .ok()?
        .as_object()
        .cloned()
}

fn string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn origin_path(url: &tauri::Url) -> (String, String) {
    (url.origin().ascii_serialization(), url.path().to_string())
}

fn path_parts(path: &str) -> Vec<&str> {
    path.split('/').filter(|part| !part.is_empty()).collect()
}

fn resource_matches(resource: &str, server: &str) -> bool {
    let (Ok(resource_url), Ok(server_url)) =
        (tauri::Url::parse(resource), tauri::Url::parse(server))
    else {
        return false;
    };
    let (res_origin, res_path) = origin_path(&resource_url);
    let (srv_origin, srv_path) = origin_path(&server_url);
    if res_origin != srv_origin {
        return false;
    }
    let res = path_parts(&res_path);
    let srv = path_parts(&srv_path);
    srv.len() >= res.len() && srv[..res.len()] == res[..]
}

fn well_known_resource_urls(server_url: &tauri::Url) -> Vec<String> {
    let mut out = Vec::new();
    let origin = server_url.origin().ascii_serialization();
    let path = server_url.path().trim_end_matches('/');
    if path.is_empty() {
        out.push(format!("{origin}/.well-known/oauth-protected-resource"));
    } else {
        out.push(format!(
            "{origin}/.well-known/oauth-protected-resource{path}"
        ));
        out.push(format!("{origin}/.well-known/oauth-protected-resource"));
    }
    out
}

fn well_known_as_urls(issuer: &tauri::Url) -> Vec<String> {
    let origin = issuer.origin().ascii_serialization();
    let path = issuer.path().trim_end_matches('/');
    if path.is_empty() {
        vec![
            format!("{origin}/.well-known/oauth-authorization-server"),
            format!("{origin}/.well-known/openid-configuration"),
        ]
    } else {
        vec![
            format!("{origin}/.well-known/oauth-authorization-server{path}"),
            format!("{origin}/.well-known/openid-configuration{path}"),
            format!("{origin}{path}/.well-known/openid-configuration"),
        ]
    }
}

fn fetch_json(
    url: &str,
    server_is_local: bool,
    limits: &AuthLimits,
) -> Result<(u16, String), DiscoveryError> {
    mcp_http::fetch_provided_json(url, server_is_local, limits.http_ms(), AUTH_JSON_MAX_BYTES)
        .map_err(|error| DiscoveryError::Message(error.message()))
}

fn fetch_as_metadata(
    issuer_raw: &str,
    server_is_local: bool,
    limits: &AuthLimits,
) -> Result<AsMetadata, ServiceFail> {
    let issuer_url = mcp_http::validate_provided_url(issuer_raw, server_is_local)
        .map_err(|_| ServiceFail::Mismatch)?;
    let urls = well_known_as_urls(&issuer_url);
    let mut saw_mismatch = false;
    for url in urls {
        let Ok((status, body)) = fetch_json(&url, server_is_local, limits) else {
            continue;
        };
        if !(200..300).contains(&status) {
            continue;
        }
        let Some(object) = json_object(&body) else {
            continue;
        };
        let Some(issuer) = object.get("issuer").and_then(Value::as_str) else {
            saw_mismatch = true;
            continue;
        };
        if issuer != issuer_raw {
            saw_mismatch = true;
            continue;
        }
        let pkce = string_array(object.get("code_challenge_methods_supported"));
        if !pkce.iter().any(|method| method == "S256") {
            return Err(ServiceFail::UnsafePkce);
        }
        let Some(authorization_endpoint) = object
            .get("authorization_endpoint")
            .and_then(Value::as_str)
            .map(ToString::to_string)
        else {
            continue;
        };
        let Some(token_endpoint) = object
            .get("token_endpoint")
            .and_then(Value::as_str)
            .map(ToString::to_string)
        else {
            continue;
        };
        let mut endpoints_ok = true;
        let mut optional_endpoint = |key: &str| -> Option<String> {
            let raw = object.get(key).and_then(Value::as_str)?;
            if mcp_http::validate_provided_url(raw, server_is_local).is_err() {
                endpoints_ok = false;
                return None;
            }
            Some(raw.to_string())
        };
        let registration_endpoint = optional_endpoint("registration_endpoint");
        let revocation_endpoint = optional_endpoint("revocation_endpoint");
        if mcp_http::validate_provided_url(&authorization_endpoint, server_is_local).is_err()
            || mcp_http::validate_provided_url(&token_endpoint, server_is_local).is_err()
            || !endpoints_ok
        {
            saw_mismatch = true;
            continue;
        }
        return Ok(AsMetadata {
            issuer: issuer.to_string(),
            authorization_endpoint,
            token_endpoint,
            registration_endpoint,
            revocation_endpoint,
            scopes_supported: string_array(object.get("scopes_supported")),
            iss_parameter_supported: object
                .get("authorization_response_iss_parameter_supported")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            token_auth_methods: string_array(object.get("token_endpoint_auth_methods_supported")),
        });
    }
    if saw_mismatch {
        Err(ServiceFail::Mismatch)
    } else {
        Err(ServiceFail::Other)
    }
}

/// Finds the sign-in service for a server. No saved value is sent to it.
pub fn discover_auth(
    server_url: &str,
    challenge_header: Option<&str>,
    server_is_local: bool,
    saved: Option<&McpAuthPublic>,
    saved_entry: Option<&McpSignInEntry>,
    limits: &AuthLimits,
) -> Result<AuthDiscovery, DiscoveryError> {
    let server = tauri::Url::parse(server_url)
        .map_err(|_| DiscoveryError::Message(MCP_AUTH_MISMATCH_MESSAGE.to_string()))?;
    let challenge = challenge_header.map(parse_challenge).unwrap_or_default();
    let (metadata_text, resource_url) =
        if let Some(resource_metadata) = &challenge.resource_metadata {
            let validated = mcp_http::validate_provided_url(resource_metadata, server_is_local)
                .map_err(|error| DiscoveryError::Message(error.message()))?;
            let (status, body) = fetch_json(validated.as_str(), server_is_local, limits)?;
            if !(200..300).contains(&status) {
                return Err(DiscoveryError::Message(
                    MCP_AUTH_MISMATCH_MESSAGE.to_string(),
                ));
            }
            (body, validated.as_str().to_string())
        } else {
            let mut found = None;
            for candidate in well_known_resource_urls(&server) {
                if let Ok((status, body)) = fetch_json(&candidate, server_is_local, limits)
                    && (200..300).contains(&status)
                {
                    found = Some((body, candidate));
                    break;
                }
            }
            match found {
                Some(pair) => pair,
                None => return Err(DiscoveryError::NotSupported),
            }
        };
    let _ = resource_url;
    let Some(metadata) = json_object(&metadata_text) else {
        return Err(DiscoveryError::Message(
            MCP_AUTH_MISMATCH_MESSAGE.to_string(),
        ));
    };
    let Some(resource) = metadata.get("resource").and_then(Value::as_str) else {
        return Err(DiscoveryError::Message(
            MCP_AUTH_MISMATCH_MESSAGE.to_string(),
        ));
    };
    if !resource_matches(resource, server_url) {
        return Err(DiscoveryError::Message(
            MCP_AUTH_MISMATCH_MESSAGE.to_string(),
        ));
    }
    let authorization_servers = string_array(metadata.get("authorization_servers"));
    if authorization_servers.is_empty() {
        return Err(DiscoveryError::Message(
            MCP_AUTH_MISMATCH_MESSAGE.to_string(),
        ));
    }
    let scopes_supported = string_array(metadata.get("scopes_supported"));
    let mut chosen = None;
    let mut any_insecure = false;
    let mut any_mismatch = false;
    for issuer in &authorization_servers {
        match fetch_as_metadata(issuer, server_is_local, limits) {
            Ok(found) => {
                chosen = Some(found);
                break;
            }
            Err(ServiceFail::UnsafePkce) => any_insecure = true,
            Err(ServiceFail::Mismatch) => any_mismatch = true,
            Err(ServiceFail::Other) => {}
        }
    }
    let selected = match chosen {
        Some(found) => found,
        None if any_insecure => {
            return Err(DiscoveryError::Message(MCP_PKCE_MESSAGE.to_string()));
        }
        None => {
            let _ = any_mismatch;
            return Err(DiscoveryError::Message(
                MCP_AUTH_MISMATCH_MESSAGE.to_string(),
            ));
        }
    };
    let mut scopes: Vec<String> = challenge
        .scope
        .as_deref()
        .map(scopes_from_text)
        .filter(|items| !items.is_empty())
        .unwrap_or_else(|| scopes_supported.clone());
    if let Some(old) = saved
        && old.issuer == selected.issuer
    {
        for scope in &old.scopes {
            if !scopes.contains(scope) {
                scopes.push(scope.clone());
            }
        }
    }
    if selected
        .scopes_supported
        .iter()
        .any(|scope| scope == "offline_access")
        && !scopes.iter().any(|scope| scope == "offline_access")
    {
        scopes.push("offline_access".to_string());
    }
    let redirect_port = saved_entry
        .filter(|entry| entry.issuer == selected.issuer)
        .and_then(|entry| entry.redirect_port)
        .or_else(|| {
            saved
                .filter(|old| old.issuer == selected.issuer)
                .and_then(|old| old.redirect_port)
        });
    let public = McpAuthPublic {
        issuer: selected.issuer.clone(),
        scopes,
        redirect_port,
        authorization_endpoint: Some(selected.authorization_endpoint.clone()),
        token_endpoint: Some(selected.token_endpoint.clone()),
        registration_endpoint: selected.registration_endpoint.clone(),
        revocation_endpoint: selected.revocation_endpoint.clone(),
        iss_parameter_supported: selected.iss_parameter_supported,
        token_auth_methods: selected.token_auth_methods.clone(),
    };
    let has_client = saved_entry
        .filter(|entry| entry.usable_for(&public))
        .is_some_and(|entry| !entry.client_id.is_empty());
    let needs_client_id = !has_client && public.registration_endpoint.is_none();
    Ok(AuthDiscovery {
        public,
        needs_client_id,
        resource: resource.to_string(),
        challenge_scopes: challenge.scope.as_deref().map(scopes_from_text),
        scopes_supported,
    })
}

pub fn authorization_server_host(
    public: Option<&McpAuthPublic>,
    entry: Option<&McpSignInEntry>,
) -> Option<String> {
    let endpoint = public
        .and_then(|item| item.authorization_endpoint.as_deref())
        .or_else(|| entry.and_then(|item| item.authorization_endpoint.as_deref()))?;
    tauri::Url::parse(endpoint)
        .ok()
        .and_then(|url| url.host_str().map(ToString::to_string))
}

/// What the settings list shows for an online server, or None when it needs no sign-in.
pub fn auth_state_for(
    public: Option<&McpAuthPublic>,
    entry: Option<&McpSignInEntry>,
    has_saved_key: bool,
) -> Option<&'static str> {
    if has_saved_key {
        return None;
    }
    let usable_entry = entry.filter(|item| public.is_none_or(|auth| item.issuer == auth.issuer));
    if let Some(entry) = usable_entry {
        if entry.access_token.is_some() || entry.refresh_token.is_some() {
            return Some("signed_in");
        }
        if entry.has_signed_in {
            return Some("sign_in_again");
        }
        if !entry.client_id.is_empty() {
            return Some("sign_in");
        }
    }
    let public = public?;
    if public.registration_endpoint.is_some() {
        Some("sign_in")
    } else {
        Some("needs_client_id")
    }
}

fn random_token(bytes: usize) -> Result<String, AppError> {
    let mut value = vec![0u8; bytes];
    getrandom::fill(&mut value)
        .map_err(|_| AppError::Internal("Grapple couldn't make a safe sign-in.".to_string()))?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(value))
}

fn pkce_challenge(verifier: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hasher.finalize())
}

fn encode_form_part(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(char::from(byte));
            }
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn form_encode(pairs: &[(&str, &str)]) -> String {
    let mut out = String::new();
    for (index, (key, value)) in pairs.iter().enumerate() {
        if index > 0 {
            out.push('&');
        }
        out.push_str(&encode_form_part(key));
        out.push('=');
        out.push_str(&encode_form_part(value));
    }
    out
}

fn clear_tokens(entry: &mut McpSignInEntry) {
    entry.access_token = None;
    entry.refresh_token = None;
    entry.expires_at_ms = None;
}

fn client_auth_pairs<'a>(
    entry: &'a McpSignInEntry,
    pairs: &mut Vec<(&'a str, &'a str)>,
) -> Option<(String, String)> {
    let method = entry.token_auth_method.clone().unwrap_or_else(|| {
        if entry.client_secret.is_some() {
            "client_secret_basic".to_string()
        } else {
            "none".to_string()
        }
    });
    let secret = entry.client_secret.as_deref();
    match method.as_str() {
        "client_secret_basic" => {
            let secret = secret.unwrap_or("");
            let raw = format!(
                "{}:{}",
                encode_form_part(&entry.client_id),
                encode_form_part(secret)
            );
            let encoded = base64::engine::general_purpose::STANDARD.encode(raw.as_bytes());
            Some((encoded, method))
        }
        "client_secret_post" => {
            pairs.push(("client_id", &entry.client_id));
            if let Some(secret) = secret {
                pairs.push(("client_secret", secret));
            }
            None
        }
        _ => {
            pairs.push(("client_id", &entry.client_id));
            None
        }
    }
}

fn token_request_headers(method: &str, basic: Option<String>) -> Vec<(String, String)> {
    let mut headers = vec![
        (
            "content-type".to_string(),
            "application/x-www-form-urlencoded".to_string(),
        ),
        ("accept".to_string(), "application/json".to_string()),
    ];
    if let Some(encoded) = basic {
        headers.push(("authorization".to_string(), format!("Basic {encoded}")));
    }
    let _ = method;
    headers
}

fn choose_auth_method(
    response_method: Option<&str>,
    has_secret: bool,
    supported: &[String],
) -> Option<String> {
    if !has_secret {
        return Some("none".to_string());
    }
    if let Some(method) = response_method {
        return Some(method.to_string());
    }
    if supported
        .iter()
        .any(|method| method == "client_secret_post")
        && !supported
            .iter()
            .any(|method| method == "client_secret_basic")
    {
        return Some("client_secret_post".to_string());
    }
    Some("client_secret_basic".to_string())
}

fn parse_token_response(
    body: &str,
    now: u64,
    previous_refresh: Option<String>,
) -> Option<(String, Option<String>, Option<u64>)> {
    let value: Value = serde_json::from_str(body).ok()?;
    let object = value.as_object()?;
    let access = object
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())?
        .to_string();
    if let Some(token_type) = object.get("token_type").and_then(Value::as_str)
        && !token_type.eq_ignore_ascii_case("bearer")
    {
        return None;
    }
    let refresh = object
        .get("refresh_token")
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .or(previous_refresh);
    let expires_at = object
        .get("expires_in")
        .and_then(Value::as_u64)
        .map(|seconds| now.saturating_add(seconds.saturating_mul(1000)));
    Some((access, refresh, expires_at))
}

pub struct SignInRequest<'a> {
    pub server_id: &'a str,
    pub server_url: &'a str,
    pub server_is_local: bool,
    pub challenge: Option<&'a str>,
    pub saved_auth: Option<&'a McpAuthPublic>,
    pub saved_entry: Option<&'a McpSignInEntry>,
    pub provided_client_id: Option<&'a str>,
    pub provided_client_secret: Option<&'a str>,
}

pub struct SignInEnv<'a> {
    pub open_browser: &'a dyn Fn(&str) -> Result<(), AppError>,
    pub now_ms: &'a dyn Fn() -> u64,
    pub limits: AuthLimits,
}

pub fn sign_in(
    store: &dyn KeyStore,
    request: &SignInRequest,
    cancel: &AtomicBool,
    env: &SignInEnv,
) -> Result<(McpAuthPublic, McpSignInEntry), AppError> {
    let saver = direct_store(store, request.server_id);
    sign_in_with_saver(request, cancel, env, &saver)
}

pub fn sign_in_with_saver(
    request: &SignInRequest,
    cancel: &AtomicBool,
    env: &SignInEnv,
    store_entry: EntryStore<'_>,
) -> Result<(McpAuthPublic, McpSignInEntry), AppError> {
    let discovery = discover_auth(
        request.server_url,
        request.challenge,
        request.server_is_local,
        request.saved_auth,
        request.saved_entry,
        &env.limits,
    )
    .map_err(|error| match error {
        DiscoveryError::NotSupported => AppError::Internal(MCP_WANTS_KEY_MESSAGE.to_string()),
        DiscoveryError::Message(message) => AppError::Internal(message),
    })?;
    let mut public = discovery.public.clone();
    let mut entry = request
        .saved_entry
        .filter(|item| item.issuer == public.issuer)
        .cloned()
        .unwrap_or_default();
    entry.issuer = public.issuer.clone();
    entry.scopes = public.scopes.clone();
    entry.token_endpoint = public.token_endpoint.clone();
    entry.revocation_endpoint = public.revocation_endpoint.clone();
    entry.authorization_endpoint = public.authorization_endpoint.clone();
    let provided_id = request
        .provided_client_id
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let listener: Option<TcpListener>;
    let port: u16;

    if let Some(client_id) = provided_id {
        let secret = request
            .provided_client_secret
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToString::to_string);
        entry.client_id = client_id.to_string();
        entry.client_secret = secret.clone();
        entry.token_auth_method =
            choose_auth_method(None, secret.is_some(), &public.token_auth_methods);
        entry.has_signed_in = entry.has_signed_in && entry.access_token.is_some();
        clear_tokens(&mut entry);
        port = MCP_TYPED_CLIENT_PORT;
        match TcpListener::bind(("127.0.0.1", port)) {
            Ok(bound) => listener = Some(bound),
            Err(_) => {
                return Err(AppError::Internal(format!(
                    "Another app is using port {MCP_TYPED_CLIENT_PORT}. Quit it and try again."
                )));
            }
        }
    } else if entry.usable_for(&public) && !entry.client_id.is_empty() {
        let saved_port = entry
            .redirect_port
            .or(public.redirect_port)
            .unwrap_or(MCP_TYPED_CLIENT_PORT);
        let had_registration = public.registration_endpoint.is_some();
        let bind_saved = TcpListener::bind(("127.0.0.1", saved_port));
        if let Ok(bound) = bind_saved {
            listener = Some(bound);
            port = saved_port;
        } else if had_registration {
            let bound = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| {
                AppError::Internal("Grapple couldn't listen for the sign-in.".to_string())
            })?;
            port = bound
                .local_addr()
                .map_err(|_| {
                    AppError::Internal("Grapple couldn't listen for the sign-in.".to_string())
                })?
                .port();
            listener = Some(bound);
            let redirect = format!("http://127.0.0.1:{port}/callback");
            let (new_entry, _) = register_client(
                &public,
                &redirect,
                request.server_is_local,
                &env.limits,
                port,
            )?;
            let old_signed_in = entry.has_signed_in;
            entry.client_id = new_entry.client_id;
            entry.client_secret = new_entry.client_secret;
            entry.token_auth_method = new_entry.token_auth_method;
            entry.has_signed_in = old_signed_in && entry.access_token.is_some();
            clear_tokens(&mut entry);
        } else if saved_port == MCP_TYPED_CLIENT_PORT {
            return Err(AppError::Internal(format!(
                "Another app is using port {MCP_TYPED_CLIENT_PORT}. Quit it and try again."
            )));
        } else {
            return Err(AppError::Internal(
                "Another app is using the sign-in port. Quit it and try again.".to_string(),
            ));
        }
    } else {
        clear_tokens(&mut entry);
        entry.has_signed_in = false;
        entry.client_id.clear();
        entry.client_secret = None;
        let Some(registration_endpoint) = public.registration_endpoint.clone() else {
            return Err(AppError::Internal(
                "Type the client ID its page gave you.".to_string(),
            ));
        };
        let _ = registration_endpoint;
        let bound = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| {
            AppError::Internal("Grapple couldn't listen for the sign-in.".to_string())
        })?;
        port = bound
            .local_addr()
            .map_err(|_| {
                AppError::Internal("Grapple couldn't listen for the sign-in.".to_string())
            })?
            .port();
        listener = Some(bound);
        let redirect = format!("http://127.0.0.1:{port}/callback");
        let (registered, _) = register_client(
            &public,
            &redirect,
            request.server_is_local,
            &env.limits,
            port,
        )?;
        entry.client_id = registered.client_id;
        entry.client_secret = registered.client_secret;
        entry.token_auth_method = registered.token_auth_method;
    }
    let listener = listener.ok_or_else(|| {
        AppError::Internal("Grapple couldn't listen for the sign-in.".to_string())
    })?;
    let _ = listener.set_nonblocking(true);
    public.redirect_port = Some(port);
    entry.redirect_port = Some(port);
    entry.token_endpoint = public.token_endpoint.clone();
    entry.revocation_endpoint = public.revocation_endpoint.clone();
    entry.authorization_endpoint = public.authorization_endpoint.clone();
    entry.scopes = public.scopes.clone();
    // Save the registration and port before opening the browser.
    if !entry.client_id.is_empty() {
        save_with(store_entry, Some(&entry), Some(cancel))?;
    }

    let verifier = random_token(32)?;
    let state = random_token(16)?;
    let challenge = pkce_challenge(&verifier);
    let authorization_endpoint = public
        .authorization_endpoint
        .clone()
        .ok_or_else(|| AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()))?;
    let mut auth_url = tauri::Url::parse(&authorization_endpoint)
        .map_err(|_| AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()))?;
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    {
        let mut query = auth_url.query_pairs_mut();
        query.append_pair("response_type", "code");
        query.append_pair("client_id", &entry.client_id);
        query.append_pair("redirect_uri", &redirect_uri);
        query.append_pair("state", &state);
        query.append_pair("code_challenge", &challenge);
        query.append_pair("code_challenge_method", "S256");
        let resource = resource_identifier(request.server_url);
        query.append_pair("resource", &resource);
        if !public.scopes.is_empty() {
            query.append_pair("scope", &public.scopes.join(" "));
        }
    }
    if cancel.load(Ordering::SeqCst) {
        return Err(AppError::SignInCancelled);
    }
    (env.open_browser)(auth_url.as_str())?;
    let now = (env.now_ms)();
    let deadline =
        now.saturating_add(env.limits.callback.as_millis().min(u128::from(u64::MAX)) as u64);
    let wait = CallbackWait {
        listener: &listener,
        port,
        expected_state: &state,
        expected_issuer: &public.issuer,
        iss_supported: public.iss_parameter_supported,
        cancel,
        now_ms: env.now_ms,
        deadline,
    };
    let (code, mut stream) = wait_for_callback(&wait)?;
    if cancel.load(Ordering::SeqCst) {
        write_page(&mut stream, 200, FAILURE_PAGE);
        return Err(AppError::SignInCancelled);
    }
    let exchange = CodeExchange {
        code: &code,
        redirect_uri: &redirect_uri,
        verifier: &verifier,
    };
    match exchange_code(
        store_entry,
        request,
        &mut public,
        &mut entry,
        &exchange,
        env,
        cancel,
    ) {
        Ok(()) => {
            write_page(&mut stream, 200, CALLBACK_PAGE);
            Ok((public, entry))
        }
        Err(error) => {
            write_page(&mut stream, 200, FAILURE_PAGE);
            Err(error)
        }
    }
}

struct CodeExchange<'a> {
    code: &'a str,
    redirect_uri: &'a str,
    verifier: &'a str,
}

fn exchange_code(
    store_entry: EntryStore<'_>,
    request: &SignInRequest,
    public: &mut McpAuthPublic,
    entry: &mut McpSignInEntry,
    exchange: &CodeExchange,
    env: &SignInEnv,
    cancel: &AtomicBool,
) -> Result<(), AppError> {
    let token_endpoint = public
        .token_endpoint
        .clone()
        .ok_or_else(|| AppError::Internal(MCP_AUTH_MISMATCH_MESSAGE.to_string()))?;
    let resource = resource_identifier(request.server_url);
    let mut pairs: Vec<(&str, &str)> = vec![
        ("grant_type", "authorization_code"),
        ("code", exchange.code),
        ("redirect_uri", exchange.redirect_uri),
        ("code_verifier", exchange.verifier),
        ("resource", &resource),
    ];
    let basic = client_auth_pairs(entry, &mut pairs);
    let headers = token_request_headers("POST", basic.map(|(encoded, _)| encoded));
    let body = form_encode(&pairs);
    let response = mcp_http::post_provided(
        &token_endpoint,
        request.server_is_local,
        &headers,
        body,
        env.limits.http_ms(),
        AUTH_JSON_MAX_BYTES,
    )?;
    if !(200..300).contains(&response.status) {
        return Err(AppError::Internal(
            "The sign-in service didn't accept the sign-in. Try again.".to_string(),
        ));
    }
    let text = String::from_utf8_lossy(&response.body).into_owned();
    let now = (env.now_ms)();
    let Some((access, refresh, expires_at)) = parse_token_response(&text, now, None) else {
        return Err(AppError::Internal(
            "The sign-in service didn't accept the sign-in. Try again.".to_string(),
        ));
    };
    entry.access_token = Some(access);
    entry.refresh_token = refresh;
    entry.expires_at_ms = expires_at;
    entry.has_signed_in = true;
    entry.issuer = public.issuer.clone();
    entry.scopes = public.scopes.clone();
    entry.redirect_port = public.redirect_port;
    entry.token_endpoint = public.token_endpoint.clone();
    entry.revocation_endpoint = public.revocation_endpoint.clone();
    entry.authorization_endpoint = public.authorization_endpoint.clone();
    save_with(store_entry, Some(entry), Some(cancel))?;
    Ok(())
}

fn register_client(
    public: &McpAuthPublic,
    redirect_uri: &str,
    server_is_local: bool,
    limits: &AuthLimits,
    port: u16,
) -> Result<(McpSignInEntry, u16), AppError> {
    let Some(endpoint) = public.registration_endpoint.as_deref() else {
        return Err(AppError::Internal(
            "Type the client ID its page gave you.".to_string(),
        ));
    };
    // The MCP pages prefer a public metadata file at a website. Grapple has no
    // website to host one yet, so it uses the registration endpoint instead.
    let body = serde_json::json!({
        "client_name": "Grapple",
        "application_type": "native",
        "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code", "refresh_token"],
        "redirect_uris": [redirect_uri],
    })
    .to_string();
    let headers = vec![
        ("content-type".to_string(), "application/json".to_string()),
        ("accept".to_string(), "application/json".to_string()),
    ];
    let response = mcp_http::post_provided(
        endpoint,
        server_is_local,
        &headers,
        body,
        limits.http_ms(),
        AUTH_JSON_MAX_BYTES,
    )?;
    if !(200..300).contains(&response.status) {
        return Err(AppError::Internal(
            "The sign-in service didn't let Grapple register. Try again.".to_string(),
        ));
    }
    let text = String::from_utf8_lossy(&response.body).into_owned();
    let Some(object) = json_object(&text) else {
        return Err(AppError::Internal(
            "The sign-in service didn't let Grapple register. Try again.".to_string(),
        ));
    };
    let Some(client_id) = object
        .get("client_id")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    else {
        return Err(AppError::Internal(
            "The sign-in service didn't let Grapple register. Try again.".to_string(),
        ));
    };
    let client_secret = object
        .get("client_secret")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string);
    let method = object
        .get("token_endpoint_auth_method")
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .or_else(|| choose_auth_method(None, client_secret.is_some(), &public.token_auth_methods));
    let entry = McpSignInEntry {
        client_id: client_id.to_string(),
        client_secret,
        token_auth_method: method,
        issuer: public.issuer.clone(),
        scopes: public.scopes.clone(),
        redirect_port: Some(port),
        token_endpoint: public.token_endpoint.clone(),
        revocation_endpoint: public.revocation_endpoint.clone(),
        authorization_endpoint: public.authorization_endpoint.clone(),
        has_signed_in: false,
        ..Default::default()
    };
    Ok((entry, port))
}

#[derive(Debug)]
enum CallbackRequest {
    Ignore,
    IssuerBad,
    Denied,
    Failure,
    Code(String),
}

fn query_pairs(query: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        out.push((percent_decode(name), percent_decode(value)));
    }
    out
}

fn query_value(pairs: &[(String, String)], name: &str) -> Option<String> {
    pairs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.clone())
}

fn parse_callback_request(
    raw: &str,
    port: u16,
    expected_state: &str,
    expected_issuer: &str,
    iss_supported: bool,
) -> CallbackRequest {
    let mut lines = raw.split("\r\n");
    let Some(request_line) = lines.next() else {
        return CallbackRequest::Ignore;
    };
    let mut parts = request_line.split_whitespace();
    let Some(method) = parts.next() else {
        return CallbackRequest::Ignore;
    };
    let Some(target) = parts.next() else {
        return CallbackRequest::Ignore;
    };
    if method != "GET" {
        return CallbackRequest::Ignore;
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if path != "/callback" {
        return CallbackRequest::Ignore;
    }
    let mut host_ok = false;
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.trim().eq_ignore_ascii_case("host")
        {
            host_ok = value
                .trim()
                .eq_ignore_ascii_case(&format!("127.0.0.1:{port}"));
        }
    }
    if !host_ok {
        return CallbackRequest::Ignore;
    }
    let pairs = query_pairs(query);
    if query_value(&pairs, "state").as_deref() != Some(expected_state) {
        return CallbackRequest::Ignore;
    }
    match query_value(&pairs, "iss") {
        Some(iss) => {
            if iss != expected_issuer {
                return CallbackRequest::IssuerBad;
            }
        }
        None if iss_supported => return CallbackRequest::IssuerBad,
        None => {}
    }
    if let Some(error) = query_value(&pairs, "error") {
        return if error == "access_denied" {
            CallbackRequest::Denied
        } else {
            CallbackRequest::Failure
        };
    }
    match query_value(&pairs, "code") {
        Some(code) if !code.is_empty() => CallbackRequest::Code(code),
        _ => CallbackRequest::Failure,
    }
}

fn read_request(stream: &mut TcpStream) -> String {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") || buffer.len() > 32_768 {
                    break;
                }
            }
        }
    }
    String::from_utf8_lossy(&buffer).into_owned()
}

fn write_page(stream: &mut TcpStream, status: u16, body: &str) {
    let status_text = match status {
        200 => "OK",
        400 => "Bad Request",
        _ => "Not Found",
    };
    let response = format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nContent-Security-Policy: default-src 'none'\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

struct CallbackWait<'a> {
    listener: &'a TcpListener,
    port: u16,
    expected_state: &'a str,
    expected_issuer: &'a str,
    iss_supported: bool,
    cancel: &'a AtomicBool,
    now_ms: &'a dyn Fn() -> u64,
    deadline: u64,
}

fn wait_for_callback(wait: &CallbackWait) -> Result<(String, TcpStream), AppError> {
    loop {
        if wait.cancel.load(Ordering::SeqCst) {
            return Err(AppError::SignInCancelled);
        }
        if (wait.now_ms)() >= wait.deadline {
            return Err(AppError::SignInTimedOut);
        }
        match wait.listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let raw = read_request(&mut stream);
                match parse_callback_request(
                    &raw,
                    wait.port,
                    wait.expected_state,
                    wait.expected_issuer,
                    wait.iss_supported,
                ) {
                    CallbackRequest::Ignore => {
                        write_page(&mut stream, 404, FAILURE_PAGE);
                        continue;
                    }
                    CallbackRequest::IssuerBad => {
                        write_page(&mut stream, 200, FAILURE_PAGE);
                        return Err(AppError::Internal(
                            "That didn't work. Go back to Grapple to try again.".to_string(),
                        ));
                    }
                    CallbackRequest::Denied => {
                        write_page(&mut stream, 200, FAILURE_PAGE);
                        return Err(AppError::SignInDenied);
                    }
                    CallbackRequest::Failure => {
                        write_page(&mut stream, 200, FAILURE_PAGE);
                        return Err(AppError::Internal(
                            "That didn't work. Go back to Grapple to try again.".to_string(),
                        ));
                    }
                    CallbackRequest::Code(code) => return Ok((code, stream)),
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => std::thread::sleep(Duration::from_millis(10)),
        }
    }
}

// ---------- Refresh and sign-out ----------

pub struct TokenGate {
    state: Mutex<GateState>,
    cv: Condvar,
}

struct GateState {
    busy: bool,
    generation: u64,
}

impl Default for TokenGate {
    fn default() -> Self {
        Self {
            state: Mutex::new(GateState {
                busy: false,
                generation: 0,
            }),
            cv: Condvar::new(),
        }
    }
}

impl TokenGate {
    fn finish(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.busy = false;
            state.generation = state.generation.wrapping_add(1);
            self.cv.notify_all();
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TokenError {
    SignInAgain,
    Network(String),
    Message(String),
}

impl TokenError {
    pub fn message(&self) -> String {
        match self {
            TokenError::SignInAgain => "Sign in again to use its tools.".to_string(),
            TokenError::Network(message) | TokenError::Message(message) => message.clone(),
        }
    }
}

fn expiring(entry: &McpSignInEntry, now: u64) -> bool {
    entry
        .expires_at_ms
        .is_some_and(|expires| expires <= now.saturating_add(MCP_TOKEN_REFRESH_SKEW_MS))
}

/// Loads a usable access token, refreshing it early or after a 401 when needed.
/// Only one refresh runs at a time per gate; new tokens are saved before use.
pub fn token_for_request(
    store: &dyn KeyStore,
    id: &str,
    server_url: &str,
    now: u64,
    failed_token: Option<&str>,
    gate: &TokenGate,
    limits: &AuthLimits,
) -> Result<Option<String>, TokenError> {
    let guard = DirectTokenGuard { store, id };
    let request = TokenRequest {
        store,
        id,
        server_url,
        now,
        failed_token,
        gate,
        limits,
    };
    token_for_request_with_saver(&request, &guard)
}

/// The inputs for one token lookup and refresh.
pub struct TokenRequest<'a> {
    pub store: &'a dyn KeyStore,
    pub id: &'a str,
    pub server_url: &'a str,
    pub now: u64,
    pub failed_token: Option<&'a str>,
    pub gate: &'a TokenGate,
    pub limits: &'a AuthLimits,
}

fn token_save_error(error: AppError) -> TokenError {
    TokenError::Message(error.message())
}

fn still_holds_refresh(
    store: &dyn KeyStore,
    id: &str,
    used_refresh: &str,
) -> Result<bool, TokenError> {
    let current = load_entry(store, id).map_err(token_save_error)?;
    Ok(current
        .as_ref()
        .and_then(|entry| entry.refresh_token.as_deref())
        == Some(used_refresh))
}

pub fn token_for_request_with_saver(
    request: &TokenRequest<'_>,
    guard: &dyn TokenStoreGuard,
) -> Result<Option<String>, TokenError> {
    let TokenRequest {
        store,
        id,
        server_url,
        now,
        failed_token,
        gate,
        limits,
    } = *request;
    let server_is_local = mcp_http::address_is_local(server_url);
    let resource = resource_identifier(server_url);
    loop {
        let entry = load_entry(store, id).map_err(token_save_error)?;
        let Some(entry) = entry else {
            if failed_token.is_some() {
                return Err(TokenError::SignInAgain);
            }
            return Ok(None);
        };
        let current = entry.access_token.clone();
        if let Some(failed) = failed_token {
            if current.as_deref() != Some(failed) && current.is_some() {
                return Ok(current);
            }
        } else if let Some(token) = current.as_deref()
            && !expiring(&entry, now)
        {
            return Ok(Some(token.to_string()));
        }
        let needs_refresh =
            failed_token.is_some() || entry.refresh_token.is_some() || current.is_some();
        if !needs_refresh {
            if entry.has_signed_in {
                return Err(TokenError::SignInAgain);
            }
            return Ok(None);
        }
        if entry.refresh_token.is_none() {
            if current.is_some() {
                let mut cleared = entry.clone();
                clear_tokens(&mut cleared);
                let _ = guard.save(&cleared);
                return Err(TokenError::SignInAgain);
            }
            if entry.has_signed_in {
                return Err(TokenError::SignInAgain);
            }
            return Ok(None);
        }
        let Ok(mut state) = gate.state.lock() else {
            return Err(TokenError::Message(
                "The sign-in is unavailable.".to_string(),
            ));
        };
        if state.busy {
            drop(gate.cv.wait(state));
            continue;
        }
        state.busy = true;
        drop(state);
        let fresh = load_entry(store, id).map_err(|error| {
            gate.finish();
            token_save_error(error)
        })?;
        let Some(mut fresh) = fresh else {
            gate.finish();
            return Ok(None);
        };
        let current = fresh.access_token.clone();
        if let Some(failed) = failed_token {
            if current.as_deref() != Some(failed) && current.is_some() {
                gate.finish();
                return Ok(current);
            }
        } else if let Some(token) = current.as_deref()
            && !expiring(&fresh, now)
        {
            gate.finish();
            return Ok(Some(token.to_string()));
        }
        let Some(token_endpoint) = fresh.token_endpoint.clone() else {
            clear_tokens(&mut fresh);
            let _ = guard.save(&fresh);
            gate.finish();
            return Err(TokenError::SignInAgain);
        };
        let Some(refresh_token) = fresh.refresh_token.clone() else {
            clear_tokens(&mut fresh);
            let _ = guard.save(&fresh);
            gate.finish();
            return Err(TokenError::SignInAgain);
        };
        let mut pairs: Vec<(&str, &str)> = vec![
            ("grant_type", "refresh_token"),
            ("refresh_token", &refresh_token),
            ("resource", &resource),
        ];
        let basic = client_auth_pairs(&fresh, &mut pairs);
        let headers = token_request_headers("POST", basic.map(|(encoded, _)| encoded));
        let body = form_encode(&pairs);
        let response = mcp_http::post_provided(
            &token_endpoint,
            server_is_local,
            &headers,
            body,
            limits.http_ms(),
            AUTH_JSON_MAX_BYTES,
        );
        match response {
            Err(error) => {
                gate.finish();
                let message = error.message();
                if message == MCP_TIMEOUT_MESSAGE
                    || message == MCP_NO_CONNECTION_MESSAGE
                    || message == MCP_BAD_CERTIFICATE_MESSAGE
                {
                    return Err(TokenError::Network(message));
                }
                return Err(TokenError::Network(
                    "Couldn't reach the sign-in service.".to_string(),
                ));
            }
            Ok(response) => {
                let status = response.status;
                let text = String::from_utf8_lossy(&response.body).into_owned();
                if (200..300).contains(&status) {
                    if let Some((access, refresh, expires_at)) =
                        parse_token_response(&text, now, fresh.refresh_token.clone())
                    {
                        if !still_holds_refresh(store, id, &refresh_token)
                            .inspect_err(|_| gate.finish())?
                        {
                            gate.finish();
                            return Err(TokenError::SignInAgain);
                        }
                        fresh.access_token = Some(access.clone());
                        fresh.refresh_token = refresh;
                        fresh.expires_at_ms = expires_at;
                        fresh.has_signed_in = true;
                        match guard.save_refresh(&fresh, &refresh_token) {
                            Ok(true) => {
                                gate.finish();
                                return Ok(Some(access));
                            }
                            Ok(false) => {
                                gate.finish();
                                return Err(TokenError::SignInAgain);
                            }
                            Err(error) => {
                                gate.finish();
                                return Err(token_save_error(error));
                            }
                        }
                    }
                    gate.finish();
                    return Err(TokenError::Network(
                        "The sign-in service had a problem.".to_string(),
                    ));
                }
                if status == 400 || status == 401 {
                    if text.contains("invalid_client") {
                        if !still_holds_refresh(store, id, &refresh_token)
                            .inspect_err(|_| gate.finish())?
                        {
                            gate.finish();
                            return Err(TokenError::SignInAgain);
                        }
                        let _ = guard.delete(&refresh_token);
                        gate.finish();
                        return Err(TokenError::SignInAgain);
                    }
                    if !still_holds_refresh(store, id, &refresh_token)
                        .inspect_err(|_| gate.finish())?
                    {
                        gate.finish();
                        return Err(TokenError::SignInAgain);
                    }
                    clear_tokens(&mut fresh);
                    let _ = guard.save_refresh(&fresh, &refresh_token);
                    gate.finish();
                    return Err(TokenError::SignInAgain);
                }
                gate.finish();
                return Err(TokenError::Network(format!(
                    "The sign-in service had a problem HTTP {status}."
                )));
            }
        }
    }
}

/// Revokes tokens when the service supports it, without waiting, then deletes the entry.
pub fn sign_out(
    store: &dyn KeyStore,
    id: &str,
    server_is_local: bool,
    limits: &AuthLimits,
) -> Result<Option<McpSignInEntry>, AppError> {
    let entry = load_entry(store, id)?;
    if let Some(entry) = &entry
        && let Some((endpoint, headers, body)) = revocation_request(entry)
    {
        let timeout_ms = limits.revoke.as_millis().max(1).min(u128::from(u64::MAX)) as u64;
        let _ = std::thread::spawn(move || {
            let _ = mcp_http::post_provided(
                &endpoint,
                server_is_local,
                &headers,
                body,
                timeout_ms,
                AUTH_JSON_MAX_BYTES,
            );
        });
    }
    delete_entry(store, id)?;
    Ok(entry)
}

pub type RevocationPlan = (String, Vec<(String, String)>, String);

/// The revocation request for an entry, shared with tests.
pub fn revocation_request(entry: &McpSignInEntry) -> Option<RevocationPlan> {
    let endpoint = entry.revocation_endpoint.clone()?;
    let token = entry
        .refresh_token
        .clone()
        .or_else(|| entry.access_token.clone())?;
    let hint = if entry.refresh_token.is_some() {
        "refresh_token"
    } else {
        "access_token"
    };
    let mut pairs: Vec<(&str, &str)> = vec![("token", &token), ("token_type_hint", hint)];
    let basic = client_auth_pairs(entry, &mut pairs);
    let headers = token_request_headers("POST", basic.map(|(encoded, _)| encoded));
    let body = form_encode(&pairs);
    Some((endpoint, headers, body))
}

pub fn callback_response(status: u16, signed_in: bool) -> String {
    let body = if signed_in {
        CALLBACK_PAGE
    } else {
        FAILURE_PAGE
    };
    let status_text = match status {
        200 => "OK",
        400 => "Bad Request",
        _ => "Not Found",
    };
    format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nContent-Security-Policy: default-src 'none'\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::{KeyStore, MemoryStore};
    use serde_json::json;
    use std::collections::HashMap;
    use std::io::Write;
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::sync::atomic::AtomicUsize;

    #[derive(Clone, Debug)]
    struct Seen {
        method: String,
        path: String,
        headers: Vec<(String, String)>,
        body: String,
    }

    impl Seen {
        fn header(&self, name: &str) -> Option<String> {
            self.headers
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.clone())
        }

        fn query_form(&self) -> HashMap<String, String> {
            let mut out = HashMap::new();
            for (name, value) in query_pairs(&self.body) {
                out.insert(name, value);
            }
            out
        }

        fn json(&self) -> Value {
            serde_json::from_str(&self.body).unwrap_or(Value::Null)
        }

        fn origin(&self) -> String {
            format!("http://{}", self.header("host").unwrap_or_default())
        }
    }

    struct TestServer {
        origin: String,
        port: u16,
        seen: Arc<Mutex<Vec<Seen>>>,
        stop: Arc<AtomicBool>,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl Drop for TestServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Ok(mut stream) = std::net::TcpStream::connect(("127.0.0.1", self.port)) {
                let _ = stream.write_all(b"\r\n\r\n");
            }
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }

    fn read_http(stream: &mut std::net::TcpStream) -> Option<Seen> {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 1024];
        loop {
            match stream.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    buffer.extend_from_slice(&chunk[..read]);
                    if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                        break;
                    }
                }
            }
        }
        if buffer.is_empty() {
            return None;
        }
        let text = String::from_utf8_lossy(&buffer).into_owned();
        let (head, rest) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
        let mut lines = head.split("\r\n");
        let request_line = lines.next().unwrap_or("");
        let mut parts = request_line.split_whitespace();
        let method = parts.next().unwrap_or("").to_string();
        let path = parts.next().unwrap_or("").to_string();
        let mut headers = Vec::new();
        for line in lines {
            if let Some((name, value)) = line.split_once(':') {
                headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
            }
        }
        let length = headers
            .iter()
            .find(|(name, _)| name == "content-length")
            .and_then(|(_, value)| value.parse::<usize>().ok())
            .unwrap_or(0);
        let mut body_bytes = rest.as_bytes().to_vec();
        while body_bytes.len() < length {
            match stream.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => body_bytes.extend_from_slice(&chunk[..read]),
            }
        }
        let body =
            String::from_utf8_lossy(&body_bytes[..body_bytes.len().min(length.max(rest.len()))])
                .trim_end_matches('\r')
                .to_string();
        Some(Seen {
            method,
            path,
            headers,
            body,
        })
    }

    fn start_server<F>(handler: F) -> TestServer
    where
        F: Fn(Seen, std::net::TcpStream) + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind server");
        let port = listener.local_addr().expect("addr").port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen_for_loop = Arc::clone(&seen);
        let stop = Arc::new(AtomicBool::new(false));
        let stop_for_loop = Arc::clone(&stop);
        let handle = std::thread::spawn(move || {
            while !stop_for_loop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let outcome =
                            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                let Some(request) = read_http(&mut stream) else {
                                    return;
                                };
                                seen_for_loop.lock().expect("seen").push(request.clone());
                                handler(request, stream);
                            }));
                        let _ = outcome;
                    }
                    Err(_) => {
                        std::thread::sleep(Duration::from_millis(2));
                    }
                }
            }
        });
        TestServer {
            origin: format!("http://127.0.0.1:{port}"),
            port,
            seen,
            stop,
            handle: Some(handle),
        }
    }

    fn respond(
        stream: &mut std::net::TcpStream,
        status: u16,
        headers: &[(&str, &str)],
        body: &str,
    ) {
        let reason = match status {
            200 => "OK",
            202 => "Accepted",
            400 => "Bad Request",
            404 => "Not Found",
            500 => "Internal Server Error",
            _ => "Status",
        };
        let mut text = format!("HTTP/1.1 {status} {reason}\r\n");
        for (name, value) in headers {
            text.push_str(&format!("{name}: {value}\r\n"));
        }
        text.push_str(&format!(
            "Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        ));
        let _ = stream.write_all(text.as_bytes());
        let _ = stream.flush();
    }

    fn respond_json(stream: &mut std::net::TcpStream, status: u16, body: impl Into<String>) {
        respond(
            stream,
            status,
            &[("Content-Type", "application/json")],
            &body.into(),
        );
    }

    fn fast_limits() -> AuthLimits {
        AuthLimits {
            http: Duration::from_secs(5),
            callback: Duration::from_secs(5),
            revoke: Duration::from_millis(500),
        }
    }

    fn url_encode(value: &str) -> String {
        let mut out = String::new();
        for byte in value.bytes() {
            match byte {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    out.push(char::from(byte));
                }
                _ => out.push_str(&format!("%{byte:02X}")),
            }
        }
        out
    }

    fn http_exchange(port: u16, raw: &str) -> String {
        let Ok(mut stream) = std::net::TcpStream::connect(("127.0.0.1", port)) else {
            return String::new();
        };
        let _ = stream.write_all(raw.as_bytes());
        let _ = stream.flush();
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut response = String::new();
        let _ = stream.read_to_string(&mut response);
        response
    }

    #[derive(Clone, Copy)]
    enum SimMode {
        Good,
        WrongFirst,
        WrongIssuer,
        MissingIssuer,
    }

    struct SimBrowser {
        url: Arc<Mutex<Option<String>>>,
        responses: std::sync::mpsc::Receiver<String>,
    }

    fn sim_browser(
        issuer: String,
        mode: SimMode,
    ) -> (SimBrowser, impl Fn(&str) -> Result<(), AppError>) {
        let url = Arc::new(Mutex::new(None));
        let url_in = Arc::clone(&url);
        let (tx, rx) = std::sync::mpsc::channel();
        let opener = move |auth_url: &str| -> Result<(), AppError> {
            *url_in.lock().expect("url") = Some(auth_url.to_string());
            let parsed = tauri::Url::parse(auth_url)
                .map_err(|_| AppError::Internal("bad url".to_string()))?;
            let mut state = String::new();
            let mut redirect = String::new();
            for (key, value) in parsed.query_pairs() {
                if key == "state" {
                    state = value.as_ref().to_string();
                }
                if key == "redirect_uri" {
                    redirect = value.as_ref().to_string();
                }
            }
            let issuer = issuer.clone();
            let tx = tx.clone();
            std::thread::spawn(move || {
                let redirect_url = tauri::Url::parse(&redirect).expect("redirect");
                let port = redirect_url.port().expect("port");
                let mut outputs = Vec::new();
                if let SimMode::WrongFirst = mode {
                    for (target, host) in [
                        (
                            format!("/elsewhere?state={state}"),
                            format!("127.0.0.1:{port}"),
                        ),
                        (
                            format!("/callback?state={state}"),
                            "127.0.0.1:1".to_string(),
                        ),
                        (
                            "/callback?state=bogus".to_string(),
                            format!("127.0.0.1:{port}"),
                        ),
                    ] {
                        let raw = format!(
                            "GET {target} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
                        );
                        outputs.push(http_exchange(port, &raw));
                    }
                }
                let query = match mode {
                    SimMode::WrongIssuer => format!(
                        "code=code-123&state={}&iss={}",
                        url_encode(&state),
                        url_encode("http://wrong.example/issuer")
                    ),
                    SimMode::MissingIssuer => {
                        format!("code=code-123&state={}", url_encode(&state))
                    }
                    _ => format!(
                        "code=code-123&state={}&iss={}",
                        url_encode(&state),
                        url_encode(&issuer)
                    ),
                };
                let raw = format!(
                    "GET /callback?{query} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
                );
                outputs.push(http_exchange(port, &raw));
                let _ = tx.send(outputs.join("\n@@@\n"));
            });
            Ok(())
        };
        (SimBrowser { url, responses: rx }, opener)
    }

    fn protected_metadata(origin: &str) -> String {
        json!({
            "resource": format!("{origin}/mcp"),
            "authorization_servers": [format!("{origin}/as")],
            "scopes_supported": ["mcp:read"]
        })
        .to_string()
    }

    fn as_metadata(origin: &str, issuer: &str) -> String {
        json!({
            "issuer": issuer,
            "authorization_endpoint": format!("{origin}/authorize"),
            "token_endpoint": format!("{origin}/token"),
            "registration_endpoint": format!("{origin}/register"),
            "revocation_endpoint": format!("{origin}/revoke"),
            "code_challenge_methods_supported": ["S256"],
            "scopes_supported": ["mcp:read", "offline_access"],
            "authorization_response_iss_parameter_supported": true
        })
        .to_string()
    }

    fn standard_auth_handler(request: Seen, mut stream: std::net::TcpStream) {
        let origin = request.origin();
        let path = request.path.split('?').next().unwrap_or("");
        match (request.method.as_str(), path) {
            ("GET", "/meta") => respond_json(&mut stream, 200, protected_metadata(&origin)),
            ("GET", "/.well-known/oauth-protected-resource/mcp") => {
                respond(&mut stream, 404, &[], "")
            }
            ("GET", "/.well-known/oauth-protected-resource") => {
                respond_json(&mut stream, 200, protected_metadata(&origin))
            }
            ("GET", "/.well-known/oauth-authorization-server/as") => respond_json(
                &mut stream,
                200,
                as_metadata(&origin, &format!("{origin}/as")),
            ),
            ("POST", "/register") => respond_json(
                &mut stream,
                201,
                json!({ "client_id": "grapple-client", "token_endpoint_auth_method": "none" })
                    .to_string(),
            ),
            ("POST", "/token") => respond_json(
                &mut stream,
                200,
                json!({
                    "access_token": "token-1111",
                    "refresh_token": "refresh-2222",
                    "token_type": "Bearer",
                    "expires_in": 3600
                })
                .to_string(),
            ),
            ("POST", "/revoke") => respond(&mut stream, 200, &[], ""),
            _ => respond(&mut stream, 404, &[], ""),
        }
    }

    #[test]
    fn stage87_auth_whole_sign_in_path_callback_page_and_request_shape() {
        let server = start_server(standard_auth_handler);
        let server_url = format!("{}/mcp", server.origin);
        let issuer = format!("{}/as", server.origin);
        let store = MemoryStore::default();
        let limits = fast_limits();
        let (browser, opener) = sim_browser(issuer.clone(), SimMode::WrongFirst);
        let now_fn = || 100_000u64;
        let env = SignInEnv {
            open_browser: &opener,
            now_ms: &now_fn,
            limits,
        };
        let cancel = AtomicBool::new(false);
        let challenge = format!(
            "Bearer resource_metadata=\"{}/meta\", scope=\"mcp:read\"",
            server.origin
        );
        let request = SignInRequest {
            server_id: "srv-1",
            server_url: &server_url,
            server_is_local: true,
            challenge: Some(&challenge),
            saved_auth: None,
            saved_entry: None,
            provided_client_id: None,
            provided_client_secret: None,
        };
        let (public, entry) = match sign_in(&store, &request, &cancel, &env) {
            Ok(value) => value,
            Err(error) => panic!("sign in: {}", error.message()),
        };
        assert_eq!(public.issuer, issuer);
        assert!(public.scopes.contains(&"mcp:read".to_string()));
        assert!(public.scopes.contains(&"offline_access".to_string()));
        let port = public.redirect_port.expect("redirect port");
        assert!(entry.access_token.is_some());
        assert_eq!(entry.refresh_token.as_deref(), Some("refresh-2222"));
        assert_eq!(entry.expires_at_ms, Some(100_000 + 3_600_000));
        assert!(entry.has_signed_in);
        let saved = load_entry(&store, "srv-1").expect("load").expect("entry");
        assert_eq!(saved.client_id, "grapple-client");
        assert_eq!(saved.access_token.as_deref(), Some("token-1111"));
        assert_eq!(saved.redirect_port, Some(port));
        let public_text = serde_json::to_string(&public).expect("public json");
        for secret in ["token-1111", "refresh-2222", "code-123", "grapple-client"] {
            assert!(!public_text.contains(secret), "public leaked {secret}");
        }

        let auth_url = browser.url.lock().expect("url").clone().expect("auth url");
        let parsed = tauri::Url::parse(&auth_url).expect("auth url parse");
        let query: HashMap<String, String> = parsed
            .query_pairs()
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect();
        assert_eq!(query.get("response_type").map(String::as_str), Some("code"));
        assert_eq!(
            query.get("client_id").map(String::as_str),
            Some("grapple-client")
        );
        assert_eq!(
            query.get("code_challenge_method").map(String::as_str),
            Some("S256")
        );
        assert_eq!(
            query.get("resource").map(String::as_str),
            Some(server_url.as_str())
        );
        assert_eq!(
            query.get("redirect_uri").map(String::as_str),
            Some(format!("http://127.0.0.1:{port}/callback").as_str())
        );
        assert!(
            query
                .get("scope")
                .is_some_and(|scope| scope.contains("mcp:read"))
        );
        assert!(query.contains_key("state"));

        let responses = browser
            .responses
            .recv_timeout(Duration::from_secs(5))
            .expect("callback response");
        let parts: Vec<&str> = responses.split("\n@@@\n").collect();
        assert_eq!(parts.len(), 4);
        for wrong in &parts[..3] {
            assert!(wrong.starts_with("HTTP/1.1 404"), "{wrong}");
            assert!(!wrong.contains("code-123"));
        }
        let success = parts[3];
        assert!(success.starts_with("HTTP/1.1 200"));
        assert!(success.contains("Cache-Control: no-store"));
        assert!(success.contains("Content-Security-Policy: default-src 'none'"));
        assert!(
            success.contains("You're signed in. You can close this tab and go back to Grapple.")
        );

        let seen = server.seen.lock().expect("seen").clone();
        let registration = seen
            .iter()
            .find(|item| item.path == "/register")
            .expect("register");
        let registration_json = registration.json();
        assert_eq!(registration_json["client_name"], "Grapple");
        assert_eq!(registration_json["application_type"], "native");
        assert_eq!(registration_json["token_endpoint_auth_method"], "none");
        assert_eq!(
            registration_json["grant_types"],
            json!(["authorization_code", "refresh_token"])
        );
        assert_eq!(
            registration_json["redirect_uris"],
            json!([format!("http://127.0.0.1:{port}/callback")])
        );
        let token = seen
            .iter()
            .find(|item| item.path == "/token")
            .expect("token");
        let form = token.query_form();
        assert_eq!(
            form.get("grant_type").map(String::as_str),
            Some("authorization_code")
        );
        assert_eq!(form.get("code").map(String::as_str), Some("code-123"));
        assert_eq!(
            form.get("client_id").map(String::as_str),
            Some("grapple-client")
        );
        assert_eq!(
            form.get("resource").map(String::as_str),
            Some(server_url.as_str())
        );
        let verifier = form.get("code_verifier").expect("verifier");
        assert_eq!(
            query.get("code_challenge").map(String::as_str),
            Some(pkce_challenge(verifier).as_str())
        );
        assert_eq!(
            form.get("redirect_uri").map(String::as_str),
            Some(format!("http://127.0.0.1:{port}/callback").as_str())
        );
        // Sign-in requests never carry the person's saved server key.
        for item in &seen {
            if item.path != "/token" && item.path != "/register" {
                assert!(
                    !item
                        .headers
                        .iter()
                        .any(|(name, value)| name.eq_ignore_ascii_case("authorization")
                            && value.contains("sk-ant-TEST-0000"))
                );
            }
        }
    }

    fn setup_discover_server(metadata_kind: &'static str) -> TestServer {
        start_server(move |request, mut stream| {
            let origin = request.origin();
            let path = request.path.split('?').next().unwrap_or("");
            match (request.method.as_str(), path) {
                ("GET", "/.well-known/oauth-protected-resource/mcp")
                    if metadata_kind == "both_places" =>
                {
                    respond(&mut stream, 404, &[], "")
                }
                ("GET", "/.well-known/oauth-protected-resource")
                    if metadata_kind == "both_places" =>
                {
                    respond_json(&mut stream, 200, protected_metadata(&origin))
                }
                ("GET", "/meta") => {
                    let mut body: Value =
                        serde_json::from_str(&protected_metadata(&origin)).expect("json");
                    match metadata_kind {
                        "resource_mismatch" => {
                            body["resource"] = json!(format!("{origin}/other"));
                        }
                        "second_service" => {
                            body["authorization_servers"] =
                                json!([format!("{origin}/as1"), format!("{origin}/as2")]);
                        }
                        _ => {}
                    }
                    respond_json(&mut stream, 200, body.to_string());
                }
                ("GET", "/.well-known/oauth-authorization-server/as") => {
                    let mut body: Value =
                        serde_json::from_str(&as_metadata(&origin, &format!("{origin}/as")))
                            .expect("json");
                    match metadata_kind {
                        "wrong_issuer" => {
                            body["issuer"] = json!(format!("{origin}/wrong"));
                        }
                        "no_pkce" => {
                            body.as_object_mut()
                                .expect("obj")
                                .remove("code_challenge_methods_supported");
                        }
                        "no_registration" => {
                            body.as_object_mut()
                                .expect("obj")
                                .remove("registration_endpoint");
                        }
                        _ => {}
                    }
                    respond_json(&mut stream, 200, body.to_string());
                }
                ("GET", "/.well-known/oauth-authorization-server/as1") => {
                    let mut body: Value =
                        serde_json::from_str(&as_metadata(&origin, &format!("{origin}/as1")))
                            .expect("json");
                    body["issuer"] = json!(format!("{origin}/bad"));
                    respond_json(&mut stream, 200, body.to_string());
                }
                ("GET", "/.well-known/oauth-authorization-server/as2") => {
                    respond_json(
                        &mut stream,
                        200,
                        as_metadata(&origin, &format!("{origin}/as2")),
                    );
                }
                _ => respond(&mut stream, 404, &[], ""),
            }
        })
    }

    #[test]
    fn stage87_auth_metadata_discovery_cases() {
        let limits = fast_limits();
        // Well-known path order: server path first, then root.
        let server = setup_discover_server("both_places");
        let server_url = format!("{}/mcp", server.origin);
        let discovery = match discover_auth(&server_url, None, true, None, None, &limits) {
            Ok(value) => value,
            Err(error) => panic!("discover: {error:?}"),
        };
        assert_eq!(discovery.public.issuer, format!("{}/as", server.origin));
        assert!(!discovery.needs_client_id);
        let paths: Vec<String> = server
            .seen
            .lock()
            .expect("seen")
            .iter()
            .map(|item| item.path.clone())
            .collect();
        let path_pos = paths
            .iter()
            .position(|path| path == "/.well-known/oauth-protected-resource/mcp")
            .expect("path well-known");
        let root_pos = paths
            .iter()
            .position(|path| path == "/.well-known/oauth-protected-resource")
            .expect("root well-known");
        assert!(path_pos < root_pos);
        assert!(
            paths
                .iter()
                .any(|path| path == "/.well-known/oauth-authorization-server/as")
        );

        // Resource metadata from the 401 header is used directly.
        let server = setup_discover_server("normal");
        let server_url = format!("{}/mcp", server.origin);
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        if let Err(error) = discover_auth(&server_url, Some(&challenge), true, None, None, &limits)
        {
            panic!("discover header: {error:?}");
        }
        let seen = server.seen.lock().expect("seen").clone();
        assert!(seen.iter().any(|item| item.path == "/meta"));
        assert!(!seen.iter().any(|item| {
            item.path
                .starts_with("/.well-known/oauth-protected-resource")
        }));

        // A resource that doesn't match the server's path.
        let server = setup_discover_server("resource_mismatch");
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        let error = discover_auth(
            &format!("{}/mcp", server.origin),
            Some(&challenge),
            true,
            None,
            None,
            &limits,
        )
        .expect_err("mismatch");
        assert_eq!(
            error,
            DiscoveryError::Message(MCP_AUTH_MISMATCH_MESSAGE.to_string())
        );

        // Wrong issuer.
        let server = setup_discover_server("wrong_issuer");
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        let error = discover_auth(
            &format!("{}/mcp", server.origin),
            Some(&challenge),
            true,
            None,
            None,
            &limits,
        )
        .expect_err("issuer");
        assert_eq!(
            error,
            DiscoveryError::Message(MCP_AUTH_MISMATCH_MESSAGE.to_string())
        );

        // No PKCE.
        let server = setup_discover_server("no_pkce");
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        let error = discover_auth(
            &format!("{}/mcp", server.origin),
            Some(&challenge),
            true,
            None,
            None,
            &limits,
        )
        .expect_err("pkce");
        assert_eq!(error, DiscoveryError::Message(MCP_PKCE_MESSAGE.to_string()));

        // Second service used when the first is bad.
        let server = setup_discover_server("second_service");
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        let discovery = discover_auth(
            &format!("{}/mcp", server.origin),
            Some(&challenge),
            true,
            None,
            None,
            &limits,
        )
        .expect("second service");
        assert_eq!(discovery.public.issuer, format!("{}/as2", server.origin));
        let paths: Vec<String> = server
            .seen
            .lock()
            .expect("seen")
            .iter()
            .map(|item| item.path.clone())
            .collect();
        assert!(paths.iter().any(|path| path.ends_with("/as1")));
        assert!(paths.iter().any(|path| path.ends_with("/as2")));

        // No registration endpoint: needs a client ID unless one is saved.
        let server = setup_discover_server("no_registration");
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        let discovery = discover_auth(
            &format!("{}/mcp", server.origin),
            Some(&challenge),
            true,
            None,
            None,
            &limits,
        )
        .expect("no registration");
        assert!(discovery.needs_client_id);
        let mut saved_entry = McpSignInEntry {
            client_id: "saved-client".to_string(),
            issuer: discovery.public.issuer.clone(),
            ..Default::default()
        };
        saved_entry.redirect_port = Some(47615);
        let discovery = discover_auth(
            &format!("{}/mcp", server.origin),
            Some(&challenge),
            true,
            None,
            Some(&saved_entry),
            &limits,
        )
        .expect("saved client id");
        assert!(!discovery.needs_client_id);
        let no_browser = |_: &str| -> Result<(), AppError> {
            Err(AppError::Internal("browser should not open".to_string()))
        };
        let now_fn = || 0u64;
        let env = SignInEnv {
            open_browser: &no_browser,
            now_ms: &now_fn,
            limits,
        };
        let request = SignInRequest {
            server_id: "no-reg",
            server_url: &format!("{}/mcp", server.origin),
            server_is_local: true,
            challenge: Some(&challenge),
            saved_auth: None,
            saved_entry: None,
            provided_client_id: None,
            provided_client_secret: None,
        };
        let error = sign_in(
            &MemoryStore::default(),
            &request,
            &AtomicBool::new(false),
            &env,
        )
        .expect_err("needs client id");
        assert_eq!(error.message(), "Type the client ID its page gave you.");

        // Private addresses from a public server are refused before connecting.
        let before = server.seen.lock().expect("seen").len();
        assert!(
            crate::mcp_http::fetch_provided_json(
                &format!("{}/meta", server.origin),
                false,
                limits.http_ms(),
                1024
            )
            .is_err()
        );
        assert_eq!(server.seen.lock().expect("seen").len(), before);
    }

    #[test]
    fn stage87_auth_secret_registration_issuer_checks_port_and_cancel_timeouts() {
        let limits = fast_limits();
        // Registration hands back a secret; basic auth is used at the token endpoint.
        let server = start_server(|request, mut stream| {
            let origin = request.origin();
            let path = request.path.split('?').next().unwrap_or("");
            match (request.method.as_str(), path) {
                ("GET", "/meta") => respond_json(&mut stream, 200, protected_metadata(&origin)),
                ("GET", "/.well-known/oauth-authorization-server/as") => {
                    let mut body: Value =
                        serde_json::from_str(&as_metadata(&origin, &format!("{origin}/as")))
                            .expect("json");
                    body["scope"] = json!(null);
                    respond_json(&mut stream, 200, body.to_string());
                }
                ("POST", "/register") => respond_json(
                    &mut stream,
                    201,
                    json!({
                        "client_id": "secret-client",
                        "client_secret": "sec-9999",
                        "token_endpoint_auth_method": "client_secret_basic"
                    })
                    .to_string(),
                ),
                ("POST", "/token") => respond_json(
                    &mut stream,
                    200,
                    json!({
                        "access_token": "secret-token",
                        "refresh_token": "secret-refresh",
                        "token_type": "Bearer",
                        "expires_in": 60
                    })
                    .to_string(),
                ),
                _ => respond(&mut stream, 404, &[], ""),
            }
        });
        let server_url = format!("{}/mcp", server.origin);
        let issuer = format!("{}/as", server.origin);
        let store = MemoryStore::default();
        let (browser, opener) = sim_browser(issuer.clone(), SimMode::Good);
        let now_fn = || 5_000u64;
        let env = SignInEnv {
            open_browser: &opener,
            now_ms: &now_fn,
            limits,
        };
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        let cancel = AtomicBool::new(false);
        let request = SignInRequest {
            server_id: "secret-srv",
            server_url: &server_url,
            server_is_local: true,
            challenge: Some(&challenge),
            saved_auth: None,
            saved_entry: None,
            provided_client_id: None,
            provided_client_secret: None,
        };
        let (public, entry) = match sign_in(&store, &request, &cancel, &env) {
            Ok(value) => value,
            Err(error) => panic!("secret flow: {}", error.message()),
        };
        assert_eq!(
            entry.token_auth_method.as_deref(),
            Some("client_secret_basic")
        );
        assert_eq!(entry.client_secret.as_deref(), Some("sec-9999"));
        let public_text = serde_json::to_string(&public).expect("public");
        assert!(!public_text.contains("sec-9999"));
        assert!(!public_text.contains("secret-token"));
        let _ = browser.responses.recv_timeout(Duration::from_secs(5));
        let seen = server.seen.lock().expect("seen").clone();
        let token = seen
            .iter()
            .find(|item| item.path == "/token")
            .expect("token");
        assert_eq!(
            token.header("authorization").as_deref(),
            Some("Basic c2VjcmV0LWNsaWVudDpzZWMtOTk5OQ==")
        );
        let form = token.query_form();
        assert!(!form.contains_key("client_secret"));

        // Missing or wrong iss is rejected before the token exchange.
        for mode in [SimMode::WrongIssuer, SimMode::MissingIssuer] {
            let server = start_server(|request, mut stream| {
                let origin = request.origin();
                let path = request.path.split('?').next().unwrap_or("");
                match (request.method.as_str(), path) {
                    ("GET", "/meta") => respond_json(&mut stream, 200, protected_metadata(&origin)),
                    ("GET", "/.well-known/oauth-authorization-server/as") => respond_json(
                        &mut stream,
                        200,
                        as_metadata(&origin, &format!("{origin}/as")),
                    ),
                    ("POST", "/register") => {
                        respond_json(&mut stream, 201, json!({ "client_id": "c" }).to_string())
                    }
                    ("POST", "/token") => respond_json(
                        &mut stream,
                        200,
                        json!({ "access_token": "t", "token_type": "Bearer" }).to_string(),
                    ),
                    _ => respond(&mut stream, 404, &[], ""),
                }
            });
            let server_url = format!("{}/mcp", server.origin);
            let issuer = format!("{}/as", server.origin);
            let store = MemoryStore::default();
            let (browser, opener) = sim_browser(issuer, mode);
            let now_fn = || 5_000u64;
            let env = SignInEnv {
                open_browser: &opener,
                now_ms: &now_fn,
                limits,
            };
            let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
            let cancel = AtomicBool::new(false);
            let request = SignInRequest {
                server_id: "issuer-srv",
                server_url: &server_url,
                server_is_local: true,
                challenge: Some(&challenge),
                saved_auth: None,
                saved_entry: None,
                provided_client_id: None,
                provided_client_secret: None,
            };
            let error = sign_in(&store, &request, &cancel, &env).expect_err("iss rejected");
            assert!(error.message().contains("That didn't work"));
            let response = browser
                .responses
                .recv_timeout(Duration::from_secs(5))
                .expect("failure page");
            assert!(response.contains("That didn't work. Go back to Grapple to try again."));
            assert!(response.contains("Cache-Control: no-store"));
            assert!(response.contains("Content-Security-Policy: default-src 'none'"));
            assert!(!response.contains("code-123"));
            assert!(
                !server
                    .seen
                    .lock()
                    .expect("seen")
                    .iter()
                    .any(|item| item.path == "/token")
            );
        }

        // Typed client ID port is always 47615; a taken port says so.
        let server = start_server(|request, mut stream| {
            let origin = request.origin();
            let challenge = format!("Bearer resource_metadata=\"{origin}/meta\"");
            let _ = challenge;
            let path = request.path.split('?').next().unwrap_or("");
            match (request.method.as_str(), path) {
                ("GET", "/meta") => respond_json(&mut stream, 200, protected_metadata(&origin)),
                ("GET", "/.well-known/oauth-authorization-server/as") => respond_json(
                    &mut stream,
                    200,
                    as_metadata(&origin, &format!("{origin}/as")),
                ),
                _ => respond(&mut stream, 404, &[], ""),
            }
        });
        if let Ok(_guard) = TcpListener::bind(("127.0.0.1", MCP_TYPED_CLIENT_PORT)) {
            let store = MemoryStore::default();
            let challenged = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
            let no_browser = |_: &str| -> Result<(), AppError> {
                Err(AppError::Internal("browser should not open".to_string()))
            };
            let now_fn = || 0u64;
            let env = SignInEnv {
                open_browser: &no_browser,
                now_ms: &now_fn,
                limits,
            };
            let request = SignInRequest {
                server_id: "typed",
                server_url: &format!("{}/mcp", server.origin),
                server_is_local: true,
                challenge: Some(&challenged),
                saved_auth: None,
                saved_entry: None,
                provided_client_id: Some("typed-client"),
                provided_client_secret: None,
            };
            let error = sign_in(&store, &request, &AtomicBool::new(false), &env).expect_err("port");
            assert_eq!(
                error.message(),
                "Another app is using port 47615. Quit it and try again."
            );
        }

        // Cancel ends the wait.
        let server = start_server(standard_auth_handler);
        let server_url = format!("{}/mcp", server.origin);
        let issuer = format!("{}/as", server.origin);
        let store = MemoryStore::default();
        let (browser, opener) = sim_browser(issuer, SimMode::Good);
        let now_fn = || 0u64;
        let cancel = AtomicBool::new(false);
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        let request = SignInRequest {
            server_id: "cancel-srv",
            server_url: &server_url,
            server_is_local: true,
            challenge: Some(&challenge),
            saved_auth: None,
            saved_entry: None,
            provided_client_id: None,
            provided_client_secret: None,
        };
        let opener_cancel = |url: &str| -> Result<(), AppError> {
            opener(url)?;
            cancel.store(true, Ordering::SeqCst);
            Ok(())
        };
        let env = SignInEnv {
            open_browser: &opener_cancel,
            now_ms: &now_fn,
            limits,
        };
        let error = sign_in(&store, &request, &cancel, &env).expect_err("cancel");
        assert_eq!(error.kind(), "sign_in_cancelled");
        let _ = browser;

        // Time running out uses the injected clock.
        let server = start_server(standard_auth_handler);
        let server_url = format!("{}/mcp", server.origin);
        let issuer = format!("{}/as", server.origin);
        let store = MemoryStore::default();
        let (_browser, opener) = sim_browser(issuer, SimMode::Good);
        let ticks = AtomicUsize::new(0);
        let now_fn = || (ticks.fetch_add(1, Ordering::SeqCst) as u64) * 10_000;
        let limits_short = AuthLimits {
            callback: Duration::from_millis(1_000),
            ..limits
        };
        let env = SignInEnv {
            open_browser: &opener,
            now_ms: &now_fn,
            limits: limits_short,
        };
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        let request = SignInRequest {
            server_id: "timeout-srv",
            server_url: &server_url,
            server_is_local: true,
            challenge: Some(&challenge),
            saved_auth: None,
            saved_entry: None,
            provided_client_id: None,
            provided_client_secret: None,
        };
        let error = sign_in(&store, &request, &AtomicBool::new(false), &env).expect_err("timeout");
        assert_eq!(error.kind(), "sign_in_timed_out");
    }

    #[test]
    fn stage87_auth_callback_validation_and_pages() {
        let port = 47615u16;
        let good = "GET /callback?code=abc&state=right&iss=http%3A%2F%2Fissuer HTTP/1.1\r\nHost: 127.0.0.1:47615\r\n\r\n";
        assert!(matches!(
            parse_callback_request(good, port, "right", "http://issuer", true),
            CallbackRequest::Code(code) if code == "abc"
        ));
        let cases = [
            (
                "POST /callback?code=abc&state=right HTTP/1.1\r\nHost: 127.0.0.1:47615\r\n\r\n",
                false,
            ),
            (
                "GET /other?code=abc&state=right HTTP/1.1\r\nHost: 127.0.0.1:47615\r\n\r\n",
                false,
            ),
            (
                "GET /callback?code=abc&state=wrong HTTP/1.1\r\nHost: 127.0.0.1:47615\r\n\r\n",
                false,
            ),
            (
                "GET /callback?code=abc&state=right HTTP/1.1\r\nHost: 127.0.0.1:1\r\n\r\n",
                false,
            ),
        ];
        for (raw, supported) in cases {
            assert!(matches!(
                parse_callback_request(raw, port, "right", "http://issuer", supported),
                CallbackRequest::Ignore
            ));
        }
        assert!(matches!(
            parse_callback_request(
                "GET /callback?code=abc&state=right&iss=wrong HTTP/1.1\r\nHost: 127.0.0.1:47615\r\n\r\n",
                port,
                "right",
                "http://issuer",
                false
            ),
            CallbackRequest::IssuerBad
        ));
        assert!(matches!(
            parse_callback_request(
                "GET /callback?code=abc&state=right HTTP/1.1\r\nHost: 127.0.0.1:47615\r\n\r\n",
                port,
                "right",
                "http://issuer",
                true
            ),
            CallbackRequest::IssuerBad
        ));
        assert!(matches!(
            parse_callback_request(
                "GET /callback?error=access_denied&state=right&iss=http%3A%2F%2Fissuer HTTP/1.1\r\nHost: 127.0.0.1:47615\r\n\r\n",
                port,
                "right",
                "http://issuer",
                true
            ),
            CallbackRequest::Denied
        ));
        assert!(matches!(
            parse_callback_request(
                "GET /callback?state=right&iss=http%3A%2F%2Fissuer HTTP/1.1\r\nHost: 127.0.0.1:47615\r\n\r\n",
                port,
                "right",
                "http://issuer",
                true
            ),
            CallbackRequest::Failure
        ));
        let success = callback_response(200, true);
        assert!(success.contains("Cache-Control: no-store"));
        assert!(success.contains("Content-Security-Policy: default-src 'none'"));
        assert!(
            success.contains("You're signed in. You can close this tab and go back to Grapple.")
        );
        let failure = callback_response(200, false);
        assert!(failure.contains("That didn't work. Go back to Grapple to try again."));
        assert!(!failure.contains("code="));

        let challenge = parse_challenge(
            "Bearer error=\"insufficient_scope\", scope=\"files:read files:write\", resource_metadata=\"https://a/meta\"",
        );
        assert_eq!(challenge.error.as_deref(), Some("insufficient_scope"));
        assert_eq!(challenge.scope.as_deref(), Some("files:read files:write"));
        assert_eq!(
            challenge.resource_metadata.as_deref(),
            Some("https://a/meta")
        );
        assert_eq!(
            scopes_from_text("a b a"),
            vec!["a".to_string(), "b".to_string()]
        );
    }

    fn entry_for(
        origin: &str,
        access: &str,
        refresh: &str,
        expires_at: Option<u64>,
    ) -> McpSignInEntry {
        McpSignInEntry {
            client_id: "client-1".to_string(),
            token_auth_method: Some("none".to_string()),
            access_token: Some(access.to_string()),
            refresh_token: Some(refresh.to_string()),
            expires_at_ms: expires_at,
            issuer: format!("{origin}/as"),
            token_endpoint: Some(format!("{origin}/token")),
            has_signed_in: true,
            ..Default::default()
        }
    }

    #[test]
    fn stage87_refresh_early_after_401_single_flight_save_first_refused_and_no_network() {
        let token_calls = Arc::new(AtomicUsize::new(0));
        let calls_handler = Arc::clone(&token_calls);
        let server = start_server(move |request, mut stream| {
            let path = request.path.split('?').next().unwrap_or("");
            if path == "/token" {
                calls_handler.fetch_add(1, Ordering::SeqCst);
                respond_json(
                    &mut stream,
                    200,
                    json!({
                        "access_token": "new-access",
                        "refresh_token": "refresh-2",
                        "token_type": "Bearer",
                        "expires_in": 3600
                    })
                    .to_string(),
                );
            } else {
                respond(&mut stream, 404, &[], "");
            }
        });
        let server_url = format!("{}/mcp", server.origin);
        let limits = fast_limits();

        // Early refresh when under a minute is left.
        let store = MemoryStore::default();
        let entry = entry_for(&server.origin, "old-access", "refresh-1", Some(30_000));
        save_entry(&store, "srv", &entry).expect("save");
        let gate = TokenGate::default();
        let token = token_for_request(&store, "srv", &server_url, 0, None, &gate, &limits)
            .expect("early refresh")
            .expect("token");
        assert_eq!(token, "new-access");
        let updated = load_entry(&store, "srv").expect("load").expect("entry");
        assert_eq!(updated.access_token.as_deref(), Some("new-access"));
        assert_eq!(updated.refresh_token.as_deref(), Some("refresh-2"));
        assert_eq!(updated.expires_at_ms, Some(3_600_000));
        assert_eq!(token_calls.load(Ordering::SeqCst), 1);

        // Refresh after a 401 even when not near expiry.
        let store = MemoryStore::default();
        let entry = entry_for(
            &server.origin,
            "old-access",
            "refresh-1",
            Some(1_000_000_000),
        );
        save_entry(&store, "srv", &entry).expect("save");
        let gate = TokenGate::default();
        let token = token_for_request(
            &store,
            "srv",
            &server_url,
            0,
            Some("old-access"),
            &gate,
            &limits,
        )
        .expect("after 401")
        .expect("token");
        assert_eq!(token, "new-access");
        assert_eq!(token_calls.load(Ordering::SeqCst), 2);

        // Two calls at once cause one refresh.
        let before = token_calls.load(Ordering::SeqCst);
        let store = Arc::new(MemoryStore::default());
        let entry = entry_for(&server.origin, "old-access", "refresh-1", Some(0));
        save_entry(store.as_ref(), "srv", &entry).expect("save");
        let gate = Arc::new(TokenGate::default());
        let mut threads = Vec::new();
        for _ in 0..2 {
            let store = Arc::clone(&store);
            let gate = Arc::clone(&gate);
            let server_url = server_url.clone();
            threads.push(std::thread::spawn(move || {
                token_for_request(
                    store.as_ref(),
                    "srv",
                    &server_url,
                    100_000,
                    None,
                    &gate,
                    &limits,
                )
            }));
        }
        for thread in threads {
            let token = thread
                .join()
                .expect("join")
                .expect("refresh")
                .expect("token");
            assert_eq!(token, "new-access");
        }
        assert_eq!(token_calls.load(Ordering::SeqCst), before + 1);

        // Refused refresh deletes the tokens and keeps the registration.
        let refused = start_server(|_request, mut stream| {
            respond_json(
                &mut stream,
                400,
                json!({ "error": "invalid_grant" }).to_string(),
            );
        });
        let store = MemoryStore::default();
        let entry = entry_for(
            &refused.origin,
            "old-access",
            "refresh-1",
            Some(1_000_000_000),
        );
        save_entry(&store, "srv", &entry).expect("save");
        let gate = TokenGate::default();
        let error = token_for_request(
            &store,
            "srv",
            &format!("{}/mcp", refused.origin),
            0,
            Some("old-access"),
            &gate,
            &limits,
        )
        .expect_err("refused");
        assert_eq!(error, TokenError::SignInAgain);
        let kept = load_entry(&store, "srv").expect("load").expect("entry");
        assert_eq!(kept.client_id, "client-1");
        assert!(kept.access_token.is_none());
        assert!(kept.refresh_token.is_none());
        assert!(kept.expires_at_ms.is_none());
        assert_eq!(
            auth_state_for(None, Some(&kept), false),
            Some("sign_in_again")
        );

        // No network keeps everything.
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        drop(listener);
        let store = MemoryStore::default();
        let entry = McpSignInEntry {
            token_endpoint: Some(format!("http://127.0.0.1:{port}/token")),
            ..entry_for(
                "http://127.0.0.1:9",
                "old-access",
                "refresh-1",
                Some(1_000_000_000),
            )
        };
        save_entry(&store, "srv", &entry).expect("save");
        let gate = TokenGate::default();
        let error = token_for_request(
            &store,
            "srv",
            "http://127.0.0.1:9/mcp",
            0,
            Some("old-access"),
            &gate,
            &limits,
        )
        .expect_err("network");
        assert!(matches!(error, TokenError::Network(_)));
        let kept = load_entry(&store, "srv").expect("load").expect("entry");
        assert_eq!(kept.access_token.as_deref(), Some("old-access"));
        assert_eq!(kept.refresh_token.as_deref(), Some("refresh-1"));

        // Tokens are saved before they are returned.
        struct FailAuthSet {
            inner: MemoryStore,
        }
        impl KeyStore for FailAuthSet {
            fn get(&self, provider: &str) -> Result<Option<String>, AppError> {
                self.inner.get(provider)
            }
            fn set(&self, provider: &str, key: &str) -> Result<(), AppError> {
                if provider.starts_with("mcp-auth:") {
                    return Err(AppError::Internal("keychain full".to_string()));
                }
                self.inner.set(provider, key)
            }
            fn delete(&self, provider: &str) -> Result<(), AppError> {
                self.inner.delete(provider)
            }
        }
        let success = start_server(|_request, mut stream| {
            respond_json(
                &mut stream,
                200,
                json!({
                    "access_token": "new-access",
                    "token_type": "Bearer",
                    "expires_in": 3600
                })
                .to_string(),
            );
        });
        let inner = MemoryStore::default();
        let entry = entry_for(
            &success.origin,
            "old-access",
            "refresh-1",
            Some(1_000_000_000),
        );
        save_entry(&inner, "srv", &entry).expect("save");
        let store = FailAuthSet { inner };
        let gate = TokenGate::default();
        let error = token_for_request(
            &store,
            "srv",
            &format!("{}/mcp", success.origin),
            0,
            Some("old-access"),
            &gate,
            &limits,
        )
        .expect_err("save failed");
        assert!(matches!(error, TokenError::Message(_)));
    }

    #[test]
    fn stage87_saved_port_taken_registers_again_with_a_new_one() {
        let server = start_server(standard_auth_handler);
        let server_url = format!("{}/mcp", server.origin);
        let issuer = format!("{}/as", server.origin);
        let occupied = TcpListener::bind("127.0.0.1:0").expect("occupy port");
        let occupied_port = occupied.local_addr().expect("addr").port();
        let store = MemoryStore::default();
        let saved = McpSignInEntry {
            client_id: "old-client".to_string(),
            token_auth_method: Some("none".to_string()),
            issuer: issuer.clone(),
            redirect_port: Some(occupied_port),
            token_endpoint: Some(format!("{}/token", server.origin)),
            authorization_endpoint: Some(format!("{}/authorize", server.origin)),
            has_signed_in: false,
            ..Default::default()
        };
        save_entry(&store, "srv", &saved).expect("save saved");
        let limits = fast_limits();
        let (browser, opener) = sim_browser(issuer, SimMode::Good);
        let now_fn = || 0u64;
        let env = SignInEnv {
            open_browser: &opener,
            now_ms: &now_fn,
            limits,
        };
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        let request = SignInRequest {
            server_id: "srv",
            server_url: &server_url,
            server_is_local: true,
            challenge: Some(&challenge),
            saved_auth: None,
            saved_entry: Some(&saved),
            provided_client_id: None,
            provided_client_secret: None,
        };
        let (public, entry) = match sign_in(&store, &request, &AtomicBool::new(false), &env) {
            Ok(value) => value,
            Err(error) => panic!("re-register: {}", error.message()),
        };
        let new_port = public.redirect_port.expect("new port");
        assert_ne!(new_port, occupied_port);
        assert_eq!(entry.client_id, "grapple-client");
        let _ = browser.responses.recv_timeout(Duration::from_secs(5));
        let seen = server.seen.lock().expect("seen").clone();
        let registration = seen
            .iter()
            .find(|item| item.path == "/register")
            .expect("registered again");
        let redirects = registration.json()["redirect_uris"].clone();
        assert_eq!(
            redirects,
            json!([format!("http://127.0.0.1:{new_port}/callback")])
        );
        let auth_url = browser.url.lock().expect("url").clone().expect("url set");
        let parsed_auth = tauri::Url::parse(&auth_url).expect("auth url");
        let redirect = parsed_auth
            .query_pairs()
            .find(|(key, _)| key == "redirect_uri")
            .map(|(_, value)| value.into_owned());
        assert_eq!(
            redirect.as_deref(),
            Some(format!("http://127.0.0.1:{new_port}/callback").as_str())
        );
        drop(occupied);
    }

    #[test]
    fn stage87_sign_out_revokes_without_waiting_and_deletes_entry() {
        let (tx, rx) = std::sync::mpsc::channel();
        let server = start_server(move |request, mut stream| {
            if request.path == "/revoke" {
                let _ = tx.send(request.clone());
                respond(&mut stream, 200, &[], "");
            } else {
                respond(&mut stream, 404, &[], "");
            }
        });
        let store = MemoryStore::default();
        let mut entry = entry_for(&server.origin, "access-1", "refresh-1", None);
        entry.revocation_endpoint = Some(format!("{}/revoke", server.origin));
        save_entry(&store, "srv", &entry).expect("save");
        let result = sign_out(&store, "srv", true, &fast_limits()).expect("sign out");
        assert!(result.is_some());
        assert!(load_entry(&store, "srv").expect("load").is_none());
        let revocation = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("revocation request");
        let form = revocation.query_form();
        assert_eq!(form.get("token").map(String::as_str), Some("refresh-1"));
        assert_eq!(
            form.get("token_type_hint").map(String::as_str),
            Some("refresh_token")
        );
        assert_eq!(form.get("client_id").map(String::as_str), Some("client-1"));

        let basic = McpSignInEntry {
            client_id: "id".to_string(),
            client_secret: Some("sec".to_string()),
            token_auth_method: Some("client_secret_basic".to_string()),
            access_token: Some("tok".to_string()),
            revocation_endpoint: Some("https://example.com/revoke".to_string()),
            ..Default::default()
        };
        let (_, headers, body) = revocation_request(&basic).expect("revocation request");
        assert!(
            headers
                .iter()
                .any(|(name, value)| name == "authorization" && value.starts_with("Basic "))
        );
        assert!(!body.contains("client_secret"));
    }

    #[test]
    fn stage88_callback_reads_a_delayed_request_on_an_accepted_nonblocking_listener() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        listener.set_nonblocking(true).expect("nonblocking");
        let port = listener.local_addr().expect("addr").port();
        let mut client = std::net::TcpStream::connect(("127.0.0.1", port)).expect("connect");
        let (accepted_tx, accepted_rx) = std::sync::mpsc::channel();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = loop {
                match listener.accept() {
                    Ok(pair) => break pair,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::yield_now();
                    }
                    Err(error) => panic!("accept: {error}"),
                }
            };
            stream.set_nonblocking(false).expect("blocking");
            accepted_tx.send(()).expect("signal");
            let raw = read_request(&mut stream);
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n");
            raw
        });
        accepted_rx.recv().expect("accepted");
        client
            .write_all(b"GET /callback?code=abc&state=right HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .expect("write");
        let raw = handle.join().expect("join");
        assert!(raw.contains("code=abc"));
    }

    #[test]
    fn stage88_cancelled_sign_in_never_opens_the_browser_and_saver_can_refuse() {
        let server = start_server(standard_auth_handler);
        let server_url = format!("{}/mcp", server.origin);
        let issuer = format!("{}/as", server.origin);
        let store = MemoryStore::default();
        let opened = Arc::new(AtomicUsize::new(0));
        let opened_in = Arc::clone(&opened);
        let opener = move |_url: &str| -> Result<(), AppError> {
            opened_in.fetch_add(1, Ordering::SeqCst);
            Ok(())
        };
        let now_fn = || 5_000u64;
        let env = SignInEnv {
            open_browser: &opener,
            now_ms: &now_fn,
            limits: fast_limits(),
        };
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        let request = SignInRequest {
            server_id: "cancelled",
            server_url: &server_url,
            server_is_local: true,
            challenge: Some(&challenge),
            saved_auth: None,
            saved_entry: None,
            provided_client_id: None,
            provided_client_secret: None,
        };
        let cancel = AtomicBool::new(true);
        let error = sign_in(&store, &request, &cancel, &env).expect_err("cancelled");
        assert_eq!(error.kind(), "sign_in_cancelled");
        assert_eq!(opened.load(Ordering::SeqCst), 0);
        assert!(load_entry(&store, "cancelled").expect("load").is_none());

        let _ = &issuer;
        let saver = |_entry: Option<&McpSignInEntry>| -> Result<bool, AppError> { Ok(false) };
        let cancel = AtomicBool::new(false);
        let (browser, opener) = sim_browser(issuer.clone(), SimMode::Good);
        let env = SignInEnv {
            open_browser: &opener,
            now_ms: &now_fn,
            limits: fast_limits(),
        };
        let error = sign_in_with_saver(&request, &cancel, &env, &saver).expect_err("gone");
        assert!(error.message().contains("gone or changed"));
        assert!(load_entry(&store, "cancelled").expect("load").is_none());
        let _ = browser;
    }

    #[test]
    fn stage88_resource_query_is_stripped_and_resource_paths_match_whole_parts() {
        assert_eq!(
            resource_identifier("https://mcp.example/mcp?key=secret-1234#part"),
            "https://mcp.example/mcp"
        );
        assert!(resource_matches(
            "https://mcp.example/mcp",
            "https://mcp.example/mcp/"
        ));
        assert!(resource_matches(
            "https://mcp.example/mcp",
            "https://mcp.example/mcp/sub?key=1"
        ));
        assert!(!resource_matches(
            "https://mcp.example/mcp",
            "https://mcp.example/mcp-other"
        ));
        assert!(!resource_matches(
            "https://mcp.example/mcp",
            "https://other.example/mcp"
        ));
    }

    #[test]
    fn stage88_client_secret_basic_form_encodes_both_parts() {
        let entry = McpSignInEntry {
            client_id: "id with+space:1".to_string(),
            client_secret: Some("sec/ret=2".to_string()),
            token_auth_method: Some("client_secret_basic".to_string()),
            ..Default::default()
        };
        let mut pairs = Vec::new();
        let (encoded, _) = client_auth_pairs(&entry, &mut pairs).expect("basic");
        let raw = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .expect("decode");
        let text = String::from_utf8(raw).expect("text");
        assert_eq!(
            text,
            format!(
                "{}:{}",
                encode_form_part("id with+space:1"),
                encode_form_part("sec/ret=2")
            )
        );
        assert!(!text.contains(':') || text.matches(':').count() == 1);
        assert!(text.contains("%3A"));
        assert!(text.contains("%2F"));
    }

    #[test]
    fn stage88_discovery_tries_the_second_well_known_address_after_a_redirect() {
        let server = start_server(|request, mut stream| {
            let origin = request.origin();
            let path = request.path.split('?').next().unwrap_or("");
            match (request.method.as_str(), path) {
                ("GET", "/.well-known/oauth-protected-resource/mcp") => {
                    respond(&mut stream, 302, &[("Location", "/elsewhere")], "")
                }
                ("GET", "/.well-known/oauth-protected-resource") => {
                    respond_json(&mut stream, 200, protected_metadata(&origin))
                }
                ("GET", "/.well-known/oauth-authorization-server/as") => respond_json(
                    &mut stream,
                    200,
                    as_metadata(&origin, &format!("{origin}/as")),
                ),
                _ => respond(&mut stream, 404, &[], ""),
            }
        });
        let server_url = format!("{}/mcp", server.origin);
        let discovery = discover_auth(&server_url, None, true, None, None, &fast_limits())
            .expect("second address");
        assert_eq!(discovery.public.issuer, format!("{}/as", server.origin));
    }

    #[test]
    fn stage88_sign_in_resource_omits_the_query_everywhere() {
        let server = start_server(standard_auth_handler);
        let server_url = format!("{}/mcp?key=secret-query-value", server.origin);
        let issuer = format!("{}/as", server.origin);
        let store = MemoryStore::default();
        let (browser, opener) = sim_browser(issuer.clone(), SimMode::Good);
        let now_fn = || 5_000u64;
        let env = SignInEnv {
            open_browser: &opener,
            now_ms: &now_fn,
            limits: fast_limits(),
        };
        let challenge = format!("Bearer resource_metadata=\"{}/meta\"", server.origin);
        let cancel = AtomicBool::new(false);
        let request = SignInRequest {
            server_id: "query-srv",
            server_url: &server_url,
            server_is_local: true,
            challenge: Some(&challenge),
            saved_auth: None,
            saved_entry: None,
            provided_client_id: None,
            provided_client_secret: None,
        };
        let _ = sign_in(&store, &request, &cancel, &env).expect("sign in");
        let auth_url = browser.url.lock().expect("url").clone().expect("url");
        assert!(!auth_url.contains("secret-query-value"));
        let parsed = tauri::Url::parse(&auth_url).expect("url");
        let resource = parsed
            .query_pairs()
            .find(|(key, _)| key == "resource")
            .map(|(_, value)| value.into_owned());
        assert_eq!(
            resource.as_deref(),
            Some(format!("{}/mcp", server.origin).as_str())
        );
        let _ = browser
            .responses
            .recv_timeout(Duration::from_secs(5))
            .expect("callback");
        let seen = server.seen.lock().expect("seen").clone();
        let token = seen
            .iter()
            .find(|item| item.path == "/token")
            .expect("token");
        assert_eq!(
            token.query_form().get("resource").map(String::as_str),
            Some(format!("{}/mcp", server.origin).as_str())
        );
    }

    #[test]
    fn stage88_refresh_busy_keeps_tokens_and_invalid_client_deletes_registration() {
        let busy = start_server(|_request, mut stream| {
            respond_json(
                &mut stream,
                429,
                json!({ "error": "slow_down" }).to_string(),
            );
        });
        let store = MemoryStore::default();
        let entry = entry_for(&busy.origin, "old-access", "refresh-1", Some(0));
        save_entry(&store, "srv", &entry).expect("save");
        let error = token_for_request(
            &store,
            "srv",
            &format!("{}/mcp", busy.origin),
            100_000,
            None,
            &TokenGate::default(),
            &fast_limits(),
        )
        .expect_err("busy");
        assert!(matches!(error, TokenError::Network(ref message) if message.contains("HTTP 429")));
        let kept = load_entry(&store, "srv").expect("load").expect("entry");
        assert_eq!(kept.access_token.as_deref(), Some("old-access"));
        assert_eq!(kept.refresh_token.as_deref(), Some("refresh-1"));

        let bad_client = start_server(|_request, mut stream| {
            respond_json(
                &mut stream,
                401,
                json!({ "error": "invalid_client" }).to_string(),
            );
        });
        let store = MemoryStore::default();
        let entry = entry_for(&bad_client.origin, "old-access", "refresh-1", Some(0));
        save_entry(&store, "srv", &entry).expect("save");
        let error = token_for_request(
            &store,
            "srv",
            &format!("{}/mcp", bad_client.origin),
            100_000,
            None,
            &TokenGate::default(),
            &fast_limits(),
        )
        .expect_err("invalid client");
        assert_eq!(error, TokenError::SignInAgain);
        assert!(load_entry(&store, "srv").expect("load").is_none());
    }

    #[test]
    fn stage88_refresh_guard_is_told_the_refresh_token_it_used() {
        struct RecordingGuard {
            used: Mutex<Option<String>>,
        }
        impl TokenStoreGuard for RecordingGuard {
            fn save(&self, _entry: &McpSignInEntry) -> Result<bool, AppError> {
                Ok(false)
            }
            fn save_refresh(
                &self,
                _entry: &McpSignInEntry,
                used_refresh: &str,
            ) -> Result<bool, AppError> {
                *self.used.lock().expect("used") = Some(used_refresh.to_string());
                Ok(false)
            }
            fn delete(&self, _used_refresh: &str) -> Result<bool, AppError> {
                Ok(false)
            }
        }
        let server = start_server(|_request, mut stream| {
            respond_json(
                &mut stream,
                200,
                json!({
                    "access_token": "new-access",
                    "refresh_token": "refresh-2",
                    "token_type": "Bearer",
                    "expires_in": 3600
                })
                .to_string(),
            );
        });
        let store = MemoryStore::default();
        let entry = entry_for(&server.origin, "old-access", "refresh-1", Some(0));
        save_entry(&store, "srv", &entry).expect("save");
        let guard = RecordingGuard {
            used: Mutex::new(None),
        };
        let gate = TokenGate::default();
        let limits = fast_limits();
        let url = format!("{}/mcp", server.origin);
        let request = TokenRequest {
            store: &store,
            id: "srv",
            server_url: &url,
            now: 100_000,
            failed_token: None,
            gate: &gate,
            limits: &limits,
        };
        let error = token_for_request_with_saver(&request, &guard).expect_err("not saved");
        assert_eq!(error, TokenError::SignInAgain);
        assert_eq!(
            guard.used.lock().expect("used").as_deref(),
            Some("refresh-1")
        );
        let kept = load_entry(&store, "srv").expect("load").expect("entry");
        assert_eq!(kept.access_token.as_deref(), Some("old-access"));
        assert_eq!(kept.refresh_token.as_deref(), Some("refresh-1"));
    }
}
