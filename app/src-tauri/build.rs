fn main() {
    // Embed an app manifest that declares the sparse package identity (see app.manifest), so
    // naran.exe runs with package identity when launched. It keeps tauri-build's default content.
    println!("cargo:rerun-if-changed=app.manifest");
    let win = tauri_build::WindowsAttributes::new().app_manifest(include_str!("app.manifest"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(win))
        .expect("failed to run tauri-build");
}
