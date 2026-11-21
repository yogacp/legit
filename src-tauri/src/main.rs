// No console window next to the app on Windows release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};
use tauri::path::BaseDirectory;
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{
    AppHandle, DragDropEvent, Manager, RunEvent, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent, Wry,
};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

const SETTINGS_MENU_ID: &str = "settings";
/// The page listens for this event; the menu has no other way in because the pages get no Tauri commands
const OPEN_SETTINGS_SCRIPT: &str = "window.dispatchEvent(new Event('legit:open-settings'))";
/// Menu items that tell the page what to do. Each id is an action name the page accepts (src/lib/menu.js);
/// the list is checked against that file by tests/menu.test.js. Nothing else is ever sent to a page.
const MENU_ACTIONS: &[&str] = &[
    "new",
    "open",
    "close-tab",
    "toggle-tabbar",
    "theme-system",
    "theme-light",
    "theme-dark",
    "toggle-sidebar",
    "toggle-branch-labels",
    "toggle-tag-labels",
    "view-working",
    "view-history",
    "view-worktrees",
    "repo-settings",
    "refresh",
    "commit",
    "stash",
    "push",
    "pull",
    "fetch",
    "checkout",
    "branch",
    "merge",
    "tag",
    "archive",
    "rebase",
    "add-remote",
    "view-remote",
    "pull-request",
    "show-folder",
    "open-terminal",
    "create-patch",
    "stage",
    "unstage",
    "untrack",
    "ignore",
    "reset",
    "continue",
    "abort",
    "resolve-ours",
    "resolve-theirs",
    "show-repositories",
    "prev-tab",
    "next-tab",
    "move-tab",
    "help",
];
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

/// The script that delivers a menu action to the page, or nothing for an id that is not an action.
/// The action is a fixed name from MENU_ACTIONS, never text from the page or the user.
fn menu_script(action: &str) -> Option<String> {
    MENU_ACTIONS.contains(&action).then(|| {
        format!("window.dispatchEvent(new CustomEvent('legit:menu', {{ detail: '{action}' }}))")
    })
}

/// A menu item; if the shortcut cannot be used the item is still there, only without it,
/// so a bad shortcut can never stop the app from starting.
fn item(
    app: &AppHandle,
    id: &str,
    text: &str,
    accelerator: Option<&str>,
) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::with_id(app, id, text, true, accelerator)
        .or_else(|_| MenuItem::with_id(app, id, text, true, None::<&str>))
}

