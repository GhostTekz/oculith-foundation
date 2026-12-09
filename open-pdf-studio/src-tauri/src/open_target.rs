//! What the window may ask the operating system to open.
//!
//! `open_url` hands its argument to the system's opener, which starts
//! whatever is registered for it: a browser for a web address, but also a
//! program for a file path, a `file:` address or an application scheme. The
//! window only ever needs web, mail and phone addresses (and, on Windows,
//! the system settings page for default apps), so everything else is refused
//! here, on the native side, where a script in the window cannot skip it.

use url::Url;

/// Schemes that need a host (`scheme://host/...`).
const NETWORK_SCHEMES: &[&str] = &["http", "https", "ftp", "ftps"];
/// Schemes that address a person, not a host.
const CONTACT_SCHEMES: &[&str] = &["mailto", "tel"];

/// Why an address is refused (the page recognises "cannot be opened from").
const REFUSED: &str = "This address cannot be opened from Oculith Draw.";

/// Schemes Android hands to another app (DocumentPlugin.openLink): a web
/// address to the browser, mail to the mail app, a number to the dialer.
/// The page holds the same list (link-destination.js TABLET_LINK_SCHEMES).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
const ANDROID_SCHEMES: &[&str] = &["http", "https", "mailto", "tel"];

/// The answer when no app on the device takes the address. The page reads
/// the "no-app" at its start (link-destination.js linkFailureKind).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) const NO_APP_FOR_LINK: &str = "no-app: no app on this device opens this address";

/// An address `openable_url` let through, narrowed to what Android hands on.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn openable_on_android(url: Url) -> Result<Url, String> {
    if ANDROID_SCHEMES.contains(&url.scheme()) { Ok(url) } else { Err(REFUSED.into()) }
}

/// The address to open, or why it is refused.
pub(crate) fn openable_url(raw: &str) -> Result<Url, String> {
    let text = raw.trim();
    if text.is_empty() || text.len() > 8192 || text.chars().any(char::is_control) {
        return Err(REFUSED.into());
    }
    let url = Url::parse(text).map_err(|_| REFUSED.to_string())?;
    let scheme = url.scheme();
    let allowed = if NETWORK_SCHEMES.contains(&scheme) {
        url.host_str().is_some_and(|host| !host.is_empty())
    } else {
        CONTACT_SCHEMES.contains(&scheme) || (cfg!(windows) && scheme == "ms-settings")
    };
    if allowed { Ok(url) } else { Err(REFUSED.into()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_mail_and_phone_addresses_open() {
        for ok in [
            "https://example.com/a?b=c#d",
            "http://127.0.0.1:8080/",
            "  https://example.com/with-space-around  ",
            "HTTPS://EXAMPLE.COM/",
            "ftp://files.example.com/sheet.pdf",
            "mailto:estimator@example.com?subject=Bid%20set&body=See%20attached",
            "tel:+15551234567",
        ] {
            assert!(openable_url(ok).is_ok(), "{ok}");
        }
    }

    #[test]
    fn files_programs_and_application_schemes_are_refused() {
        for bad in [
            "",
            "   ",
            "/usr/bin/gnome-calculator",
            "C:\\Windows\\System32\\calc.exe",
            "\\\\server\\share\\run.bat",
            "calc.exe",
            "file:///etc/passwd",
            "file://server/share/run.bat",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "smb://server/share",
            "ssh://host",
            "search-ms:query=x",
            "ms-msdt:/id PCWDiagnostic",
            "oculithdraw://open?job=1",
            "http://",
            "https://example.com/\nsecond-line",
            "https://example.com/\u{0}",
        ] {
            assert!(openable_url(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_default_apps_settings_page_opens_on_windows_only() {
        assert_eq!(openable_url("ms-settings:defaultapps").is_ok(), cfg!(windows));
    }

    // Named mobile_ so the Android gate's `cargo test --lib mobile_` runs them.
    #[test]
    fn mobile_links_hand_on_web_mail_and_phone_only() {
        let on_android = |raw: &str| openable_url(raw).and_then(openable_on_android);
        for ok in [
            "https://example.com/a?b=c#d",
            "http://127.0.0.1:8080/",
            "HTTPS://EXAMPLE.COM/",
            "mailto:estimator@example.com?subject=Bid%20set",
            "tel:+15551234567",
        ] {
            assert!(on_android(ok).is_ok(), "{ok}");
        }
        assert_eq!(on_android("HTTPS://EXAMPLE.COM/").unwrap().as_str(), "https://example.com/", "the scheme in lower case");
        for bad in [
            "ftp://files.example.com/sheet.pdf",
            "ftps://files.example.com/sheet.pdf",
            "file:///sdcard/Download/a.pdf",
            "content://com.android.providers.downloads.documents/document/1",
            "intent://scan/#Intent;scheme=zxing;package=com.example;end",
            "javascript:alert(1)",
            "market://details?id=com.example",
            "sms:+15551234567",
            "",
        ] {
            assert!(on_android(bad).is_err(), "{bad:?}");
        }
        assert_eq!(on_android("ftp://files.example.com/").unwrap_err(), REFUSED);
    }

    #[test]
    fn mobile_no_app_answer_starts_with_no_app() {
        assert!(NO_APP_FOR_LINK.starts_with("no-app"));
        assert!(REFUSED.contains("cannot be opened from"));
    }
}
