//! Runs one of the printer scripts with administrator rights (Windows only).

/// The Windows folder with its own PowerShell, asked from Windows itself: a
/// program of the same name elsewhere is never the one that gets elevated.
fn system_powershell() -> Result<std::path::PathBuf, String> {
    use std::os::windows::ffi::OsStringExt;
    let mut buffer = [0u16; 1024];
    let length = unsafe {
        windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32)
    } as usize;
    if length == 0 || length >= buffer.len() {
        return Err("The Windows system folder is unknown".into());
    }
    let folder = std::path::PathBuf::from(std::ffi::OsString::from_wide(&buffer[..length]));
    Ok(folder.join("WindowsPowerShell").join("v1.0").join("powershell.exe"))
}

/// Run a PowerShell script with UAC elevation. The script goes through a
/// temporary file (it is too long for a command line), which other programs of
/// the user can change; the elevated command therefore runs only the exact
/// text made here (see `print_formulieren::opdracht_met_controle`).
pub fn run(script: &str) -> Result<(), String> {
    use std::io::Write;
    let powershell = system_powershell()?.to_string_lossy().into_owned();
    let script_path = std::env::temp_dir().join(format!("ops_printer_{:032x}.ps1", rand::random::<u128>()));
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&script_path)
        .and_then(|mut file| file.write_all(script.as_bytes()))
        .map_err(|e| format!("Failed to write temp script: {e}"))?;

    let elevated = crate::print_formulieren::opdracht_met_controle(&script_path.to_string_lossy(), script);
    let status = crate::no_window_command(&powershell)
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg(crate::print_formulieren::opdracht_als_beheerder(&powershell, &elevated))
        .status();
    let _ = std::fs::remove_file(&script_path);

    match status.map_err(|e| format!("Failed to launch elevated process: {e}"))?.code() {
        Some(0) => Ok(()),
        Some(crate::print_formulieren::NIET_GESTART) => {
            Err("Windows did not give administrator rights; nothing was changed".into())
        }
        Some(crate::print_formulieren::SCRIPT_GEWIJZIGD) => {
            Err("The printer script was changed by another program and was not run".into())
        }
        code => Err(format!("Elevated script error 0x{:08X}", code.unwrap_or(1))),
    }
}
