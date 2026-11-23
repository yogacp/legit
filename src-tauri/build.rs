fn main() {
    // Only these commands exist for pages, and only the capability file in capabilities/ hands them out
    let app = tauri_build::AppManifest::new().commands(&["menu_state", "hosted_connect", "hosted_disconnect"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app))
        .expect("failed to run the Tauri build step");
}
