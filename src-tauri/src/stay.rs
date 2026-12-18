//! The window never leaves Sheepy. A link the window's own code doesn't
//! handle (one dragged and dropped on the page, a click with a modifier,
//! a relative link's default) would otherwise load in place of the app:
//! "http://localhost:1420/src/x.java", a blank page with no way back. Every
//! navigation is checked here instead: the app's own page loads, a web
//! address opens in the browser, and anything else stays where it is.

use tauri::{Runtime, Url, plugin::TauriPlugin};

/// What becomes of a navigation.
#[derive(Debug, PartialEq, Eq)]
pub enum Go {
    /// The app's own page (its first load, a reload).
    Load,
    /// A web or mail address: opened in the browser, the window stays.
    Browser,
    /// Anything else (a path in the app's own origin, a file): nothing.
    Stay,
}

/// The app's own page: its origin (the bundled one; the dev server's in a
/// development build) at its root.
fn own_page(url: &Url, dev: bool) -> bool {
    let origin = match (url.scheme(), url.host_str(), url.port()) {
        ("tauri", Some("localhost"), None) => true,
        ("http" | "https", Some("tauri.localhost"), None) => true,
        ("http", Some("localhost"), Some(1420)) => dev,
        _ => false,
    };
    origin && matches!(url.path(), "" | "/" | "/index.html")
}

/// Where a navigation to `url` goes.
pub fn decide(url: &Url, dev: bool) -> Go {
    if own_page(url, dev) || url.scheme() == "about" {
        return Go::Load;
    }
    let local = matches!(
        url.host_str(),
        Some("localhost" | "tauri.localhost" | "127.0.0.1")
    );
    match url.scheme() {
        "http" | "https" if !local || url.port().is_some_and(|p| !(dev && p == 1420)) => {
            Go::Browser
        }
        "mailto" => Go::Browser,
        _ => Go::Stay,
    }
}

/// Opens `url` in the person's browser. Reached only from a running app's
/// window (tests can't make one), so the opener's environment is the app's.
#[allow(clippy::disallowed_methods)]
fn open_in_browser(url: &Url) {
    if let Err(e) = tauri_plugin_opener::open_url(url.as_str(), None::<&str>) {
        log::warn!("couldn't open {url} in the browser: {e}");
    }
}

/// The plugin that checks every navigation of every window.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("stay")
        .on_navigation(|_, url| match decide(url, cfg!(debug_assertions)) {
            Go::Load => true,
            Go::Browser => {
                open_in_browser(url);
                false
            }
            Go::Stay => {
                log::warn!("the window stayed: a navigation to {url} isn't Sheepy's page");
                false
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn go(url: &str, dev: bool) -> Go {
        decide(&Url::parse(url).unwrap(), dev)
    }

    #[test]
    fn the_apps_own_page_loads() {
        assert_eq!(go("tauri://localhost", false), Go::Load);
        assert_eq!(go("tauri://localhost/", false), Go::Load);
        assert_eq!(go("tauri://localhost/index.html", false), Go::Load);
        assert_eq!(go("http://tauri.localhost/", false), Go::Load);
        assert_eq!(go("http://localhost:1420/", true), Go::Load);
        assert_eq!(go("http://localhost:1420/?x=1#top", true), Go::Load);
        assert_eq!(go("about:blank", false), Go::Load);
    }

    #[test]
    fn a_path_in_the_apps_origin_never_replaces_it() {
        // The link that took the window away: a relative path an agent wrote.
        assert_eq!(
            go(
                "http://localhost:1420/Shop/src/com/example/cart/CartOperations.java",
                true
            ),
            Go::Stay
        );
        assert_eq!(go("tauri://localhost/src/cart.py", false), Go::Stay);
        assert_eq!(go("http://tauri.localhost/docs/PLAN.md", false), Go::Stay);
        assert_eq!(go("file:///srv/shop/PLAN.md", false), Go::Stay);
        assert_eq!(go("javascript:alert(1)", false), Go::Stay);
        assert_eq!(go("data:text/html,hi", false), Go::Stay);
        // Outside a development build the dev server's address isn't the app's.
        assert_eq!(go("http://localhost:1420/", false), Go::Browser);
    }

    #[test]
    fn web_and_mail_addresses_open_in_the_browser() {
        assert_eq!(go("https://example.com/docs", false), Go::Browser);
        assert_eq!(go("http://example.com", true), Go::Browser);
        assert_eq!(
            go("https://code.example.com/packages/Shop/src/cart.py", true),
            Go::Browser
        );
        assert_eq!(go("mailto:ana@example.com", false), Go::Browser);
        // Something else served on this computer (a dev server of the agent's).
        assert_eq!(go("http://localhost:3000/", true), Go::Browser);
        assert_eq!(go("http://127.0.0.1:8080/status", false), Go::Browser);
    }
}
