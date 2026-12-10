// Hide the console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cli;
mod commands;
mod finder;
mod recent;
mod settings;
mod updater;
mod watcher;
mod window_state;

use std::path::PathBuf;

use tauri::{Emitter, Manager};

// Single-instance activation must not reveal the window until startup is ready.
#[derive(Default)]
struct WindowReady(std::sync::atomic::AtomicBool);

// Both the ready command and the timeout call this on the main thread.
fn reveal_window(window: &tauri::WebviewWindow, dark: bool) {
    let ready = window.state::<WindowReady>();
    if ready.0.load(std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    // Keep in sync with --bg-subtle in ui/src/styles/tokens.css (the body background).
    let color = if dark {
        tauri::window::Color(22, 27, 34, 255)
    } else {
        tauri::window::Color(246, 248, 250, 255)
    };
    let _ = window.set_background_color(Some(color));
    if window.show().is_ok() {
        window
            .state::<window_state::WindowStateTracker>()
            .apply_post_show(window);
        ready.0.store(true, std::sync::atomic::Ordering::SeqCst);
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn show_ready_window(window: tauri::WebviewWindow, dark: bool) {
    let app = window.app_handle().clone();
    let _ = app.run_on_main_thread(move || reveal_window(&window, dark));
}

const FOLDER_WINDOW_FLAG: &str = "--folder-window";

fn launch_folder(req: &cli::OpenRequest) -> std::io::Result<()> {
    let mut command = std::process::Command::new(std::env::current_exe()?);
    command.args(["compare", &req.left, &req.right, FOLDER_WINDOW_FLAG]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command.spawn()?;
    Ok(())
}

fn main() {
    // Finder Quick Action requests only touch a small state file: handle them before the runtime
    // lock and the Tauri builder so they return instantly (a comparison re-executes normally).
    // args_os: an unpaired surrogate in a path must not panic the launcher.
    let args: Vec<std::ffi::OsString> = std::env::args_os().collect();
    if finder::run(&args) {
        return;
    }
    settings::migrate_legacy_virtualized_data();
    let runtime_lock = updater::lock_running_app();
    if let Err(error) = &runtime_lock {
        eprintln!("Could not acquire the Naran runtime lock: {error}");
        if updater::runtime_lock_conflict(error) {
            return;
        }
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    let initial = cli::parse_args(&args, &cwd);
    let folder_window = args.iter().any(|arg| arg == FOLDER_WINDOW_FLAG)
        && initial
            .first()
            .is_some_and(|req| req.kind == cli::RequestKind::Folder);

    let mut builder = tauri::Builder::default();
    if !folder_window {
        // Register first so a second launch can hand off its request before creating a window.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let state = app.state::<commands::AppState>();
            let mut focus_main = true;
            for req in cli::parse_args(&argv, &PathBuf::from(cwd)) {
                if req.kind == cli::RequestKind::Folder {
                    match launch_folder(&req) {
                        Ok(()) => {
                            focus_main = false;
                            continue;
                        }
                        Err(e) => eprintln!("Could not launch folder comparison window: {e}"),
                    }
                }
                // Before the UI is ready the request is queued (see AppState::queue_or_emit).
                if let Some(req) = state.queue_or_emit(req) {
                    let _ = app.emit("open-request", req);
                }
            }
            if let Some(w) = app.get_webview_window("main").filter(|_| focus_main) {
                let ready = app.state::<WindowReady>();
                if !ready.0.load(std::sync::atomic::Ordering::SeqCst) {
                    return;
                }
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }));
    }
    // The default macOS menu binds Cmd+W (Close Window) and others before the webview sees the
    // key. Keep only app/edit/window basics so the UI can use those shortcuts for tabs.
    #[cfg(target_os = "macos")]
    {
        builder = builder.menu(|handle| {
            use tauri::menu::{MenuBuilder, SubmenuBuilder};

            let app_menu = SubmenuBuilder::new(handle, "Naran")
                .about(None)
                .separator()
                .hide()
                .hide_others()
                .show_all()
                .separator()
                .quit()
                .build()?;
            let edit_menu = SubmenuBuilder::new(handle, "Edit")
                .undo()
                .redo()
                .separator()
                .cut()
                .copy()
                .paste()
                .select_all()
                .build()?;
            let window_menu = SubmenuBuilder::new(handle, "Window").minimize().build()?;
            MenuBuilder::new(handle)
                .items(&[&app_menu, &edit_menu, &window_menu])
                .build()
        });
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::UpdateState::new(runtime_lock))
        .manage(commands::AppState::with_initial(initial))
        .manage(WindowReady::default())
        .manage(window_state::WindowStateTracker::new(!folder_window))
        .setup(move |app| {
            if let Some(window) = app.get_webview_window("main") {
                app.state::<window_state::WindowStateTracker>()
                    .restore_before_show(&window, folder_window);
            }
            // If frontend loading fails or stalls, show the window after 10 seconds rather than
            // hang invisibly. Its backing color follows settings, but the page may be unstyled.
            // Normal startup reveals it as soon as the themed DOM commits.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(10));
                let app = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    if !app
                        .state::<WindowReady>()
                        .0
                        .load(std::sync::atomic::Ordering::SeqCst)
                    {
                        if let Some(window) = app.get_webview_window("main") {
                            let theme = settings::load().theme;
                            let native = match theme.as_str() {
                                "dark" => Some(tauri::Theme::Dark),
                                "light" => Some(tauri::Theme::Light),
                                _ => None,
                            };
                            let _ = window.set_theme(native);
                            let dark = native == Some(tauri::Theme::Dark)
                                || (native.is_none()
                                    && window.theme().ok() == Some(tauri::Theme::Dark));
                            reveal_window(&window, dark);
                        }
                    }
                });
            });
            Ok(())
        })
        .manage(watcher::FileWatcher::default())
        .on_window_event(|window, event| {
            let ready = window
                .state::<WindowReady>()
                .0
                .load(std::sync::atomic::Ordering::SeqCst);
            window
                .state::<window_state::WindowStateTracker>()
                .on_window_event(window, event, ready);
        })
        .invoke_handler(tauri::generate_handler![
            show_ready_window,
            commands::open_file,
            commands::save_file,
            commands::file_fingerprint,
            commands::watch_files,
            commands::clear_file_watches,
            commands::open_compare,
            commands::diff_text,
            commands::classify_paths,
            commands::open_folder_window,
            commands::take_initial_requests,
            commands::compare_folders,
            commands::cancel_job,
            commands::get_settings,
            commands::set_settings,
            commands::get_recent,
            commands::paths_exist,
            commands::record_recent,
            commands::remove_recent,
            commands::clear_recent,
            commands::finder_action_status,
            commands::install_finder_action,
            commands::uninstall_finder_action,
            updater::can_self_update,
            updater::open_releases_page,
            updater::check_update,
            updater::download_update,
            updater::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Naran");
}
