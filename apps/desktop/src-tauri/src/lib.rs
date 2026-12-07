// The desktop app is a window around the Next.js UI. All school data lives on
// the online API; the only thing kept on this PC (besides the window) is the
// sign-in refresh token, stored in the operating system's credential store
// (Windows Credential Manager), never in a plain file.
//
// The old local database (school.db in the app-data folder) is no longer
// opened, but it is left on disk so it can be imported into the platform.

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

/// Opens a Paystack checkout page in the computer's web browser, where the
/// school pays for its plan. Only Paystack checkout addresses with a plain
/// access code are accepted, so the UI cannot open other sites or programs.
#[tauri::command]
fn open_payment_page(url: String) -> Result<(), String> {
    const CHECKOUT: &str = "https://checkout.paystack.com/";
    let code = url
        .strip_prefix(CHECKOUT)
        .ok_or("only Paystack checkout pages can be opened")?;
    if code.is_empty() || code.len() > 100 || !code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("unexpected Paystack checkout address".into());
    }
    #[cfg(target_os = "windows")]
    let opened = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &url])
        .spawn();
    #[cfg(target_os = "macos")]
    let opened = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let opened = std::process::Command::new("xdg-open").arg(&url).spawn();
    opened.map(|_| ()).map_err(|e| e.to_string())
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
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![secure_get, secure_set, secure_delete, open_payment_page])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
