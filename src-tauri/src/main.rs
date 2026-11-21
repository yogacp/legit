// No console window next to the app on Windows release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
use tauri::path::BaseDirectory;
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{
    AppHandle, DragDropEvent, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, Window,
    WindowEvent, Wry,
};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

const SETTINGS_MENU_ID: &str = "settings";
/// The page listens for this event; the menu has no other way in because the pages get no Tauri commands
const OPEN_SETTINGS_SCRIPT: &str = "window.dispatchEvent(new Event('legit:open-settings'))";
const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);
static WINDOW_COUNT: AtomicUsize = AtomicUsize::new(0);

/// The Node server the windows talk to. Holding the child keeps its stdin open; the server exits when that closes.
struct Server {
    child: Mutex<Option<CommandChild>>,
}

/// Only the app's own server may be shown in a window or opened as a new one.
fn is_app_url(url: &Url, port: u16) -> bool {
    url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost") | Some("127.0.0.1"))
        && url.port() == Some(port)
        && url.username().is_empty()
        && url.password().is_none()
}

/// The bundled start page ("Starting Legit…") that the main window shows until the server answers.
fn is_start_page(url: &Url) -> bool {
    matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost"))
            | ("http", Some("tauri.localhost"))
            | ("https", Some("tauri.localhost"))
    )
}

/// What the page gets when files are dropped on the window: the paths as JSON data, never as code.
/// Only the first few are passed on; the page validates them with the server like any other folder choice.
fn drop_script(paths: &[PathBuf]) -> String {
    let list: Vec<String> = paths
        .iter()
        .take(20)
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let json = serde_json::to_string(&list).unwrap_or_else(|_| "[]".to_owned());
    format!("window.dispatchEvent(new CustomEvent('legit:drop', {{ detail: {json} }}))")
}

/// The page cannot see where a dropped folder is, so the desktop app tells it (the pages get no Tauri commands).
fn on_window_event(window: &Window, event: &WindowEvent) {
    let WindowEvent::DragDrop(drag) = event else {
        return;
    };
    let script = match drag {
        DragDropEvent::Drop { paths, .. } => drop_script(paths),
        DragDropEvent::Enter { .. } => "window.dispatchEvent(new Event('legit:drag-enter'))".to_owned(),
        DragDropEvent::Leave => "window.dispatchEvent(new Event('legit:drag-leave'))".to_owned(),
        _ => return,
    };
    if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
        let _ = webview.eval(&script);
    }
}

fn new_token() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Asks the OS for a free loopback port. Another program could take it before the server binds; startup then fails visibly.
fn free_port() -> std::io::Result<u16> {
    Ok(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?
        .local_addr()?
        .port())
}

fn wait_for_server(port: u16) -> bool {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let started = Instant::now();
    while started.elapsed() < STARTUP_TIMEOUT {
        if TcpStream::connect_timeout(&address, Duration::from_millis(250)).is_ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

/// A file name that does not overwrite anything already in the folder: name.zip, name (1).zip, …
fn unique_path(folder: &Path, name: &str) -> PathBuf {
    let candidate = folder.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("download");
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    (1..)
        .map(|n| folder.join(format!("{stem} ({n}){extension}")))
        .find(|p| !p.exists())
        .expect("an unused file name")
}

/// Every window gets the same rules: stay on the app's server, open app links as app windows, save downloads to Downloads.
fn guarded<'a>(
    builder: WebviewWindowBuilder<'a, Wry, AppHandle>,
    app: &AppHandle,
    port: u16,
) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    let opener = app.clone();
    let downloads = app.path().download_dir().ok();
    builder
        .on_navigation(move |url| is_app_url(url, port) || is_start_page(url))
        .on_new_window(move |url, features| {
            if !is_app_url(&url, port) {
                return NewWindowResponse::Deny;
            }
            let label = format!("repo-{}", WINDOW_COUNT.fetch_add(1, Ordering::Relaxed));
            let builder = WebviewWindowBuilder::new(
                &opener,
                label,
                WebviewUrl::External("about:blank".parse().expect("about:blank")),
            )
            .title("Legit")
            .min_inner_size(900.0, 600.0)
            .window_features(features);
            match guarded(builder, &opener, port).build() {
                Ok(window) => NewWindowResponse::Create { window },
                Err(error) => {
                    eprintln!("legit: could not open a window: {error}");
                    NewWindowResponse::Deny
                }
            }
        })
        .on_download(move |_, event| {
            if let DownloadEvent::Requested { destination, .. } = event {
                let Some(folder) = downloads.as_deref() else {
                    return false;
                };
                let name = destination
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("download")
                    .to_owned();
                *destination = unique_path(folder, &name);
            }
            true
        })
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        })
}

