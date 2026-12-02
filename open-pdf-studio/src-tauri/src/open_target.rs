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

/// The address to open, or why it is refused.
pub(crate) fn openable_url(raw: &str) -> Result<Url, String> {
    const REFUSED: &str = "This address cannot be opened from Oculith Draw.";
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
}
