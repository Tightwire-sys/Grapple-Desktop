use crate::error::AppError;
use crate::library::FileKeyMarker;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::State;

pub const SERVICE: &str = "com.grappleharness.app";

fn account(provider: &str) -> Result<String, AppError> {
    match provider {
        "anthropic" | "openai" | "deepseek" | "openrouter" | "ollama-cloud" | "search-brave"
        | "search-tavily" | "search-exa" => Ok(provider.to_string()),
        _ => {
            if let Some(id) = provider
                .strip_prefix("mcp:")
                .or_else(|| provider.strip_prefix("mcp-auth:"))
                && !id.is_empty()
                && id.len() <= 128
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
            {
                if provider.starts_with("mcp-auth:") {
                    return Ok(format!("mcp-auth:{id}"));
                }
                return Ok(format!("mcp:{id}"));
            }
            Err(AppError::Internal(format!(
                "Unknown provider \"{provider}\"."
            )))
        }
    }
}

/// The keychain account for an own-key search engine (stage 75).
pub(crate) fn search_account(engine: &str) -> Result<&'static str, AppError> {
    match engine {
        "brave" => Ok("search-brave"),
        "tavily" => Ok("search-tavily"),
        "exa" => Ok("search-exa"),
        _ => Err(AppError::Internal("Unknown search engine.".to_string())),
    }
}

pub trait KeyStore: Send + Sync {
    fn get(&self, provider: &str) -> Result<Option<String>, AppError>;
    fn set(&self, provider: &str, key: &str) -> Result<(), AppError>;
    fn delete(&self, provider: &str) -> Result<(), AppError>;
}

/// The non-secret "a key is saved" marker. Reading it never touches the keychain.
pub trait KeyMarker: Send + Sync {
    fn get(&self, provider: &str) -> Result<bool, AppError>;
    fn set(&self, provider: &str, present: bool) -> Result<(), AppError>;
}

#[derive(Default)]
pub struct MemoryMarker {
    status: Mutex<HashMap<String, bool>>,
}

impl KeyMarker for MemoryMarker {
    fn get(&self, provider: &str) -> Result<bool, AppError> {
        let status = self.status.lock().map_err(|_| {
            AppError::Internal("The in-memory key marker is unavailable.".to_string())
        })?;
        Ok(status.get(provider).copied().unwrap_or(false))
    }

    fn set(&self, provider: &str, present: bool) -> Result<(), AppError> {
        let mut status = self.status.lock().map_err(|_| {
            AppError::Internal("The in-memory key marker is unavailable.".to_string())
        })?;
        if present {
            status.insert(provider.to_string(), true);
        } else {
            status.remove(provider);
        }
        Ok(())
    }
}

/// The only code in the repo that names `keyring`. On macOS this is Keychain Services.
#[derive(Clone, Default)]
pub struct KeyringBackend;

impl KeyStore for KeyringBackend {
    fn get(&self, provider: &str) -> Result<Option<String>, AppError> {
        let account = account(provider)?;
        let entry = keyring::Entry::new(SERVICE, &account)
            .map_err(|error| AppError::Keychain(error.to_string()))?;
        match entry.get_password() {
            Ok(key) => Ok(Some(key)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(AppError::Keychain(error.to_string())),
        }
    }

    fn set(&self, provider: &str, key: &str) -> Result<(), AppError> {
        let account = account(provider)?;
        let entry = keyring::Entry::new(SERVICE, &account)
            .map_err(|error| AppError::Keychain(error.to_string()))?;
        entry
            .set_password(key)
            .map_err(|error| AppError::Keychain(error.to_string()))
    }

    fn delete(&self, provider: &str) -> Result<(), AppError> {
        let account = account(provider)?;
        let entry = keyring::Entry::new(SERVICE, &account)
            .map_err(|error| AppError::Keychain(error.to_string()))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(AppError::Keychain(error.to_string())),
        }
    }
}

/// Reads each provider's key from the inner store at most once. Holding the
/// cache lock across the read makes concurrent callers wait for the first one.
#[derive(Clone)]
pub struct CachedKeyStore<S: KeyStore> {
    inner: S,
    cache: Arc<Mutex<HashMap<String, Option<String>>>>,
}

