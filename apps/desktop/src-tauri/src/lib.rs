mod files;
mod keychain;
mod preferences;

use tauri::Manager;
use tauri_plugin_log::{Target, TargetKind};
use tauri_plugin_window_state::StateFlags;

const MAIN_WINDOW: &str = "main";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // The second process exits before opening a second window or creating other plugins.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                let _ = window.show();
                let _ = window.unminimize();
                if window.set_focus().is_err() {
                    log::warn!(
                        target: "spacecrafter_studio_lib::shell",
                        "Could not focus the existing Studio window"
                    );
                }
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                // Keep third-party diagnostics and webview request data out of the log file.
                .filter(|metadata| metadata.target().starts_with("spacecrafter_studio_lib::"))
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir { file_name: None }),
                ])
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .plugin(tauri_plugin_store::Builder::default().build())
        .manage(files::LastSavedFile::default())
        .setup(|_| {
            log::info!(target: "spacecrafter_studio_lib::shell", "Studio desktop shell ready");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            keychain::keychain_get,
            keychain::keychain_set,
            keychain::keychain_delete,
            files::studio_pick_import_file,
            files::studio_save_bytes,
            files::studio_reveal_last_saved_file,
            preferences::studio_get_preferences,
            preferences::studio_set_preference,
        ])
        .run(tauri::generate_context!())
        .expect("error while running SpaceCrafter Studio");
}
