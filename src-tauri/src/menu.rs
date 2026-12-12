//! The menu bar: what each item asks the page to do, and what the page tells the menu about itself.
//!
//! The menu reaches the page with a `legit:menu` event that carries one name from `MENU_ACTIONS`.
//! The page reaches the menu with the single command `menu_state`: a small typed record (which items
//! apply, the recent repositories), accepted only from the app's own pages.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Mutex;

use serde::Deserialize;
use tauri::menu::{
    Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Manager, WebviewWindow, Window, WindowEvent, Wry};

use crate::AppPort;

pub const SETTINGS_MENU_ID: &str = "settings";
/// The page listens for this event; Settings was the first menu item and keeps its own event.
const OPEN_SETTINGS_SCRIPT: &str = "window.dispatchEvent(new Event('legit:open-settings'))";

/// Menu items that tell the page what to do. Each id is an action name the page accepts (src/lib/menu.js);
/// the list is checked against that file by tests/menu.test.js. Nothing else is ever sent to a page.
pub const MENU_ACTIONS: &[&str] = &[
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
    "add-submodule",
    "add-subtree",
    "git-lfs",
    "git-flow",
    "view-remote",
    "pull-request",
    "show-folder",
    "open-terminal",
    "create-patch",
    "blame",
    "apply-patch",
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
    "about",
    "show-hosted",
    "ssh-keys",
    "open-recent-0",
    "open-recent-1",
    "open-recent-2",
    "open-recent-3",
    "open-recent-4",
    "open-recent-5",
    "open-recent-6",
    "open-recent-7",
    "clear-recent",
];

const MAX_RECENT: usize = 8;
const MAX_LABEL: usize = 80;

/// What a page says about itself so the menu can enable the items that apply. Every field is a plain
/// value; an unknown field or a number out of range makes the whole record invalid.
#[derive(Debug, Default, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct MenuState {
    pub repo_open: bool,
    pub working: bool,
    pub tabs: u8,
    pub operation: bool,
    pub worktrees: bool,
    pub can_open: bool,
    pub has_remote: bool,
    pub commit: bool,
    pub file: bool,
    pub tracked: bool,
    pub untracked: bool,
    pub conflict: bool,
    pub blame: bool,
    pub recent: Vec<String>,
}

/// Whether the item with this id applies to what the page reported.
pub fn enabled_for(id: &str, s: &MenuState) -> bool {
    let repo = s.repo_open;
    let files = repo && s.working;
    match id {
        "close-tab" | "move-tab" => repo && s.tabs > 0,
        "prev-tab" | "next-tab" => s.tabs > 1,
        "clear-recent" => !s.recent.is_empty(),
        "view-worktrees" => repo && s.worktrees,
        "view-remote" | "pull-request" => repo && s.can_open && s.has_remote,
        "show-folder" | "open-terminal" => repo && s.can_open,
        "create-patch" | "reset" => repo && s.commit,
        "blame" => repo && s.blame,
        "stage" | "unstage" => files && s.file,
        "untrack" => files && s.tracked,
        "ignore" => files && s.untracked,
        "resolve-ours" | "resolve-theirs" => files && s.conflict,
        "continue" | "abort" => repo && s.operation,
        "repo-settings" | "refresh" | "commit" | "stash" | "push" | "pull" | "fetch"
        | "checkout" | "branch" | "merge" | "tag" | "archive" | "rebase" | "add-remote" | "add-submodule" | "add-subtree" | "git-lfs" | "git-flow"
        | "view-working" | "view-history" | "apply-patch" => repo,
        _ => true,
    }
}

/// The script that delivers a menu action to the page, or nothing for an id that is not an action.
/// The action is a fixed name from MENU_ACTIONS, never text from the page or the user.
pub fn menu_script(action: &str) -> Option<String> {
    MENU_ACTIONS.contains(&action).then(|| {
        format!("window.dispatchEvent(new CustomEvent('legit:menu', {{ detail: '{action}' }}))")
    })
}

/// A repository name as a menu label: no control characters, not too long.
fn clean_label(name: &str) -> String {
    name.chars()
        .filter(|c| !c.is_control())
        .take(MAX_LABEL)
        .collect()
}