fn start(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let port = free_port()?;
    let token = new_token()?;
    let data_dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&data_dir)?;
    let entry = app
        .path()
        .resolve("app/server/index.js", BaseDirectory::Resource)?;

    let mut path = std::env::var("PATH").unwrap_or_default();
    // Apps started from the Finder get a minimal PATH; add the usual places for git, git-credential-manager and ssh helpers
    if cfg!(target_os = "macos") {
        path = format!("{path}:/opt/homebrew/bin:/usr/local/bin");
    }

    let (mut events, child) = app
        .shell()
        .sidecar("node")?
        .args([entry.to_string_lossy().into_owned()])
        .envs([
            ("HOST", "127.0.0.1".to_owned()),
            ("PORT", port.to_string()),
            ("LEGIT_TOKEN", token.clone()),
            ("LEGIT_DATA_DIR", data_dir.to_string_lossy().into_owned()),
            ("LEGIT_EXIT_WITH_STDIN", "1".to_owned()),
            ("NO_COLOR", "1".to_owned()),
            ("PATH", path),
        ])
        .spawn()?;
    app.manage(Server {
        child: Mutex::new(Some(child)),
    });

    let main = guarded(
        WebviewWindowBuilder::new(&handle, "main", WebviewUrl::App("index.html".into())),
        &handle,
        port,
    )
    .title("Legit")
    .inner_size(1280.0, 820.0)
    .min_inner_size(900.0, 600.0)
    .build()?;

    let log_handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stdout(line) | CommandEvent::Stderr(line) => {
                    eprint!("{}", String::from_utf8_lossy(&line))
                }
                CommandEvent::Terminated(status) => {
                    eprintln!("legit: server stopped ({status:?})");
                    if let Some(window) = log_handle.get_webview_window("main") {
                        let _ = window.eval("window.legitFailed && window.legitFailed('The Legit server stopped. Restart the app; if it keeps happening, run it from a terminal to see why.')");
                    }
                }
                _ => {}
            }
        }
    });

    std::thread::spawn(move || {
        if wait_for_server(port) {
            let url = format!("http://localhost:{port}/?t={token}");
            match url.parse() {
                Ok(url) => {
                    let _ = main.navigate(url);
                }
                Err(error) => eprintln!("legit: bad start URL: {error}"),
            }
        } else {
            let _ = main.eval("window.legitFailed && window.legitFailed('The Legit server did not start within 20 seconds.')");
        }
    });
    Ok(())
}

