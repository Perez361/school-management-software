// The desktop app is a window around the Next.js UI. All school data lives on
// the online API; the only thing kept on this PC (besides the window) is the
// sign-in refresh token, stored in the operating system's credential store
// (Windows Credential Manager), never in a plain file.
//
// The old local database (school.db in the app-data folder) is no longer
// opened or imported; schools start fresh on the platform.

const SERVICE: &str = "sms-platform";

/// Only these keys can be read or written from the UI.
const ALLOWED_KEYS: &[&str] = &["refresh_token", "device_id"];

fn entry(key: &str) -> Result<keyring::Entry, String> {
    if !ALLOWED_KEYS.contains(&key) {
        return Err(format!("unknown secure storage key: {key}"));
    }
    keyring::Entry::new(SERVICE, key).map_err(|e| e.to_string())
}

#[tauri::command]
fn secure_get(key: String) -> Result<Option<String>, String> {
    match entry(&key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn secure_set(key: String, value: String) -> Result<(), String> {
    entry(&key)?.set_password(&value).map_err(|e| e.to_string())
}

#[tauri::command]
fn secure_delete(key: String) -> Result<(), String> {
    match entry(&key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

const PAYMENT_WINDOW: &str = "paystack";
/// Where the API sends the payer back once Paystack is done (subscriptions, school fees).
const RETURN_PATHS: &[&str] = &["/v1/billing/return", "/v1/fees/return"];

/// Opens a Paystack checkout page in a window of the app, where a school pays
/// for its plan or a parent pays fees. Only Paystack checkout addresses with a
/// plain access code are accepted, so the UI cannot open other sites.
///
/// The window shows Paystack's page and nothing of the app: no capability is
/// granted to it, so the page cannot call any app command. When Paystack sends
/// the payer back to the API's return page, the main window is told (it then
/// confirms the payment at once) and this window closes a moment later. When
/// the window closes, for whatever reason, the main window is told which
/// checkout it showed: a payer who closed it without paying is told so.
///
/// async: creating a window from a synchronous command can deadlock on Windows.
#[tauri::command]
async fn open_payment_page(app: tauri::AppHandle, url: String) -> Result<(), String> {
    use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

    const CHECKOUT: &str = "https://checkout.paystack.com/";
    let code = url
        .strip_prefix(CHECKOUT)
        .ok_or("only Paystack checkout pages can be opened")?;
    if code.is_empty() || code.len() > 100 || !code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("unexpected Paystack checkout address".into());
    }
    let parsed = url.parse::<tauri::Url>().map_err(|e| e.to_string())?;

    // One payment at a time: a window left open from an earlier attempt goes.
    if let Some(old) = app.get_webview_window(PAYMENT_WINDOW) {
        let _ = old.close();
    }

    let handle = app.clone();
    let window = WebviewWindowBuilder::new(&app, PAYMENT_WINDOW, WebviewUrl::External(parsed))
        .title("Secure payment — Paystack")
        .inner_size(480.0, 760.0)
        .min_inner_size(380.0, 560.0)
        .center()
        .focused(true)
        .on_navigation(move |next| {
            // Card payments may pass through the bank's own pages (3-D Secure),
            // so any https page is allowed; plain http only for a local API.
            let local = matches!(next.host_str(), Some("localhost") | Some("127.0.0.1"));
            let allowed = next.scheme() == "https" || (next.scheme() == "http" && local);
            if allowed && RETURN_PATHS.iter().any(|p| next.path().ends_with(p)) {
                let _ = handle.emit_to("main", "payment-window-finished", ());
                let closer = handle.clone();
                std::thread::spawn(move || {
                    // Leave the "Payment received" page up long enough to read.
                    std::thread::sleep(std::time::Duration::from_millis(2500));
                    if let Some(w) = closer.get_webview_window(PAYMENT_WINDOW) {
                        let _ = w.close();
                    }
                });
            }
            allowed
        })
        .build()
        .map_err(|e| e.to_string())?;

    // Says which checkout closed, so a window closed to make way for a new
    // payment is not mistaken for the payer leaving the new one.
    let closed = app.clone();
    let checkout = code.to_string();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Destroyed = event {
            let _ = closed.emit_to("main", "payment-window-closed", checkout.clone());
        }
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            #[cfg(desktop)]
            {
                // Restarting after an update is installed.
                app.handle().plugin(tauri_plugin_process::init())?;
                // Updates are only checked in builds signed for updating: the
                // release workflow sets SMS_UPDATER_PUBKEY (the updater's public
                // key) at build time. Other builds have no updater at all.
                if let Some(pubkey) = option_env!("SMS_UPDATER_PUBKEY").filter(|k| !k.trim().is_empty()) {
                    app.handle().plugin(tauri_plugin_updater::Builder::new().pubkey(pubkey).build())?;
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![secure_get, secure_set, secure_delete, open_payment_page])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
