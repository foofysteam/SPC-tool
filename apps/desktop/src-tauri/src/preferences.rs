use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use tauri::{AppHandle, Wry};
use tauri_plugin_store::{Store, StoreExt};

const STORE: &str = "studio-ui-preferences.json";
const CAMERA: &str = "cameraPreset";
const PAPER: &str = "paperSize";
const LAYOUT: &str = "panelLayout";

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum CameraPreset {
    #[default]
    ThreeQuarter,
    Front,
    Top,
    Side,
    Fit,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(super) enum PaperSize {
    #[default]
    A3,
    A2,
    A1,
    AnsiC,
    AnsiD,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum PanelLayout {
    #[default]
    Drawings,
    Renders,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioPreferences {
    camera_preset: CameraPreset,
    paper_size: PaperSize,
    panel_layout: PanelLayout,
}

// No generic file/key/value command: the webview can only write the declared UI choices.
#[derive(Deserialize)]
#[serde(tag = "key", content = "value", rename_all = "camelCase")]
pub enum StudioPreference {
    CameraPreset(CameraPreset),
    PaperSize(PaperSize),
    PanelLayout(PanelLayout),
}

fn is_valid_preference(key: &str, value: &Value) -> bool {
    match key {
        CAMERA => CameraPreset::deserialize(value).is_ok(),
        PAPER => PaperSize::deserialize(value).is_ok(),
        LAYOUT => PanelLayout::deserialize(value).is_ok(),
        _ => false,
    }
}

fn deserialize_store(
    bytes: &[u8],
) -> Result<HashMap<String, Value>, Box<dyn std::error::Error + Send + Sync>> {
    let mut values: HashMap<String, Value> = serde_json::from_slice(bytes)?;
    values.retain(|key, value| is_valid_preference(key, value));
    Ok(values)
}

fn preference_store(app: &AppHandle) -> tauri_plugin_store::Result<std::sync::Arc<Store<Wry>>> {
    app.store_builder(STORE)
        .deserialize(deserialize_store)
        .disable_auto_save()
        .build()
}

fn value_or_default<T: Default + DeserializeOwned>(store: &Store<Wry>, key: &str) -> T {
    store
        .get(key)
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

#[tauri::command]
pub fn studio_get_preferences(app: AppHandle) -> Result<StudioPreferences, String> {
    let store = preference_store(&app).map_err(|_| "Could not read Studio preferences.")?;
    Ok(StudioPreferences {
        camera_preset: value_or_default(&store, CAMERA),
        paper_size: value_or_default(&store, PAPER),
        panel_layout: value_or_default(&store, LAYOUT),
    })
}

#[tauri::command]
pub fn studio_set_preference(app: AppHandle, preference: StudioPreference) -> Result<(), String> {
    let store = preference_store(&app).map_err(|_| "Could not load Studio preferences.")?;
    let (key, value) = match preference {
        StudioPreference::CameraPreset(value) => (CAMERA, serde_json::to_value(value)),
        StudioPreference::PaperSize(value) => (PAPER, serde_json::to_value(value)),
        StudioPreference::PanelLayout(value) => (LAYOUT, serde_json::to_value(value)),
    };
    let save_error = "Could not save Studio preferences.";
    let previous = store.get(key);
    store.set(key, value.map_err(|_| save_error)?);
    if store.save().is_err() {
        if let Some(previous) = previous {
            store.set(key, previous);
        } else {
            store.delete(key);
        }
        return Err(save_error.to_owned());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_known_preference_keys_and_values_are_deserializable() {
        let valid = json!({"key": PAPER, "value": "ANSI_D"});
        assert!(matches!(
            serde_json::from_value::<StudioPreference>(valid).unwrap(),
            StudioPreference::PaperSize(PaperSize::AnsiD)
        ));
        let wrong_key = json!({"key": "refresh-token", "value": "secret"});
        let wrong_value = json!({"key": PAPER, "value": "secret"});
        for invalid in [wrong_key, wrong_value] {
            assert!(serde_json::from_value::<StudioPreference>(invalid).is_err());
        }
    }

    #[test]
    fn only_valid_preferences_are_loaded_from_disk() {
        let values = deserialize_store(
            br#"{
            "cameraPreset": "front",
            "paperSize": "unknown",
            "panelLayout": "renders",
            "refresh-token": "secret"
        }"#,
        )
        .unwrap();
        assert_eq!(
            values,
            HashMap::from([
                (CAMERA.to_owned(), json!("front")),
                (LAYOUT.to_owned(), json!("renders"))
            ])
        );
    }
}
