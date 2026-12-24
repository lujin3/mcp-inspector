//! Window residency changes visibility only; the original webview and AppState stay alive.
use tauri::{
    AppHandle, Manager,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

pub(super) const ID: &str = "inspector-resident";
const MAIN: &str = "main";
const OPEN: &str = "inspector-open-main";

const QUIT: &str = "inspector-quit";

fn handle_menu(id: &str, show: impl FnOnce(), quit: impl FnOnce()) {
    match id {
        OPEN => show(),
        QUIT => quit(),
        _ => {}
    }
}

// Startup always continues; only a successfully registered tray can hide a window.
pub(super) fn install_optional<E>(install: impl FnOnce() -> Result<(), E>) -> bool {
    if install().is_ok() {
        true
    } else {
        tracing::warn!("System tray unavailable; retaining normal window close behavior");
        false
    }
}

pub(super) fn hide_on_close(label: &str, has_tray: bool, hide: impl FnOnce() -> bool) -> bool {
    label == MAIN && has_tray && hide()
}

fn show_and_focus<E>(
    show: impl FnOnce() -> Result<(), E>,
    unminimize: impl FnOnce() -> Result<(), E>,
    focus: impl FnOnce() -> Result<(), E>,
) -> Result<(), E> {
    show()?;
    unminimize()?;
    focus()
}

fn restore(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        if show_and_focus(
            || window.show(),
            || window.unminimize(),
            || window.set_focus(),
        )
        .is_err()
        {
            tracing::warn!("Could not restore Inspector window");
        }
    }
}

pub(super) fn install(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // The Linux backend panics instead of returning an error if neither indicator
    // library is installed. Probe the same system libraries before entering it.
    #[cfg(target_os = "linux")]
    let _indicator = ["libayatana-appindicator3.so.1", "libappindicator3.so.1"]
        .into_iter()
        // SAFETY: fixed system ABI names used by the linked tray backend, not user input.
        .find_map(|name| unsafe { libloading::Library::new(name) }.ok())
        .ok_or("Indicator library unavailable")?;

    let open = MenuItem::with_id(app, OPEN, "打开 Inspector", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, QUIT, "退出应用", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let icon = app
        .default_window_icon()
        .ok_or("Missing application icon")?;
    TrayIconBuilder::with_id(ID)
        .icon(icon.clone())
        .tooltip("MCP Inspector")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            handle_menu(event.id().as_ref(), || restore(app), || app.exit(0));
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                restore(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quit_is_not_a_window_close_or_open_action() {
        for (id, expected) in [(OPEN, "show"), ("inspector-quit", "quit"), ("unknown", "")] {
            let action = std::cell::Cell::new("");
            handle_menu(id, || action.set("show"), || action.set("quit"));
            assert_eq!(action.get(), expected);
        }
    }
    #[test]
    fn failed_install_keeps_normal_window_close() {
        let installed = install_optional(|| Err::<(), _>("private diagnostic"));
        assert!(!hide_on_close(MAIN, installed, || panic!(
            "hid an unrecoverable window"
        )));
    }
    #[test]
    fn restoration_shows_and_unminimizes_before_focusing() {
        let calls = std::cell::RefCell::new(Vec::new());
        let action = |name| {
            calls.borrow_mut().push(name);
            Ok::<(), ()>(())
        };
        show_and_focus(
            || action("show"),
            || action("unminimize"),
            || action("focus"),
        )
        .unwrap();
        assert_eq!(calls.into_inner(), ["show", "unminimize", "focus"]);
    }
    #[test]
    fn only_intercept_after_hiding_main_with_a_tray() {
        assert!(!hide_on_close("other", true, || panic!()));
        assert!(!hide_on_close(MAIN, false, || panic!()));
        assert!(!hide_on_close(MAIN, true, || false));
        assert!(hide_on_close(MAIN, true, || true));
    }
}
