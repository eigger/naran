fn main() {
    // Embed an app manifest that declares the sparse package identity, so the app
    // runs with package identity when launched (same as spike 1's host exe).
    let win = tauri_build::WindowsAttributes::new().app_manifest(include_str!("app.manifest"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(win)).expect("tauri build");
}
