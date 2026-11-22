//! Hosted accounts (GitLab, GitHub): the token lives in the system keychain and nowhere else on disk.
//!
//! A page can connect or disconnect an account with two commands, and no command ever returns a token.
//! The server that lists repositories gets each account on its standard input as one JSON line and keeps
//! it in memory only; it learns of a disconnect the same way.

use std::sync::Mutex;

use serde_json::json;
use tauri::{Manager, State, Url, WebviewWindow};
use tauri_plugin_shell::process::CommandChild;

use crate::AppPort;

const INDEX_KEY: &str = "index";
const MAX_TOKEN: usize = 512;

/// Where tokens are kept. The real one is the system keychain; tests use memory.
pub trait TokenStore {
    fn set(&self, key: &str, value: &str) -> Result<(), String>;
    fn get(&self, key: &str) -> Result<Option<String>, String>;
    fn delete(&self, key: &str) -> Result<(), String>;
}

/// Where the account messages go: the server's standard input.
pub trait Sink {
    fn send(&self, line: &str) -> Result<(), String>;
}

pub struct KeyringStore {
    service: String,
}

impl KeyringStore {
    pub fn new(identifier: &str) -> Self {
        Self {
            service: format!("{identifier}.hosted"),
        }
    }

    fn entry(&self, key: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&self.service, key).map_err(keychain_error)
    }
}

/// What the page is told when the keychain says no. It never contains a secret.
fn keychain_error(error: keyring::Error) -> String {
    match error {
        keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_) => {
            "The system keychain is not available or refused access".to_owned()
        }
        other => format!("The system keychain reported: {other}"),
    }
}

impl TokenStore for KeyringStore {
    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.entry(key)?.set_password(value).map_err(keychain_error)
    }

    fn get(&self, key: &str) -> Result<Option<String>, String> {
        match self.entry(key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(keychain_error(error)),
        }
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        match self.entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(keychain_error(error)),
        }
    }
}

/// The server the windows talk to, as far as accounts are concerned: its standard input.
pub struct Server {
    pub child: Mutex<Option<CommandChild>>,
}