/// The items the page can enable or disable, and the Open Recent submenu.
pub struct MenuItems {
    items: HashMap<String, MenuItem<Wry>>,
    recent: Submenu<Wry>,
    shown_recent: Mutex<Vec<String>>,
}

/// The last record each window sent; the menu follows the window you are looking at.
#[derive(Default)]
pub struct MenuStates(Mutex<HashMap<String, MenuState>>);

struct Bar<'a> {
    app: &'a AppHandle,
    items: RefCell<HashMap<String, MenuItem<Wry>>>,
}

impl Bar<'_> {
    /// A menu item that is remembered by id; if its shortcut cannot be used the item is still there,
    /// only without the shortcut, so a bad shortcut can never stop the app from starting.
    fn item(&self, id: &str, text: &str, accelerator: Option<&str>) -> tauri::Result<MenuItem<Wry>> {
        let item = MenuItem::with_id(self.app, id, text, true, accelerator)
            .or_else(|_| MenuItem::with_id(self.app, id, text, true, None::<&str>))?;
        self.items.borrow_mut().insert(id.to_owned(), item.clone());
        Ok(item)
    }

    fn separator(&self) -> tauri::Result<PredefinedMenuItem<Wry>> {
        PredefinedMenuItem::separator(self.app)
    }
}

