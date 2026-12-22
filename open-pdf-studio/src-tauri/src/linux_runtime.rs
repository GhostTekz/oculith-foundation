#[cfg(any(target_os = "linux", test))]
use std::env;
#[cfg(any(target_os = "linux", test))]
use std::ffi::OsStr;
#[cfg(any(target_os = "linux", test))]
use std::path::{Path, PathBuf};

#[cfg(any(target_os = "linux", test))]
fn packaged_gio_module_dir(
    appimage: Option<&OsStr>,
    app_dir: Option<&OsStr>,
    configured_module_dir: Option<&OsStr>,
    extra_module_dirs: Option<&OsStr>,
) -> Option<PathBuf> {
    appimage?;
    if configured_module_dir.is_some() {
        return None;
    }

    let app_dir = Path::new(app_dir?);
    env::split_paths(extra_module_dirs?).find(|candidate| candidate.starts_with(app_dir))
}

pub fn configure_appimage_gio_modules() {
    #[cfg(target_os = "linux")]
    if let Some(module_dir) = packaged_gio_module_dir(
        env::var_os("APPIMAGE").as_deref(),
        env::var_os("APPDIR").as_deref(),
        env::var_os("GIO_MODULE_DIR").as_deref(),
        env::var_os("GIO_EXTRA_MODULES").as_deref(),
    ) {
        // The AppImage bundles GIO from the build host. Point its default module
        // lookup at the matching packaged directory so it cannot load a newer
        // host GVFS module against that older library.
        env::set_var("GIO_MODULE_DIR", module_dir);
    }
}

// Recent JavaScriptCore versions use a faster-growing heap based on
// machine RAM. A large drawing can exhaust the session's memory while
// temporary page buffers are waiting to be collected. Keep ordinary
// collection on desktop-size machines. This is the threshold for
// aggressive growth, not a heap size, reservation or process limit.
#[cfg(any(all(target_os = "linux", target_pointer_width = "64"), test))]
fn ordinary_heap_threshold(
    major: u32,
    minor: u32,
    configured: Option<&OsStr>,
) -> Option<&'static str> {
    if configured.is_none() && major == 2 && minor >= 50 {
        Some("1048576")
    } else {
        None
    }
}

// The 2.54.3 runtime can abort during long drawing reads when an
// optimizing compilation completes without its baseline code. Keep
// baseline compilation and skip the higher tier on that version only.
// Do not change the system web view or an operator's explicit setting.
#[cfg(any(all(target_os = "linux", target_pointer_width = "64"), test))]
fn dfg_jit_setting(version: (u32, u32, u32), configured: Option<&OsStr>) -> Option<&'static str> {
    (version == (2, 54, 3) && configured.is_none()).then_some("false")
}

/// Called on the startup thread before the web view or any workers start.
#[cfg(all(target_os = "linux", target_pointer_width = "64"))]
pub fn configure_webkit_heap() {
    const KEY: &str = "JSC_aggressiveHeapThresholdInMB";
    const OPTIMIZING: &str = "JSC_useDFGJIT";
    // SAFETY: the version queries take no arguments, return build
    // constants, and do not need a running GTK event loop.
    let version = unsafe {
        (
            webkit2gtk::ffi::webkit_get_major_version(),
            webkit2gtk::ffi::webkit_get_minor_version(),
            webkit2gtk::ffi::webkit_get_micro_version(),
        )
    };
    if let Some(value) = ordinary_heap_threshold(version.0, version.1, env::var_os(KEY).as_deref())
    {
        env::set_var(KEY, value);
    }
    if let Some(value) = dfg_jit_setting(version, env::var_os(OPTIMIZING).as_deref()) {
        env::set_var(OPTIMIZING, value);
    }
}

#[cfg(test)]
mod tests {
    use super::packaged_gio_module_dir;
    use std::env;
    use std::ffi::OsStr;
    use std::path::PathBuf;

    #[test]
    fn optimizer_workaround_is_scoped_to_the_affected_runtime_and_respects_overrides() {
        use super::dfg_jit_setting;
        assert_eq!(dfg_jit_setting((2, 54, 3), None), Some("false"));
        for version in [(2, 48, 3), (2, 54, 2), (2, 54, 4), (2, 56, 3), (3, 0, 0)] {
            assert_eq!(dfg_jit_setting(version, None), None);
        }
        for value in ["", "false", "true"] {
            assert_eq!(dfg_jit_setting((2, 54, 3), Some(OsStr::new(value))), None);
        }
    }

    #[test]
    fn ordinary_collection_only_on_supported_engines_without_an_override() {
        use super::ordinary_heap_threshold;
        assert_eq!(ordinary_heap_threshold(2, 48, None), None);
        assert_eq!(ordinary_heap_threshold(2, 50, None), Some("1048576"));
        assert_eq!(ordinary_heap_threshold(2, 54, None), Some("1048576"));
        assert_eq!(ordinary_heap_threshold(3, 0, None), None);
        for value in ["", "16384", "0"] {
            assert_eq!(
                ordinary_heap_threshold(2, 54, Some(OsStr::new(value))),
                None
            );
        }
    }

    #[test]
    fn selects_a_packaged_gio_module_directory() {
        let app_dir = PathBuf::from("app-image-root");
        let host_modules = PathBuf::from("host-gio-modules");
        let packaged_modules = app_dir.join("usr/lib/gio/modules");
        let extra_modules = env::join_paths([&host_modules, &packaged_modules]).unwrap();

        assert_eq!(
            packaged_gio_module_dir(
                Some(OsStr::new("Open.PDF.Studio.AppImage")),
                Some(app_dir.as_os_str()),
                None,
                Some(extra_modules.as_os_str()),
            ),
            Some(packaged_modules),
        );
    }

    #[test]
    fn respects_an_explicit_gio_module_directory() {
        let app_dir = PathBuf::from("app-image-root");
        let packaged_modules = app_dir.join("usr/lib/gio/modules");

        assert_eq!(
            packaged_gio_module_dir(
                Some(OsStr::new("Open.PDF.Studio.AppImage")),
                Some(app_dir.as_os_str()),
                Some(OsStr::new("custom-gio-modules")),
                Some(packaged_modules.as_os_str()),
            ),
            None,
        );
    }

    #[test]
    fn ignores_non_appimage_processes_and_host_module_directories() {
        assert_eq!(
            packaged_gio_module_dir(
                None,
                Some(OsStr::new("app-image-root")),
                None,
                Some(OsStr::new("host-gio-modules")),
            ),
            None,
        );
        assert_eq!(
            packaged_gio_module_dir(
                Some(OsStr::new("Open.PDF.Studio.AppImage")),
                Some(OsStr::new("app-image-root")),
                None,
                Some(OsStr::new("host-gio-modules")),
            ),
            None,
        );
    }
}