impl Sink for Server {
    fn send(&self, line: &str) -> Result<(), String> {
        let mut guard = self.child.lock().map_err(|_| "The server is not available".to_owned())?;
        let child = guard.as_mut().ok_or_else(|| "The server is not running".to_owned())?;
        child
            .write(format!("{line}\n").as_bytes())
            .map_err(|_| "The server did not take the account".to_owned())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Account {
    pub id: String,
    pub kind: &'static str,
    /// The origin of the host's API, without any path
    pub origin: String,
}

/// An account from what a page typed: GitHub is always its API; GitLab is the origin the person named,
/// which must be https, without a login, a path, a query or a fragment.
pub fn validate(kind: &str, url: &str) -> Result<Account, String> {
    let kind = match kind {
        "github" => "github",
        "gitlab" => "gitlab",
        _ => return Err("Choose GitLab or GitHub".to_owned()),
    };
    let url = if kind == "github" { "https://api.github.com" } else { url.trim() };
    let parsed = Url::parse(url).map_err(|_| "The address must look like https://git.example.com".to_owned())?;
    let host = parsed.host_str().unwrap_or_default();
    let plain = parsed.scheme() == "https"
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.path() == "/"
        && parsed.query().is_none()
        && parsed.fragment().is_none()
        && !host.is_empty()
        && host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    if !plain {
        return Err("The address must be an https:// address without a login or a path".to_owned());
    }
    let authority = match parsed.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    };
    Ok(Account {
        id: format!("{kind}:{authority}"),
        kind,
        origin: format!("https://{authority}"),
    })
}

pub fn valid_token(token: &str) -> bool {
    !token.is_empty() && token.len() <= MAX_TOKEN && token.bytes().all(|b| (0x21..=0x7e).contains(&b))
}

/// An account id such as gitlab:git.example.com or github:api.github.com:443, and the account it stands for.
pub fn account_from_id(id: &str) -> Option<Account> {
    let (kind, authority) = id.split_once(':')?;
    let account = validate(kind, &format!("https://{authority}")).ok()?;
    (account.id == id).then_some(account)
}

fn account_message(account: &Account, token: &str) -> String {
    json!({ "op": "account", "id": account.id, "kind": account.kind, "url": account.origin, "token": token }).to_string()
}

fn forget_message(id: &str) -> String {
    json!({ "op": "forget", "id": id }).to_string()
}

fn read_index(store: &dyn TokenStore) -> Vec<String> {
    store
        .get(INDEX_KEY)
        .ok()
        .flatten()
        .and_then(|text| serde_json::from_str::<Vec<String>>(&text).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|id| account_from_id(id).is_some())
        .collect()
}

fn write_index(store: &dyn TokenStore, ids: &[String]) -> Result<(), String> {
    store.set(INDEX_KEY, &serde_json::to_string(ids).map_err(|e| e.to_string())?)
}

/// Keeps the token in the keychain, lists the account in the index and hands it to the server.
/// If the server does not take it, nothing stays behind.
pub fn connect(store: &dyn TokenStore, sink: &dyn Sink, kind: &str, url: &str, token: &str) -> Result<String, String> {
    let account = validate(kind, url)?;
    if !valid_token(token) {
        return Err("Paste the access token without spaces (at most 512 characters)".to_owned());
    }
    let mut ids = read_index(store);
    store.set(&account.id, token)?;
    if !ids.contains(&account.id) {
        ids.push(account.id.clone());
    }
    let sent = write_index(store, &ids).and_then(|()| sink.send(&account_message(&account, token)));
    if let Err(error) = sent {
        let _ = store.delete(&account.id);
        let _ = write_index(store, &ids.into_iter().filter(|id| *id != account.id).collect::<Vec<_>>());
        return Err(error);
    }
    Ok(account.id)
}

pub fn disconnect(store: &dyn TokenStore, sink: &dyn Sink, id: &str) -> Result<(), String> {
    let account = account_from_id(id).ok_or_else(|| "That account is not valid".to_owned())?;
    store.delete(&account.id)?;
    write_index(store, &read_index(store).into_iter().filter(|known| *known != account.id).collect::<Vec<_>>())?;
    sink.send(&forget_message(&account.id))
}

/// At start: every account in the index goes to the server again. An account whose token is gone is dropped.
pub fn restore(store: &dyn TokenStore, sink: &dyn Sink) {
    let mut keep = Vec::new();
    for id in read_index(store) {
        let Some(account) = account_from_id(&id) else { continue };
        match store.get(&id) {
            Ok(Some(token)) if valid_token(&token) => {
                if sink.send(&account_message(&account, &token)).is_ok() {
                    keep.push(id);
                }
            }
            Ok(_) => {}
            Err(_) => keep.push(id),
        }
    }
    let _ = write_index(store, &keep);
}

#[tauri::command]
pub async fn hosted_connect(
    window: WebviewWindow,
    kind: String,
    url: String,
    token: String,
    port: State<'_, AppPort>,
    server: State<'_, Server>,
) -> Result<String, String> {
    crate::require_app_page(&window, port.0)?;
    let store = KeyringStore::new(&window.app_handle().config().identifier);
    connect(&store, &*server, &kind, &url, &token)
}

#[tauri::command]
pub async fn hosted_disconnect(
    window: WebviewWindow,
    id: String,
    port: State<'_, AppPort>,
    server: State<'_, Server>,
) -> Result<(), String> {
    crate::require_app_page(&window, port.0)?;
    let store = KeyringStore::new(&window.app_handle().config().identifier);
    disconnect(&store, &*server, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    #[derive(Default)]
    struct Memory(RefCell<HashMap<String, String>>);

    impl TokenStore for Memory {
        fn set(&self, key: &str, value: &str) -> Result<(), String> {
            self.0.borrow_mut().insert(key.to_owned(), value.to_owned());
            Ok(())
        }
        fn get(&self, key: &str) -> Result<Option<String>, String> {
            Ok(self.0.borrow().get(key).cloned())
        }
        fn delete(&self, key: &str) -> Result<(), String> {
            self.0.borrow_mut().remove(key);
            Ok(())
        }
    }

    #[derive(Default)]
    struct Lines {
        sent: RefCell<Vec<String>>,
        fail: bool,
    }

    impl Sink for Lines {
        fn send(&self, line: &str) -> Result<(), String> {
            if self.fail {
                return Err("The server is not running".to_owned());
            }
            self.sent.borrow_mut().push(line.to_owned());
            Ok(())
        }
    }

    const TOKEN: &str = "glpat-SECRET-1234567890";

    #[test]
    fn accounts_come_from_a_bare_https_address() {
        let gitlab = validate("gitlab", " https://Git.Example.com ").unwrap();
        assert_eq!((gitlab.id.as_str(), gitlab.origin.as_str()), ("gitlab:git.example.com", "https://git.example.com"));
        assert_eq!(validate("gitlab", "https://git.example.com:8443/").unwrap().id, "gitlab:git.example.com:8443");
        assert_eq!(validate("gitlab", "https://git.example.com:443").unwrap().id, "gitlab:git.example.com");
        let github = validate("github", "https://evil.example/anything").unwrap();
        assert_eq!((github.id.as_str(), github.origin.as_str()), ("github:api.github.com", "https://api.github.com"));
        for url in [
            "http://git.example.com",
            "https://user:pw@git.example.com",
            "https://git.example.com/sub",
            "https://git.example.com/?x=1",
            "https://git.example.com/#f",
            "git.example.com",
            "ftp://git.example.com",
            "https://",
            "",
            "https://git example.com",
            "https://git.example.com@evil.example",
        ] {
            assert!(validate("gitlab", url).is_err(), "{url}");
        }
        assert!(validate("bitbucket", "https://x.example").is_err());
    }

    #[test]
    fn tokens_are_plain_printable_text_of_bounded_length() {
        assert!(valid_token(TOKEN));
        for bad in ["", "has space", "tab\tin", "new\nline", "ünïcode", &"x".repeat(513)] {
            assert!(!valid_token(bad), "{bad:?}");
        }
        assert!(valid_token(&"x".repeat(512)));
    }

    #[test]
    fn ids_name_one_account_and_nothing_else() {
        assert_eq!(account_from_id("gitlab:git.example.com").unwrap().origin, "https://git.example.com");
        assert_eq!(account_from_id("github:api.github.com").unwrap().kind, "github");
        for bad in ["", "gitlab", "gitlab:", "gitlab:evil.com/x", "other:x.com", "gitlab:a b.com", "../x", "index"] {
            assert!(account_from_id(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn connecting_keeps_the_token_in_the_store_and_tells_the_server_once() {
        let (store, lines) = (Memory::default(), Lines::default());
        assert_eq!(connect(&store, &lines, "gitlab", "https://git.example.com", TOKEN).unwrap(), "gitlab:git.example.com");
        assert_eq!(store.get("gitlab:git.example.com").unwrap().as_deref(), Some(TOKEN));
        assert_eq!(store.get(INDEX_KEY).unwrap().as_deref(), Some(r#"["gitlab:git.example.com"]"#));
        assert!(!store.get(INDEX_KEY).unwrap().unwrap().contains("SECRET"));
        let sent = lines.sent.borrow();
        assert_eq!(sent.len(), 1);
        assert!(!sent[0].contains('\n'));
        let message: serde_json::Value = serde_json::from_str(&sent[0]).unwrap();
        assert_eq!(message["op"], "account");
        assert_eq!(message["url"], "https://git.example.com");
        assert_eq!(message["token"], TOKEN);
        drop(sent);

        connect(&store, &lines, "gitlab", "https://git.example.com", "glpat-NEW").unwrap();
        assert_eq!(store.get(INDEX_KEY).unwrap().as_deref(), Some(r#"["gitlab:git.example.com"]"#), "listed once");
    }

    #[test]
    fn nothing_is_stored_for_a_bad_request_or_a_server_that_does_not_answer() {
        let (store, lines) = (Memory::default(), Lines::default());
        assert!(connect(&store, &lines, "gitlab", "http://git.example.com", TOKEN).is_err());
        assert!(connect(&store, &lines, "gitlab", "https://git.example.com", "bad token").is_err());
        assert!(store.0.borrow().is_empty() && lines.sent.borrow().is_empty());

        let down = Lines { fail: true, ..Lines::default() };
        assert_eq!(connect(&store, &down, "gitlab", "https://git.example.com", TOKEN).unwrap_err(), "The server is not running");
        assert!(store.get("gitlab:git.example.com").unwrap().is_none());
        assert_eq!(store.get(INDEX_KEY).unwrap().as_deref(), Some("[]"));
    }

    #[test]
    fn disconnecting_removes_the_token_and_tells_the_server() {
        let (store, lines) = (Memory::default(), Lines::default());
        connect(&store, &lines, "gitlab", "https://git.example.com", TOKEN).unwrap();
        connect(&store, &lines, "github", "", "ghp_SECRET2").unwrap();
        disconnect(&store, &lines, "gitlab:git.example.com").unwrap();
        assert!(store.get("gitlab:git.example.com").unwrap().is_none());
        assert_eq!(store.get(INDEX_KEY).unwrap().as_deref(), Some(r#"["github:api.github.com"]"#));
        assert_eq!(lines.sent.borrow().last().unwrap(), r#"{"id":"gitlab:git.example.com","op":"forget"}"#);
        assert!(disconnect(&store, &lines, "index").is_err());
        assert!(disconnect(&store, &lines, "../../x").is_err());
    }

    #[test]
    fn restoring_hands_every_account_to_the_server_and_drops_those_without_a_token() {
        let (store, lines) = (Memory::default(), Lines::default());
        connect(&store, &lines, "gitlab", "https://git.example.com", TOKEN).unwrap();
        connect(&store, &lines, "github", "", "ghp_SECRET2").unwrap();
        store.delete("github:api.github.com").unwrap();
        let fresh = Lines::default();
        restore(&store, &fresh);
        assert_eq!(fresh.sent.borrow().len(), 1);
        assert!(fresh.sent.borrow()[0].contains("git.example.com"));
        assert_eq!(store.get(INDEX_KEY).unwrap().as_deref(), Some(r#"["gitlab:git.example.com"]"#));
    }

    #[test]
    fn a_damaged_index_gives_no_accounts() {
        let store = Memory::default();
        store.set(INDEX_KEY, "not json").unwrap();
        assert!(read_index(&store).is_empty());
        store.set(INDEX_KEY, r#"["gitlab:ok.example.com","../etc","index"]"#).unwrap();
        assert_eq!(read_index(&store), vec!["gitlab:ok.example.com".to_owned()]);
    }
}