impl<S: KeyStore> CachedKeyStore<S> {
    pub fn new(inner: S) -> Self {
        Self {
            inner,
            cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn lock_cache(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, HashMap<String, Option<String>>>, AppError> {
        self.cache
            .lock()
            .map_err(|_| AppError::Internal("The in-memory key cache is unavailable.".to_string()))
    }
}

impl<S: KeyStore + Default> Default for CachedKeyStore<S> {
    fn default() -> Self {
        Self::new(S::default())
    }
}

impl<S: KeyStore> KeyStore for CachedKeyStore<S> {
    fn get(&self, provider: &str) -> Result<Option<String>, AppError> {
        account(provider)?;
        let mut cache = self.lock_cache()?;
        if let Some(value) = cache.get(provider) {
            return Ok(value.clone());
        }
        let value = self.inner.get(provider)?;
        cache.insert(provider.to_string(), value.clone());
        Ok(value)
    }

    fn set(&self, provider: &str, key: &str) -> Result<(), AppError> {
        account(provider)?;
        self.inner.set(provider, key)?;
        let mut cache = self.lock_cache()?;
        cache.insert(provider.to_string(), Some(key.to_string()));
        Ok(())
    }

    fn delete(&self, provider: &str) -> Result<(), AppError> {
        account(provider)?;
        self.inner.delete(provider)?;
        let mut cache = self.lock_cache()?;
        cache.insert(provider.to_string(), None);
        Ok(())
    }
}

pub type KeychainStore = CachedKeyStore<KeyringBackend>;

#[derive(Default)]
pub struct MemoryStore {
    keys: Mutex<HashMap<String, String>>,
}
impl KeyStore for MemoryStore {
    fn get(&self, provider: &str) -> Result<Option<String>, AppError> {
        account(provider)?;
        let keys = self.keys.lock().map_err(|_| {
            AppError::Internal("The in-memory key store is unavailable.".to_string())
        })?;
        Ok(keys.get(provider).cloned())
    }

    fn set(&self, provider: &str, key: &str) -> Result<(), AppError> {
        account(provider)?;
        let mut keys = self.keys.lock().map_err(|_| {
            AppError::Internal("The in-memory key store is unavailable.".to_string())
        })?;
        keys.insert(provider.to_string(), key.to_string());
        Ok(())
    }

    fn delete(&self, provider: &str) -> Result<(), AppError> {
        account(provider)?;
        let mut keys = self.keys.lock().map_err(|_| {
            AppError::Internal("The in-memory key store is unavailable.".to_string())
        })?;
        keys.remove(provider);
        Ok(())
    }
}

pub fn key_status_in(
    store: &dyn KeyStore,
    marker: &dyn KeyMarker,
    provider: &str,
) -> Result<bool, AppError> {
    account(provider)?;
    // Status comes from the marker alone; reading the secret would prompt for keychain access.
    let _ = store;
    marker.get(provider)
}

pub fn save_key_in(
    store: &dyn KeyStore,
    marker: &dyn KeyMarker,
    provider: &str,
    key: &str,
) -> Result<(), AppError> {
    account(provider)?;
    if key.is_empty() {
        return Err(AppError::Internal("A key cannot be empty.".to_string()));
    }
    if key.trim() != key {
        // Never echo the key in the error.
        return Err(AppError::Internal(
            "A key cannot start or end with whitespace.".to_string(),
        ));
    }
    store.set(provider, key)?;
    marker.set(provider, true)
}

pub fn delete_key_in(
    store: &dyn KeyStore,
    marker: &dyn KeyMarker,
    provider: &str,
) -> Result<(), AppError> {
    account(provider)?;
    store.delete(provider)?;
    marker.set(provider, false)
}

pub fn mcp_values_get(
    store: &dyn KeyStore,
    id: &str,
) -> Result<std::collections::BTreeMap<String, String>, AppError> {
    let account = format!("mcp:{id}");
    let Some(raw) = store.get(&account)? else {
        return Ok(std::collections::BTreeMap::new());
    };
    serde_json::from_str(&raw)
        .map_err(|_| AppError::Internal("A saved value couldn't be read.".to_string()))
}

pub fn mcp_values_set(
    store: &dyn KeyStore,
    id: &str,
    values: &std::collections::BTreeMap<String, String>,
) -> Result<(), AppError> {
    let account = format!("mcp:{id}");
    let text = serde_json::to_string(values)
        .map_err(|error| AppError::Internal(format!("The values couldn't be saved: {error}")))?;
    store.set(&account, &text)
}

pub fn mcp_values_delete(store: &dyn KeyStore, id: &str) -> Result<(), AppError> {
    let account = format!("mcp:{id}");
    store.delete(&account)
}

pub fn mcp_auth_get(store: &dyn KeyStore, id: &str) -> Result<Option<String>, AppError> {
    store.get(&format!("mcp-auth:{id}"))
}

pub fn mcp_auth_set(store: &dyn KeyStore, id: &str, value: &str) -> Result<(), AppError> {
    store.set(&format!("mcp-auth:{id}"), value)
}

pub fn mcp_auth_delete(store: &dyn KeyStore, id: &str) -> Result<(), AppError> {
    store.delete(&format!("mcp-auth:{id}"))
}

#[tauri::command]
pub fn key_status(
    app: tauri::AppHandle,
    store: State<'_, KeychainStore>,
    provider: String,
) -> Result<bool, AppError> {
    key_status_in(&*store, &FileKeyMarker::new(app), &provider)
}

#[tauri::command]
pub fn save_key(
    app: tauri::AppHandle,
    store: State<'_, KeychainStore>,
    provider: String,
    key: String,
) -> Result<(), AppError> {
    save_key_in(&*store, &FileKeyMarker::new(app), &provider, &key)
}

#[tauri::command]
pub fn delete_key(
    app: tauri::AppHandle,
    store: State<'_, KeychainStore>,
    provider: String,
) -> Result<(), AppError> {
    delete_key_in(&*store, &FileKeyMarker::new(app), &provider)
}

#[tauri::command]
pub fn search_key_status(
    app: tauri::AppHandle,
    store: State<'_, KeychainStore>,
    engine: String,
) -> Result<bool, AppError> {
    let account = search_account(&engine)?;
    key_status_in(&*store, &FileKeyMarker::new(app), account)
}

#[tauri::command]
pub fn search_key_set(
    app: tauri::AppHandle,
    store: State<'_, KeychainStore>,
    engine: String,
    key: String,
) -> Result<(), AppError> {
    let account = search_account(&engine)?;
    save_key_in(&*store, &FileKeyMarker::new(app), account, &key)
}

#[tauri::command]
pub fn search_key_clear(
    app: tauri::AppHandle,
    store: State<'_, KeychainStore>,
    engine: String,
) -> Result<(), AppError> {
    let account = search_account(&engine)?;
    delete_key_in(&*store, &FileKeyMarker::new(app), account)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct CountingStore {
        inner: MemoryStore,
        gets: Arc<AtomicUsize>,
    }

    impl CountingStore {
        fn with_key() -> Self {
            let inner = MemoryStore::default();
            inner.set("anthropic", "sk-ant-TEST-0000").expect("set key");
            Self {
                inner,
                gets: Arc::new(AtomicUsize::new(0)),
            }
        }
    }

    impl KeyStore for CountingStore {
        fn get(&self, provider: &str) -> Result<Option<String>, AppError> {
            self.gets.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(std::time::Duration::from_millis(5));
            self.inner.get(provider)
        }

        fn set(&self, provider: &str, key: &str) -> Result<(), AppError> {
            self.inner.set(provider, key)
        }

        fn delete(&self, provider: &str) -> Result<(), AppError> {
            self.inner.delete(provider)
        }
    }

    #[test]
    fn save_has_then_delete() {
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();
        assert!(!key_status_in(&store, &marker, "anthropic").expect("status"));

        save_key_in(&store, &marker, "anthropic", "sk-ant-TEST-0000").expect("save");
        assert!(key_status_in(&store, &marker, "anthropic").expect("status"));
        assert_eq!(
            store.get("anthropic").expect("get"),
            Some("sk-ant-TEST-0000".to_string())
        );

        delete_key_in(&store, &marker, "anthropic").expect("delete");
        assert!(!key_status_in(&store, &marker, "anthropic").expect("status"));
    }

    #[test]
    fn key_status_never_reads_the_secret() {
        let store = CountingStore::with_key();
        let marker = MemoryMarker::default();
        marker.set("anthropic", true).expect("marker");

        assert!(key_status_in(&store, &marker, "anthropic").expect("status"));
        assert_eq!(
            store.gets.load(Ordering::SeqCst),
            0,
            "asking whether a key is saved must never read it"
        );
    }

    #[test]
    fn save_sets_the_marker_and_delete_clears_it() {
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();

        save_key_in(&store, &marker, "anthropic", "sk-ant-TEST-0000").expect("save");
        assert!(marker.get("anthropic").expect("marker after save"));

        delete_key_in(&store, &marker, "anthropic").expect("delete");
        assert!(!marker.get("anthropic").expect("marker after delete"));
    }

    #[test]
    fn deleting_a_missing_key_is_ok() {
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();
        assert!(!key_status_in(&store, &marker, "anthropic").expect("status"));
        delete_key_in(&store, &marker, "anthropic").expect("delete missing");
        delete_key_in(&store, &marker, "anthropic").expect("delete missing twice");
    }

    #[test]
    fn empty_and_whitespace_keys_are_rejected() {
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();
        for key in [
            "",
            " ",
            "sk-ant-TEST-0000 ",
            " sk-ant-TEST-0000",
            "sk-ant-TEST-0000\n",
            "\tsk-ant-TEST-0000",
            "sk-ant-TEST-0000\t",
        ] {
            let error =
                save_key_in(&store, &marker, "anthropic", key).expect_err("must be rejected");
            assert_eq!(error.kind(), "internal");
        }
        assert!(!key_status_in(&store, &marker, "anthropic").expect("status"));
    }

    #[test]
    fn invalid_key_errors_never_contain_the_key() {
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();
        let key = "sk-ant-TEST-0000";
        for invalid in [
            format!("{key} "),
            format!(" {key}"),
            format!("{key}\n"),
            format!("\t{key}"),
        ] {
            let error =
                save_key_in(&store, &marker, "anthropic", &invalid).expect_err("must be rejected");
            assert!(!error.to_string().contains(key), "Display leaked the key");
            assert!(!format!("{error:?}").contains(key), "Debug leaked the key");
            assert!(
                !serde_json::to_string(&error)
                    .expect("serializes")
                    .contains(key),
                "JSON leaked the key"
            );
        }
    }

    #[test]
    fn openrouter_is_a_key_entry_like_anthropic() {
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();
        save_key_in(&store, &marker, "openrouter", "sk-or-TEST-0000").expect("save");
        assert!(key_status_in(&store, &marker, "openrouter").expect("status"));
        assert_eq!(
            store.get("openrouter").expect("get"),
            Some("sk-or-TEST-0000".to_string())
        );
        delete_key_in(&store, &marker, "openrouter").expect("delete");
        assert!(!key_status_in(&store, &marker, "openrouter").expect("status"));
    }

    #[test]
    fn ollama_cloud_is_a_key_entry_like_the_others() {
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();
        save_key_in(&store, &marker, "ollama-cloud", "ollama-TEST-0000").expect("save");
        assert!(key_status_in(&store, &marker, "ollama-cloud").expect("status"));
        assert_eq!(
            store.get("ollama-cloud").expect("get"),
            Some("ollama-TEST-0000".to_string())
        );
        delete_key_in(&store, &marker, "ollama-cloud").expect("delete");
        assert!(!key_status_in(&store, &marker, "ollama-cloud").expect("status"));
    }

    #[test]
    fn openai_is_a_key_entry_like_the_others() {
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();
        save_key_in(&store, &marker, "openai", "sk-TEST-0000").expect("save");
        assert!(key_status_in(&store, &marker, "openai").expect("status"));
        assert_eq!(
            store.get("openai").expect("get"),
            Some("sk-TEST-0000".to_string())
        );
        delete_key_in(&store, &marker, "openai").expect("delete");
        assert!(!key_status_in(&store, &marker, "openai").expect("status"));
    }

    #[test]
    fn deepseek_is_a_key_entry_like_the_others() {
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();
        save_key_in(&store, &marker, "deepseek", "sk-TEST-0000").expect("save");
        assert!(key_status_in(&store, &marker, "deepseek").expect("status"));
        assert_eq!(
            store.get("deepseek").expect("get"),
            Some("sk-TEST-0000".to_string())
        );
        delete_key_in(&store, &marker, "deepseek").expect("delete");
        assert!(!key_status_in(&store, &marker, "deepseek").expect("status"));
    }

    #[test]
    fn ten_concurrent_gets_cause_one_underlying_read() {
        let fake = CountingStore::with_key();
        let gets = Arc::clone(&fake.gets);
        let store = Arc::new(CachedKeyStore::new(fake));
        let barrier = Arc::new(std::sync::Barrier::new(10));
        let mut handles = Vec::new();
        for _ in 0..10 {
            let store = Arc::clone(&store);
            let gate = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                gate.wait();
                store.get("anthropic").expect("cached get")
            }));
        }
        for handle in handles {
            assert_eq!(
                handle.join().expect("thread"),
                Some("sk-ant-TEST-0000".to_string())
            );
        }
        assert_eq!(
            gets.load(Ordering::SeqCst),
            1,
            "ten concurrent gets must cause one keychain read"
        );
    }

