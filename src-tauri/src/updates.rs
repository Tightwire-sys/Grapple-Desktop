use crate::error::AppError;
use crate::library;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::Manager;
use tauri::ipc::Channel;
use tauri_plugin_updater::UpdaterExt;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", content = "version", rename_all = "snake_case")]
pub enum UpdateState {
    Idle,
    Checking,
    Downloading(String),
    Ready(String),
    Failed,
    CantInstall(String),
    Dev,
}

#[derive(Debug, PartialEq, Eq)]
enum CheckPlan {
    Start,
    Current(UpdateState),
    Dev,
}

fn plan_check(is_dev: bool, current: &UpdateState) -> CheckPlan {
    if is_dev {
        return CheckPlan::Dev;
    }
    match current {
        UpdateState::Checking | UpdateState::Downloading(_) | UpdateState::Ready(_) => {
            CheckPlan::Current(current.clone())
        }
        UpdateState::Idle
        | UpdateState::Failed
        | UpdateState::CantInstall(_)
        | UpdateState::Dev => CheckPlan::Start,
    }
}

fn restart_allowed(state: &UpdateState) -> bool {
    matches!(state, UpdateState::Ready(_))
}

struct Runtime {
    state: UpdateState,
    channel: Option<Channel<UpdateState>>,
}

pub struct UpdateStore {
    inner: Mutex<Runtime>,
}

impl UpdateStore {
    pub fn new(is_dev: bool) -> Self {
        Self {
            inner: Mutex::new(Runtime {
                state: if is_dev {
                    UpdateState::Dev
                } else {
                    UpdateState::Idle
                },
                channel: None,
            }),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Runtime> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn get(&self) -> UpdateState {
        self.lock().state.clone()
    }

    fn set_state(&self, next: UpdateState, channel: &Channel<UpdateState>) {
        {
            let mut runtime = self.lock();
            runtime.state = next.clone();
            runtime.channel = Some(channel.clone());
        }
        let _ = channel.send(next);
    }
}

enum UpdateFailure {
    CantInstall(String),
    Failed,
}

async fn perform_update(
    app: &tauri::AppHandle,
    store: &UpdateStore,
    channel: &Channel<UpdateState>,
) -> Result<Option<String>, UpdateFailure> {
    let updater = app.updater().map_err(|_| UpdateFailure::Failed)?;
    let update = updater.check().await.map_err(|_| UpdateFailure::Failed)?;
    let Some(update) = update else {
        return Ok(None);
    };
    let version = update.version.clone();
    if !library::can_replace_app() {
        return Err(UpdateFailure::CantInstall(version));
    }
    store.set_state(UpdateState::Downloading(version.clone()), channel);
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|_| UpdateFailure::Failed)?;
    Ok(Some(version))
}

async fn run_update(app: tauri::AppHandle, channel: Channel<UpdateState>) {
    let store = app.state::<UpdateStore>();
    let outcome = perform_update(&app, &store, &channel).await;
    match outcome {
        Ok(Some(version)) => store.set_state(UpdateState::Ready(version), &channel),
        Ok(None) => store.set_state(UpdateState::Idle, &channel),
        Err(UpdateFailure::CantInstall(version)) => {
            store.set_state(UpdateState::CantInstall(version), &channel);
        }
        Err(UpdateFailure::Failed) => store.set_state(UpdateState::Failed, &channel),
    }
}

#[tauri::command]
pub fn update_state(store: tauri::State<'_, UpdateStore>) -> Result<UpdateState, AppError> {
    Ok(store.get())
}

#[tauri::command]
pub fn update_check(
    app: tauri::AppHandle,
    store: tauri::State<'_, UpdateStore>,
    on_event: Channel<UpdateState>,
) -> Result<UpdateState, AppError> {
    let is_dev = tauri::is_dev();
    let current = store.get();
    match plan_check(is_dev, &current) {
        CheckPlan::Dev => {
            {
                let mut runtime = store.lock();
                runtime.state = UpdateState::Dev;
                runtime.channel = None;
            }
            let _ = on_event.send(UpdateState::Dev);
            Ok(UpdateState::Dev)
        }
        CheckPlan::Current(state) => {
            let _ = on_event.send(state.clone());
            Ok(state)
        }
        CheckPlan::Start => {
            {
                let mut runtime = store.lock();
                runtime.state = UpdateState::Checking;
                runtime.channel = Some(on_event.clone());
            }
            let _ = on_event.send(UpdateState::Checking);
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                run_update(handle, on_event).await;
            });
            Ok(UpdateState::Checking)
        }
    }
}

#[tauri::command]
pub fn update_restart(
    app: tauri::AppHandle,
    store: tauri::State<'_, UpdateStore>,
) -> Result<(), AppError> {
    if !restart_allowed(&store.get()) {
        return Err(AppError::Internal(
            "No update is ready to install.".to_string(),
        ));
    }
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stage97_second_check_while_running_starts_nothing() {
        assert_eq!(
            plan_check(false, &UpdateState::Checking),
            CheckPlan::Current(UpdateState::Checking)
        );
        let downloading = UpdateState::Downloading("0.1.1".to_string());
        assert_eq!(
            plan_check(false, &downloading),
            CheckPlan::Current(downloading.clone())
        );
        let ready = UpdateState::Ready("0.1.1".to_string());
        assert_eq!(plan_check(false, &ready), CheckPlan::Current(ready));
        assert_eq!(plan_check(false, &UpdateState::Idle), CheckPlan::Start);
    }

    #[test]
    fn stage97_dev_contacts_nothing() {
        assert_eq!(plan_check(true, &UpdateState::Idle), CheckPlan::Dev);
        assert_eq!(plan_check(true, &UpdateState::Failed), CheckPlan::Dev);
        assert_eq!(UpdateStore::new(true).get(), UpdateState::Dev);
    }

    #[test]
    fn stage97_restart_refuses_when_nothing_is_installed() {
        assert!(!restart_allowed(&UpdateState::Idle));
        assert!(!restart_allowed(&UpdateState::Checking));
        assert!(!restart_allowed(&UpdateState::Downloading(
            "0.1.1".to_string()
        )));
        assert!(!restart_allowed(&UpdateState::Failed));
        assert!(!restart_allowed(&UpdateState::CantInstall(
            "0.1.1".to_string()
        )));
        assert!(!restart_allowed(&UpdateState::Dev));
        assert!(restart_allowed(&UpdateState::Ready("0.1.1".to_string())));
    }

    #[test]
    fn stage97_update_settings_match_the_release_key_and_address() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("valid config");
        let updater = &config["plugins"]["updater"];
        let endpoints = updater["endpoints"].as_array().expect("updater endpoints");
        assert_eq!(endpoints.len(), 1);
        assert_eq!(
            endpoints[0].as_str(),
            Some(
                "https://github.com/Tightwire-sys/Grapple-Desktop/releases/latest/download/latest.json"
            )
        );
        let key = include_str!("../../docs/release/update-key.pub").trim();
        assert_eq!(updater["pubkey"].as_str(), Some(key));
    }
}
