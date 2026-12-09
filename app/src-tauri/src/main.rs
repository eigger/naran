// Hide the console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cli;
mod commands;
mod settings;

use std::path::PathBuf;

use tauri::{Emitter, Manager};

fn main() {
    // args_os: an unpaired surrogate in a path must not panic the launcher.
    let args: Vec<std::ffi::OsString> = std::env::args_os().collect();
    let cwd = std::env::current_dir().unwrap_or_default();
    let initial = cli::parse_args(&args, &cwd);

    tauri::Builder::default()
        // Must be registered first. A second launch forwards its arguments to this window.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let state = app.state::<commands::AppState>();
            for req in cli::parse_args(&argv, &PathBuf::from(cwd)) {
                // Before the UI is ready the request is queued (see AppState::queue_or_emit).
                if let Some(req) = state.queue_or_emit(req) {
                    let _ = app.emit("open-request", req);
                }
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::AppState::with_initial(initial))
        .invoke_handler(tauri::generate_handler![
            commands::open_file,
            commands::save_file,
            commands::open_compare,
            commands::diff_text,
            commands::classify_paths,
            commands::take_initial_requests,
            commands::compare_folders,
            commands::cancel_job,
            commands::get_settings,
            commands::set_settings,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Naran");
}