/// The default menu (keeps Edit, so copy and paste work) plus Settings…: in the app menu on macOS,
/// in File on Windows, and in a File menu of its own on Linux, which has none by default.
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    let settings = MenuItem::with_id(
        app,
        SETTINGS_MENU_ID,
        "Settings…",
        true,
        Some("CmdOrCtrl+,"),
    )?;
    if cfg!(target_os = "macos") {
        // The first submenu is the app menu: About, separator, Services, …
        if let Some(MenuItemKind::Submenu(app_submenu)) = menu.items()?.into_iter().next() {
            app_submenu.insert(&settings, 2)?;
            app_submenu.insert(&PredefinedMenuItem::separator(app)?, 3)?;
        }
    } else if cfg!(target_os = "windows") {
        let file = menu.items()?.into_iter().find_map(|item| match item {
            MenuItemKind::Submenu(submenu) if submenu.text().ok().as_deref() == Some("File") => {
                Some(submenu)
            }
            _ => None,
        });
        if let Some(file) = file {
            file.prepend(&settings)?;
            file.insert(&PredefinedMenuItem::separator(app)?, 1)?;
        }
    } else {
        let file = Submenu::with_items(
            app,
            "File",
            true,
            &[
                &settings,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?;
        menu.prepend(&file)?;
    }
    Ok(menu)
}

/// Settings opens in the window you are looking at, or the main window when none has focus.
fn open_settings(app: &AppHandle) {
    let windows = app.webview_windows();
    let target = windows
        .values()
        .find(|window| window.is_focused().unwrap_or(false))
        .or_else(|| windows.get("main"));
    if let Some(window) = target {
        let _ = window.eval(OPEN_SETTINGS_SCRIPT);
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .menu(app_menu)
        .on_window_event(on_window_event)
        .on_menu_event(|app, event| {
            if event.id() == SETTINGS_MENU_ID {
                open_settings(app);
            }
        })
        .setup(|app| start(app))
        .build(tauri::generate_context!())
        .expect("error while starting Legit")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                // Dropping the child closes the server's stdin, which shuts it down cleanly (see LEGIT_EXIT_WITH_STDIN)
                if let Some(server) = app.try_state::<Server>() {
                    if let Ok(mut child) = server.child.lock() {
                        child.take();
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        text.parse().unwrap()
    }

    #[test]
    fn allows_only_the_apps_own_server() {
        assert!(is_app_url(&url("http://localhost:4317/?repo=shop"), 4317));
        assert!(is_app_url(&url("http://127.0.0.1:4317/"), 4317));
        assert!(!is_app_url(&url("http://localhost:4318/"), 4317));
        assert!(!is_app_url(&url("https://localhost:4317/"), 4317));
        assert!(!is_app_url(&url("http://evil.test:4317/"), 4317));
        assert!(!is_app_url(&url("http://user:pw@localhost:4317/"), 4317));
        assert!(!is_app_url(&url("http://localhost.evil.test:4317/"), 4317));
        assert!(!is_app_url(&url("file:///etc/passwd"), 4317));
        assert!(!is_app_url(&url("about:blank"), 4317));
    }

    #[test]
    fn recognises_only_the_bundled_start_page() {
        assert!(is_start_page(&url("tauri://localhost/index.html")));
        assert!(is_start_page(&url("http://tauri.localhost/index.html")));
        assert!(!is_start_page(&url("http://localhost/index.html")));
        assert!(!is_start_page(&url("https://tauri.localhost.evil.test/")));
    }

    #[test]
    fn dropped_paths_reach_the_page_as_data() {
        let script = drop_script(&[
            PathBuf::from("/Users/me/work"),
            PathBuf::from("/tmp/it's \"quoted\"\n</script>"),
        ]);
        assert!(script.starts_with("window.dispatchEvent(new CustomEvent('legit:drop', { detail: [\"/Users/me/work\","));
        assert!(script.contains("\\\"quoted\\\""));
        assert!(script.contains("\\n"));
        assert!(!script.contains('\n'));
        let many: Vec<PathBuf> = (0..50).map(|n| PathBuf::from(format!("/p{n}"))).collect();
        assert_eq!(drop_script(&many).matches("/p").count(), 20);
    }

    #[test]
    fn tokens_are_long_random_hex() {
        let a = new_token().unwrap();
        let b = new_token().unwrap();
        assert_eq!(a.len(), 48);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn downloads_never_overwrite_existing_files() {
        let folder =
            std::env::temp_dir().join(format!("legit-download-test-{}", new_token().unwrap()));
        std::fs::create_dir_all(&folder).unwrap();
        assert_eq!(unique_path(&folder, "abc.zip"), folder.join("abc.zip"));
        std::fs::write(folder.join("abc.zip"), b"x").unwrap();
        std::fs::write(folder.join("abc (1).zip"), b"x").unwrap();
        assert_eq!(unique_path(&folder, "abc.zip"), folder.join("abc (2).zip"));
        assert_eq!(unique_path(&folder, "README"), folder.join("README"));
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn free_port_is_usable() {
        let port = free_port().unwrap();
        assert!(port > 0);
        assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok());
    }
}