    #[test]
    fn a_save_then_a_get_returns_the_new_key_with_no_read() {
        let fake = CountingStore::with_key();
        let gets = Arc::clone(&fake.gets);
        let store = CachedKeyStore::new(fake);
        store
            .set("anthropic", "sk-ant-TEST-1111")
            .expect("cached set");
        assert_eq!(
            store.get("anthropic").expect("cached get"),
            Some("sk-ant-TEST-1111".to_string())
        );
        assert_eq!(gets.load(Ordering::SeqCst), 0);
        store.delete("anthropic").expect("cached delete");
        assert_eq!(
            store.get("anthropic").expect("cached get after delete"),
            None
        );
        assert_eq!(gets.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn stage86_mcp_values_round_trip_and_delete() {
        let store = MemoryStore::default();
        let mut values = std::collections::BTreeMap::new();
        values.insert("TOKEN".to_string(), "sk-ant-TEST-0000".to_string());
        values.insert("REGION".to_string(), "us-east".to_string());
        mcp_values_set(&store, "mcp-1", &values).expect("set");
        assert_eq!(mcp_values_get(&store, "mcp-1").expect("get"), values);
        assert!(mcp_values_get(&store, "mcp-2").expect("missing").is_empty());
        assert!(
            store
                .get("mcp:mcp-1")
                .expect("raw")
                .map(|raw| raw.contains("sk-ant-TEST-0000"))
                .unwrap_or(false)
        );
        mcp_values_delete(&store, "mcp-1").expect("delete");
        assert!(mcp_values_get(&store, "mcp-1").expect("deleted").is_empty());
        for bad in [
            "", "a/b", "a b", "mcp-1
",
        ] {
            assert_eq!(
                mcp_values_get(&store, bad).expect_err("bad id").kind(),
                "internal"
            );
        }
    }

    #[test]
    fn unknown_provider_is_rejected() {
        let store = MemoryStore::default();
        let marker = MemoryMarker::default();
        for error in [
            key_status_in(&store, &marker, "acme").expect_err("status"),
            save_key_in(&store, &marker, "acme", "sk-ant-TEST-0000").expect_err("save"),
            delete_key_in(&store, &marker, "acme").expect_err("delete"),
        ] {
            assert_eq!(error.kind(), "internal");
        }
    }

    #[test]
    fn stage87_mcp_signin_has_its_own_entry_and_bad_ids_are_rejected() {
        let store = MemoryStore::default();
        mcp_auth_set(&store, "mcp-1", "{\"clientId\":\"c\"}").expect("set");
        assert_eq!(
            mcp_auth_get(&store, "mcp-1").expect("get"),
            Some("{\"clientId\":\"c\"}".to_string())
        );
        assert_eq!(
            store.get("mcp-auth:mcp-1").expect("raw"),
            Some("{\"clientId\":\"c\"}".to_string())
        );
        // Values and sign-in live in different entries.
        assert!(mcp_values_get(&store, "mcp-1").expect("values").is_empty());
        mcp_auth_delete(&store, "mcp-1").expect("delete");
        assert!(mcp_auth_get(&store, "mcp-1").expect("gone").is_none());
        for bad in ["", "a/b", "a b", "mcp-1\n"] {
            assert_eq!(
                mcp_auth_get(&store, bad).expect_err("bad id").kind(),
                "internal"
            );
        }
    }
}