/// The menu bar: File, Edit and Window like any app, plus the actions of Legit. On macOS Settings… sits in the
/// app menu; on Windows and Linux it is in File.
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let separator = || PredefinedMenuItem::separator(app);
    let settings = item(app, SETTINGS_MENU_ID, "Settings…", Some("CmdOrCtrl+,"))?;
    let menu = Menu::new(app)?;

    if cfg!(target_os = "macos") {
        let app_submenu = Submenu::with_items(
            app,
            "Legit",
            true,
            &[
                &PredefinedMenuItem::about(app, None, None)?,
                &separator()?,
                &settings,
                &separator()?,
                &PredefinedMenuItem::services(app, None)?,
                &separator()?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::hide_others(app, None)?,
                &PredefinedMenuItem::show_all(app, None)?,
                &separator()?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?;
        menu.append(&app_submenu)?;
    }

    let new = item(app, "new", "New…", Some("CmdOrCtrl+N"))?;
    let open = item(app, "open", "Open…", Some("CmdOrCtrl+O"))?;
    let close_tab = item(app, "close-tab", "Close Tab", Some("CmdOrCtrl+W"))?;
    let file = Submenu::new(app, "File", true)?;
    file.append_items(&[&new, &open, &separator()?, &close_tab])?;
    if !cfg!(target_os = "macos") {
        file.append_items(&[
            &separator()?,
            &settings,
            &separator()?,
            &PredefinedMenuItem::quit(app, None)?,
        ])?;
    }
    menu.append(&file)?;

    menu.append(&Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &separator()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?)?;

    let appearance = Submenu::with_items(
        app,
        "Appearance",
        true,
        &[
            &item(app, "theme-system", "System", None)?,
            &item(app, "theme-light", "Light", None)?,
            &item(app, "theme-dark", "Dark", None)?,
        ],
    )?;
    menu.append(&Submenu::with_items(
        app,
        "View",
        true,
        &[
            &item(app, "toggle-tabbar", "Toggle Tab Bar", None)?,
            &appearance,
            &separator()?,
            &item(app, "toggle-sidebar", "Toggle Sidebar", Some("CmdOrCtrl+Shift+K"))?,
            &separator()?,
            &item(app, "view-working", "Working Copy", Some("CmdOrCtrl+1"))?,
            &item(app, "view-history", "History", Some("CmdOrCtrl+2"))?,
            &item(app, "view-worktrees", "Worktrees", Some("CmdOrCtrl+3"))?,
            &separator()?,
            &item(app, "toggle-branch-labels", "Toggle Branch Labels", None)?,
            &item(app, "toggle-tag-labels", "Toggle Tag Labels", None)?,
            &separator()?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?)?;

    menu.append(&repository_menu(app)?)?;
    menu.append(&actions_menu(app)?)?;

    let window = Submenu::with_id(app, WINDOW_SUBMENU_ID, "Window", true)?;
    window.append_items(&[
        &PredefinedMenuItem::minimize(app, None)?,
        &PredefinedMenuItem::maximize(app, None)?,
        &separator()?,
        &item(app, "show-repositories", "Show Repository Browser", Some("CmdOrCtrl+0"))?,
        &separator()?,
        &item(app, "prev-tab", "Show Previous Tab", Some("Ctrl+Shift+Tab"))?,
        &item(app, "next-tab", "Show Next Tab", Some("Ctrl+Tab"))?,
        &item(app, "move-tab", "Move Tab to New Window", None)?,
    ])?;
    if cfg!(target_os = "macos") {
        window.append_items(&[&separator()?, &PredefinedMenuItem::bring_all_to_front(app, None)?])?;
    }
    menu.append(&window)?;
    menu.append(&Submenu::with_id_and_items(
        app,
        HELP_SUBMENU_ID,
        "Help",
        true,
        &[&item(app, "help", "Keyboard Shortcuts", Some("CmdOrCtrl+Shift+/"))?],
    )?)?;
    Ok(menu)
}

fn repository_menu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let separator = || PredefinedMenuItem::separator(app);
    Submenu::with_items(
        app,
        "Repository",
        true,
        &[
            &item(app, "repo-settings", "Repository Settings…", Some("CmdOrCtrl+Shift+,"))?,
            &separator()?,
            &item(app, "refresh", "Refresh", Some("CmdOrCtrl+R"))?,
            &separator()?,
            &item(app, "commit", "Commit…", Some("CmdOrCtrl+Shift+C"))?,
            &item(app, "stash", "Stash Changes…", Some("CmdOrCtrl+Shift+S"))?,
            &separator()?,
            &item(app, "push", "Push", Some("CmdOrCtrl+Shift+P"))?,
            &item(app, "pull", "Pull", Some("CmdOrCtrl+Shift+L"))?,
            &item(app, "fetch", "Fetch", Some("CmdOrCtrl+Shift+F"))?,
            &separator()?,
            &item(app, "checkout", "Checkout…", Some("CmdOrCtrl+Alt+U"))?,
            &separator()?,
            &item(app, "branch", "Branch…", Some("CmdOrCtrl+Shift+B"))?,
            &item(app, "merge", "Merge…", Some("CmdOrCtrl+Shift+M"))?,
            &item(app, "tag", "Tag…", Some("CmdOrCtrl+Shift+T"))?,
            &item(app, "archive", "Archive…", None)?,
            &item(app, "rebase", "Interactive Rebase…", None)?,
            &separator()?,
            &item(app, "add-remote", "Add Remote…", None)?,
            &separator()?,
            &item(app, "view-remote", "View Remote", Some("CmdOrCtrl+Shift+W"))?,
            &item(app, "pull-request", "Create Pull Request…", Some("CmdOrCtrl+Alt+P"))?,
        ],
    )
}

fn actions_menu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let separator = || PredefinedMenuItem::separator(app);
    let folder = if cfg!(target_os = "macos") {
        "Show in Finder"
    } else if cfg!(target_os = "windows") {
        "Show in Explorer"
    } else {
        "Show in File Manager"
    };
    let resolve = Submenu::with_items(
        app,
        "Resolve Conflicts",
        true,
        &[
            &item(app, "resolve-ours", "Keep Current Version", None)?,
            &item(app, "resolve-theirs", "Keep Incoming Version", None)?,
        ],
    )?;
    Submenu::with_items(
        app,
        "Actions",
        true,
        &[
            &item(app, "show-folder", folder, None)?,
            &item(app, "open-terminal", "Open in Terminal", Some("CmdOrCtrl+Alt+T"))?,
            &separator()?,
            &item(app, "create-patch", "Create Patch…", None)?,
            &separator()?,
            &item(app, "stage", "Add to Index", Some("CmdOrCtrl+Shift+="))?,
            &item(app, "unstage", "Unstage from Index", Some("CmdOrCtrl+Shift+-"))?,
            &item(app, "untrack", "Stop Tracking…", None)?,
            &item(app, "ignore", "Ignore…", None)?,
            &separator()?,
            &item(app, "reset", "Reset to Commit…", Some("CmdOrCtrl+Alt+R"))?,
            &separator()?,
            &item(app, "continue", "Continue", None)?,
            &item(app, "abort", "Abort", None)?,
            &resolve,
        ],
    )
}

/// Menu actions go to the window you are looking at, or the main window when none has focus.
fn target_window(app: &AppHandle) -> Option<WebviewWindow> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|window| window.is_focused().unwrap_or(false))
        .or_else(|| windows.get("main"))
        .cloned()
}