/// The menu bar: File, Edit, View, Repository, Actions and Window like any app. On macOS Settings… sits
/// in the app menu; on Windows and Linux it is in File.
pub fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let bar = Bar {
        app,
        items: RefCell::new(HashMap::new()),
    };
    let menu = Menu::new(app)?;
    let settings = MenuItem::with_id(app, SETTINGS_MENU_ID, "Settings…", true, Some("CmdOrCtrl+,"))?;
    let ssh_keys = bar.item("ssh-keys", "SSH Keys…", None)?;

    if cfg!(target_os = "macos") {
        menu.append(&Submenu::with_items(
            app,
            "Legit",
            true,
            &[
                &bar.item("about", "About Legit", None)?,
                &bar.separator()?,
                &settings,
                &ssh_keys,
                &bar.separator()?,
                &PredefinedMenuItem::services(app, None)?,
                &bar.separator()?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::hide_others(app, None)?,
                &PredefinedMenuItem::show_all(app, None)?,
                &bar.separator()?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?)?;
    }

    let recent = Submenu::new(app, "Open Recent", true)?;
    let file = Submenu::new(app, "File", true)?;
    file.append_items(&[
        &bar.item("new", "New…", Some("CmdOrCtrl+N"))?,
        &bar.item("open", "Open…", Some("CmdOrCtrl+O"))?,
        &recent,
        &bar.separator()?,
        &bar.item("close-tab", "Close Tab", Some("CmdOrCtrl+W"))?,
    ])?;
    if !cfg!(target_os = "macos") {
        file.append_items(&[
            &bar.separator()?,
            &settings,
            &ssh_keys,
            &bar.separator()?,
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
            &bar.separator()?,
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
            &bar.item("theme-system", "System", None)?,
            &bar.item("theme-light", "Light", None)?,
            &bar.item("theme-dark", "Dark", None)?,
        ],
    )?;
    menu.append(&Submenu::with_items(
        app,
        "View",
        true,
        &[
            &bar.item("toggle-tabbar", "Toggle Tab Bar", None)?,
            &appearance,
            &bar.separator()?,
            &bar.item("toggle-sidebar", "Toggle Sidebar", Some("CmdOrCtrl+Shift+K"))?,
            &bar.separator()?,
            &bar.item("view-working", "Working Copy", Some("CmdOrCtrl+1"))?,
            &bar.item("view-history", "History", Some("CmdOrCtrl+2"))?,
            &bar.item("view-worktrees", "Worktrees", Some("CmdOrCtrl+3"))?,
            &bar.separator()?,
            &bar.item("toggle-branch-labels", "Toggle Branch Labels", None)?,
            &bar.item("toggle-tag-labels", "Toggle Tag Labels", None)?,
            &bar.separator()?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?)?;

    menu.append(&repository_menu(&bar)?)?;
    menu.append(&actions_menu(&bar)?)?;

    let window = Submenu::with_id(app, WINDOW_SUBMENU_ID, "Window", true)?;
    window.append_items(&[
        &PredefinedMenuItem::minimize(app, None)?,
        &PredefinedMenuItem::maximize(app, None)?,
        &bar.separator()?,
        &bar.item("show-repositories", "Show Repository Browser", Some("CmdOrCtrl+0"))?,
        &bar.item("show-hosted", "Show Remote Hosted Repositories", Some("CmdOrCtrl+Shift+H"))?,
        &bar.separator()?,
        &bar.item("prev-tab", "Show Previous Tab", Some("Ctrl+Shift+Tab"))?,
        &bar.item("next-tab", "Show Next Tab", Some("Ctrl+Tab"))?,
        &bar.item("move-tab", "Move Tab to New Window", None)?,
    ])?;
    if cfg!(target_os = "macos") {
        window.append_items(&[&bar.separator()?, &PredefinedMenuItem::bring_all_to_front(app, None)?])?;
    }
    menu.append(&window)?;
    let help = Submenu::with_id(app, HELP_SUBMENU_ID, "Help", true)?;
    help.append(&bar.item("help", "Keyboard Shortcuts", Some("CmdOrCtrl+Shift+/"))?)?;
    if !cfg!(target_os = "macos") {
        help.append(&bar.separator()?)?;
        help.append(&bar.item("about", "About Legit", None)?)?;
    }
    menu.append(&help)?;

    app.manage(MenuItems {
        items: bar.items.into_inner(),
        recent,
        shown_recent: Mutex::new(Vec::new()),
    });
    app.manage(MenuStates::default());
    apply(app, &MenuState::default());
    Ok(menu)
}

fn repository_menu(bar: &Bar) -> tauri::Result<Submenu<Wry>> {
    Submenu::with_items(
        bar.app,
        "Repository",
        true,
        &[
            &bar.item("repo-settings", "Repository Settings…", Some("CmdOrCtrl+Shift+,"))?,
            &bar.separator()?,
            &bar.item("refresh", "Refresh", Some("CmdOrCtrl+R"))?,
            &bar.separator()?,
            &bar.item("commit", "Commit…", Some("CmdOrCtrl+Shift+C"))?,
            &bar.item("stash", "Stash Changes…", Some("CmdOrCtrl+Shift+S"))?,
            &bar.separator()?,
            &bar.item("push", "Push", Some("CmdOrCtrl+Shift+P"))?,
            &bar.item("pull", "Pull", Some("CmdOrCtrl+Shift+L"))?,
            &bar.item("fetch", "Fetch", Some("CmdOrCtrl+Shift+F"))?,
            &bar.separator()?,
            &bar.item("checkout", "Checkout…", Some("CmdOrCtrl+Alt+U"))?,
            &bar.separator()?,
            &bar.item("branch", "Branch…", Some("CmdOrCtrl+Shift+B"))?,
            &bar.item("merge", "Merge…", Some("CmdOrCtrl+Shift+M"))?,
            &bar.item("tag", "Tag…", Some("CmdOrCtrl+Shift+T"))?,
            &bar.item("archive", "Archive…", None)?,
            &bar.item("rebase", "Interactive Rebase…", None)?,
            &bar.separator()?,
            &bar.item("add-remote", "Add Remote…", None)?,
            &bar.item("add-submodule", "Add Submodule…", None)?,
            &bar.item("add-subtree", "Add/Link Subtree…", None)?,
            &bar.item("git-lfs", "Git LFS…", None)?,
            &bar.item("git-flow", "Git Flow…", None)?,
            &bar.separator()?,
            &bar.item("view-remote", "View Remote", Some("CmdOrCtrl+Shift+W"))?,
            &bar.item("pull-request", "Create Pull Request…", Some("CmdOrCtrl+Alt+P"))?,
        ],
    )
}

fn actions_menu(bar: &Bar) -> tauri::Result<Submenu<Wry>> {
    let folder = if cfg!(target_os = "macos") {
        "Show in Finder"
    } else if cfg!(target_os = "windows") {
        "Show in Explorer"
    } else {
        "Show in File Manager"
    };
    let resolve = Submenu::with_items(
        bar.app,
        "Resolve Conflicts",
        true,
        &[
            &bar.item("resolve-ours", "Keep Current Version", None)?,
            &bar.item("resolve-theirs", "Keep Incoming Version", None)?,
        ],
    )?;
    Submenu::with_items(
        bar.app,
        "Actions",
        true,
        &[
            &bar.item("show-folder", folder, None)?,
            &bar.item("open-terminal", "Open in Terminal", Some("CmdOrCtrl+Alt+T"))?,
            &bar.separator()?,
            &bar.item("create-patch", "Create Patch…", None)?,
            &bar.item("apply-patch", "Apply Patch…", None)?,
            &bar.item("blame", "Annotate (Git Blame)…", Some("CmdOrCtrl+Alt+B"))?,
            &bar.separator()?,
            &bar.item("stage", "Add to Index", Some("CmdOrCtrl+Shift+="))?,
            &bar.item("unstage", "Unstage from Index", Some("CmdOrCtrl+Shift+-"))?,
            &bar.item("untrack", "Stop Tracking…", None)?,
            &bar.item("ignore", "Ignore…", None)?,
            &bar.separator()?,
            &bar.item("reset", "Reset to Commit…", Some("CmdOrCtrl+Alt+R"))?,
            &bar.separator()?,
            &bar.item("continue", "Continue", None)?,
            &bar.item("abort", "Abort", None)?,
            &resolve,
        ],
    )
}

/// Enables the items that apply to this state and shows its recent repositories.
fn apply(app: &AppHandle, state: &MenuState) {
    let Some(menu) = app.try_state::<MenuItems>() else {
        return;
    };
    for (id, item) in &menu.items {
        let _ = item.set_enabled(enabled_for(id, state));
    }
    let names: Vec<String> = state.recent.iter().take(MAX_RECENT).map(|n| clean_label(n)).collect();
    let Ok(mut shown) = menu.shown_recent.lock() else {
        return;
    };
    if *shown == names {
        return;
    }
    if let Ok(old) = menu.recent.items() {
        for item in old {
            let _ = menu.recent.remove(&item);
        }
    }
    if names.is_empty() {
        if let Ok(none) = MenuItem::with_id(app, "no-recent", "No Recent Repositories", false, None::<&str>) {
            let _ = menu.recent.append(&none);
        }
    } else {
        for (index, name) in names.iter().enumerate() {
            if let Ok(item) = MenuItem::with_id(app, format!("open-recent-{index}"), name, true, None::<&str>) {
                let _ = menu.recent.append(&item);
            }
        }
        if let (Ok(separator), Ok(clear)) = (
            PredefinedMenuItem::separator(app),
            MenuItem::with_id(app, "clear-recent", "Clear Menu", true, None::<&str>),
        ) {
            let _ = menu.recent.append(&separator);
            let _ = menu.recent.append(&clear);
        }
    }
    *shown = names;
}

/// The command a page calls to tell the menu what applies. Only the app's own pages may call it.
#[tauri::command]
pub fn menu_state(
    window: WebviewWindow,
    state: MenuState,
    port: tauri::State<AppPort>,
    states: tauri::State<MenuStates>,
) -> Result<(), String> {
    crate::require_app_page(&window, port.0)?;
    if let Ok(mut all) = states.0.lock() {
        all.insert(window.label().to_owned(), state.clone());
    }
    if window.is_focused().unwrap_or(true) {
        apply(window.app_handle(), &state);
    }
    Ok(())
}

/// The menu follows the window in front, and forgets a window that is closed.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    let Some(states) = app.try_state::<MenuStates>() else {
        return;
    };
    match event {
        WindowEvent::Focused(true) => {
            let state = states
                .0
                .lock()
                .ok()
                .and_then(|all| all.get(window.label()).cloned())
                .unwrap_or_default();
            apply(app, &state);
        }
        WindowEvent::Destroyed => {
            if let Ok(mut all) = states.0.lock() {
                all.remove(window.label());
            }
        }
        _ => {}
    }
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

pub fn on_menu(app: &AppHandle, id: &str) {
    let script = if id == SETTINGS_MENU_ID {
        Some(OPEN_SETTINGS_SCRIPT.to_owned())
    } else {
        menu_script(id)
    };
    if let (Some(script), Some(window)) = (script, target_window(app)) {
        let _ = window.eval(&script);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn everything() -> MenuState {
        MenuState {
            repo_open: true,
            working: true,
            tabs: 3,
            operation: true,
            worktrees: true,
            can_open: true,
            has_remote: true,
            commit: true,
            file: true,
            tracked: true,
            untracked: true,
            conflict: true,
            blame: true,
            recent: vec!["shop".to_owned()],
        }
    }

    #[test]
    fn menu_actions_reach_the_page_only_from_the_fixed_list() {
        assert_eq!(
            menu_script("close-tab").unwrap(),
            "window.dispatchEvent(new CustomEvent('legit:menu', { detail: 'close-tab' }))"
        );
        for id in ["", "settings", "close-tab'); alert(1); ('", "__tauri_window_menu__", "NEW", "no-recent", "open-recent-8"] {
            assert!(menu_script(id).is_none(), "{id}");
        }
        let mut sorted = MENU_ACTIONS.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), MENU_ACTIONS.len(), "every action once");
        assert!(MENU_ACTIONS
            .iter()
            .all(|a| a.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')));
    }

    #[test]
    fn nothing_that_needs_a_repository_is_enabled_without_one() {
        let nothing = MenuState::default();
        let always = ["new", "open", "toggle-tabbar", "theme-system", "theme-light", "theme-dark", "toggle-sidebar", "toggle-branch-labels", "toggle-tag-labels", "show-repositories", "show-hosted", "ssh-keys", "help", "about"];
        for action in MENU_ACTIONS {
            let expected = always.contains(action) || action.starts_with("open-recent-");
            assert_eq!(enabled_for(action, &nothing), expected, "{action}");
        }
    }

    #[test]
    fn every_action_can_be_enabled_by_some_state() {
        for action in MENU_ACTIONS {
            assert!(enabled_for(action, &everything()), "{action} is never enabled");
        }
    }

    #[test]
    fn items_follow_the_part_of_the_state_they_depend_on() {
        let mut s = everything();
        s.working = false;
        assert!(!enabled_for("stage", &s) && !enabled_for("untrack", &s) && !enabled_for("resolve-ours", &s));
        assert!(enabled_for("create-patch", &s) && enabled_for("push", &s));
        s = everything();
        s.tabs = 1;
        assert!(!enabled_for("next-tab", &s) && enabled_for("close-tab", &s));
        s.repo_open = false;
        assert!(!enabled_for("close-tab", &s) && !enabled_for("move-tab", &s));
        s = everything();
        s.can_open = false;
        assert!(!enabled_for("show-folder", &s) && !enabled_for("view-remote", &s));
        s.can_open = true;
        s.has_remote = false;
        assert!(enabled_for("show-folder", &s) && !enabled_for("pull-request", &s));
        s = everything();
        s.recent.clear();
        assert!(!enabled_for("clear-recent", &s));
    }

    #[test]
    fn a_state_is_typed_and_nothing_else_gets_through() {
        let ok: MenuState = serde_json::from_str(
            r#"{"repoOpen":true,"working":false,"tabs":2,"operation":false,"worktrees":false,"canOpen":true,"hasRemote":false,"commit":true,"file":false,"tracked":false,"untracked":false,"conflict":false,"blame":false,"recent":["a","b"]}"#,
        )
        .unwrap();
        assert!(ok.repo_open && ok.tabs == 2 && ok.recent.len() == 2);
        for bad in [
            r#"{"repoOpen":true,"extra":1}"#,
            r#"{"tabs":300}"#,
            r#"{"tabs":-1}"#,
            r#"{"repoOpen":"yes"}"#,
            r#"{"recent":[1]}"#,
            r#""text""#,
            r#"5"#,
        ] {
            assert!(serde_json::from_str::<MenuState>(bad).is_err(), "{bad}");
        }
        assert_eq!(serde_json::from_str::<MenuState>("{}").unwrap(), MenuState::default());
    }

    #[test]
    fn labels_have_no_control_characters_and_a_limit() {
        assert_eq!(clean_label("shop\n\u{7}x"), "shopx");
        assert_eq!(clean_label(&"a".repeat(200)).chars().count(), 80);
    }

    #[test]
    fn every_shortcut_in_the_menu_is_one_the_menu_library_accepts() {
        use std::str::FromStr;
        let source = include_str!("menu.rs");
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
}