fn on_menu(app: &AppHandle, id: &str) {
    let script = if id == SETTINGS_MENU_ID {
        Some(OPEN_SETTINGS_SCRIPT.to_owned())
    } else {
        menu_script(id)
    };
    if let (Some(script), Some(window)) = (script, target_window(app)) {
        let _ = window.eval(&script);
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .menu(app_menu)
        .on_window_event(on_window_event)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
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
    fn menu_actions_reach_the_page_only_from_the_fixed_list() {
        assert_eq!(
            menu_script("close-tab").unwrap(),
            "window.dispatchEvent(new CustomEvent('legit:menu', { detail: 'close-tab' }))"
        );
        for id in ["", "settings", "close-tab'); alert(1); ('", "__tauri_window_menu__", "NEW"] {
            assert!(menu_script(id).is_none(), "{id}");
        }
        let mut sorted = MENU_ACTIONS.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), MENU_ACTIONS.len(), "every action once");
        assert!(MENU_ACTIONS
            .iter()
            .all(|a| a.chars().all(|c| c.is_ascii_lowercase() || c == '-')));
    }

    #[test]
    fn every_shortcut_in_the_menu_is_one_the_menu_library_accepts() {
        use std::str::FromStr;
        let source = include_str!("main.rs");
        let shortcuts: Vec<&str> = source
            .split("Some(\"")
            .skip(1)
            .filter_map(|rest| rest.split('"').next())
            .filter(|text| text.starts_with("CmdOrCtrl") || text.starts_with("Ctrl"))
            .collect();
        assert!(shortcuts.len() >= 20, "found {}", shortcuts.len());
        let mut seen = std::collections::HashSet::new();
        for shortcut in shortcuts {
            assert!(
                muda::accelerator::Accelerator::from_str(shortcut).is_ok(),
                "{shortcut}"
            );
            assert!(seen.insert(shortcut), "{shortcut} is used twice");
        }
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
