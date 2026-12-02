//! Native message and file boxes that open over the window that asked.
//!
//! On Linux the dialog plugin shows its boxes through a GTK backend that
//! creates them without a parent window (it drops the parent it is given, and
//! its file picker is not given one), so a Wayland compositor does not know
//! which window they belong to and may place them anywhere on the desktop,
//! off the screen the app is on. These commands show the same boxes as GTK
//! dialogs made transient for the calling window, on the main thread, so the
//! compositor opens them over that window. They take the plugin's own
//! arguments and give its answers; the page sends the plugin's `message`,
//! `open` and `save` calls here on Linux (js/core/native-dialog-parent.js).
//! Elsewhere the plugin already gives its boxes their parent, and these
//! commands are not used.

use serde::Deserialize;
use std::path::PathBuf;
use tauri_plugin_dialog::{MessageDialogButtons, MessageDialogKind, MessageDialogResult};

/// A button of a message box: its label (None: the toolkit's own word) and
/// the answer it gives.
#[derive(Clone, Debug, PartialEq)]
pub struct BoxButton {
    pub label: Option<String>,
    pub response: Response,
}

/// The responses a message box can end with.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Response {
    Ok,
    Cancel,
    Yes,
    No,
    /// Closed without a button (Escape, the window's close button).
    Closed,
}

fn standard(response: Response) -> BoxButton {
    BoxButton { label: None, response }
}

fn labelled(label: &str, response: Response) -> BoxButton {
    BoxButton { label: Some(label.to_string()), response }
}

/// The buttons the plugin shows for `buttons`, in the same order.
pub fn box_buttons(buttons: &MessageDialogButtons) -> Vec<BoxButton> {
    match buttons {
        MessageDialogButtons::OkCancel => vec![standard(Response::Cancel), standard(Response::Ok)],
        MessageDialogButtons::YesNo => vec![standard(Response::No), standard(Response::Yes)],
        MessageDialogButtons::YesNoCancel => vec![
            labelled("Yes", Response::Yes),
            labelled("No", Response::No),
            labelled("Cancel", Response::Cancel),
        ],
        MessageDialogButtons::OkCustom(ok) => vec![labelled(ok, Response::Ok)],
        MessageDialogButtons::OkCancelCustom(ok, cancel) => {
            vec![labelled(ok, Response::Ok), labelled(cancel, Response::Cancel)]
        }
        MessageDialogButtons::YesNoCancelCustom(yes, no, cancel) => vec![
            labelled(yes, Response::Yes),
            labelled(no, Response::No),
            labelled(cancel, Response::Cancel),
        ],
        _ => vec![standard(Response::Ok)],
    }
}

/// The plugin's answer for `response` to a box with `buttons`: a custom
/// button answers with its label, a closed box with Cancel.
pub fn box_result(buttons: &MessageDialogButtons, response: Response) -> MessageDialogResult {
    use MessageDialogButtons as B;
    match (buttons, response) {
        (B::OkCustom(ok), Response::Ok) | (B::OkCancelCustom(ok, _), Response::Ok) => {
            MessageDialogResult::Custom(ok.clone())
        }
        (B::OkCancelCustom(_, cancel), Response::Cancel) => MessageDialogResult::Custom(cancel.clone()),
        (B::YesNoCancelCustom(yes, _, _), Response::Yes) => MessageDialogResult::Custom(yes.clone()),
        (B::YesNoCancelCustom(_, no, _), Response::No) => MessageDialogResult::Custom(no.clone()),
        (B::YesNoCancelCustom(_, _, cancel), Response::Cancel) => {
            MessageDialogResult::Custom(cancel.clone())
        }
        (_, Response::Ok) => MessageDialogResult::Ok,
        (_, Response::Yes) => MessageDialogResult::Yes,
        (_, Response::No) => MessageDialogResult::No,
        (_, Response::Cancel) | (_, Response::Closed) => MessageDialogResult::Cancel,
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct FileFilter {
    pub name: String,
    pub extensions: Vec<String>,
}

/// The plugin's options for `open` and `save` (the ones a desktop uses).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBoxOptions {
    pub title: Option<String>,
    #[serde(default)]
    pub filters: Vec<FileFilter>,
    #[serde(default)]
    pub multiple: bool,
    #[serde(default)]
    pub directory: bool,
    pub default_path: Option<PathBuf>,
    #[serde(default)]
    pub recursive: bool,
}

/// Where a file box starts, as the plugin reads `defaultPath`: an existing
/// folder is the folder to show; anything else is a file name in its folder.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct StartAt {
    pub folder: Option<PathBuf>,
    pub file_name: Option<String>,
}

pub fn start_at(default_path: Option<&std::path::Path>) -> StartAt {
    let Some(path) = default_path else { return StartAt::default() };
    if path.is_dir() {
        return StartAt { folder: Some(path.to_path_buf()), file_name: None };
    }
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => StartAt {
            folder: (parent.components().count() > 0).then(|| parent.to_path_buf()),
            file_name: Some(name.to_string_lossy().into_owned()),
        },
        _ => StartAt { folder: Some(path.to_path_buf()), file_name: None },
    }
}

/// The plugin's answer for the picked paths (None: cancelled).
pub fn file_result(save: bool, options: &FileBoxOptions, picked: Option<Vec<PathBuf>>) -> serde_json::Value {
    let Some(paths) = picked.filter(|p| !p.is_empty()) else { return serde_json::Value::Null };
    if !save && options.multiple {
        serde_json::json!(paths)
    } else {
        serde_json::json!(paths[0])
    }
}

#[cfg(target_os = "linux")]
mod gtk_boxes {
    use super::*;
    use gtk::prelude::*;
    use tauri::Manager;
    use tauri_plugin_fs::FsExt;

    fn on_main_thread<T: Send + 'static>(
        window: &tauri::Window,
        show: impl FnOnce(gtk::ApplicationWindow, tokio::sync::oneshot::Sender<T>) + Send + 'static,
    ) -> Result<tokio::sync::oneshot::Receiver<T>, String> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let target = window.clone();
        window
            .run_on_main_thread(move || match target.gtk_window() {
                Ok(parent) => show(parent, tx),
                Err(e) => log::warn!("[dialog] no window to open the box over: {e}"),
            })
            .map_err(|e| e.to_string())?;
        Ok(rx)
    }

    pub async fn message(
        window: tauri::Window,
        message: String,
        title: Option<String>,
        kind: Option<MessageDialogKind>,
        buttons: MessageDialogButtons,
    ) -> Result<MessageDialogResult, String> {
        let shown = buttons.clone();
        let rx = on_main_thread(&window, move |parent, tx| {
            let level = match kind {
                Some(MessageDialogKind::Warning) => gtk::MessageType::Warning,
                Some(MessageDialogKind::Error) => gtk::MessageType::Error,
                _ => gtk::MessageType::Info,
            };
            let title = title.unwrap_or_default();
            // The same layout as the plugin's box: the title in bold, the
            // message under it.
            let dialog = gtk::MessageDialog::new(
                Some(&parent),
                gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
                level,
                gtk::ButtonsType::None,
                &title,
            );
            dialog.set_title(&title);
            dialog.set_secondary_text(Some(&message));
            for button in box_buttons(&shown) {
                let response = match button.response {
                    Response::Ok => gtk::ResponseType::Ok,
                    Response::Cancel | Response::Closed => gtk::ResponseType::Cancel,
                    Response::Yes => gtk::ResponseType::Yes,
                    Response::No => gtk::ResponseType::No,
                };
                let label = button.label.unwrap_or_else(|| match button.response {
                    Response::Ok => "_OK".into(),
                    Response::Yes => "_Yes".into(),
                    Response::No => "_No".into(),
                    _ => "_Cancel".into(),
                });
                dialog.add_button(&label, response);
            }
            let tx = std::cell::Cell::new(Some(tx));
            dialog.connect_response(move |dialog, response| {
                let answer = match response {
                    gtk::ResponseType::Ok => Response::Ok,
                    gtk::ResponseType::Cancel => Response::Cancel,
                    gtk::ResponseType::Yes => Response::Yes,
                    gtk::ResponseType::No => Response::No,
                    _ => Response::Closed,
                };
                if let Some(tx) = tx.take() {
                    let _ = tx.send(answer);
                }
                dialog.close();
            });
            dialog.show_all();
        })?;
        let answer = rx.await.unwrap_or(Response::Closed);
        Ok(box_result(&buttons, answer))
    }

    pub async fn file(
        window: tauri::Window,
        save: bool,
        options: FileBoxOptions,
    ) -> Result<serde_json::Value, String> {
        let asked = options.clone();
        let rx = on_main_thread(&window, move |parent, tx| {
            let action = if save {
                gtk::FileChooserAction::Save
            } else if asked.directory {
                gtk::FileChooserAction::SelectFolder
            } else {
                gtk::FileChooserAction::Open
            };
            let fallback = if save { "Save File" } else if asked.directory { "Select Folder" } else { "Open File" };
            let dialog = gtk::FileChooserNative::new(
                Some(asked.title.as_deref().unwrap_or(fallback)),
                Some(&parent),
                action,
                None,
                None,
            );
            dialog.set_modal(true);
            dialog.set_select_multiple(!save && asked.multiple);
            if save {
                dialog.set_do_overwrite_confirmation(true);
            }
            for filter in &asked.filters {
                let f = gtk::FileFilter::new();
                f.set_name(Some(&filter.name));
                for extension in &filter.extensions {
                    f.add_pattern(&format!("*.{extension}"));
                }
                dialog.add_filter(f);
            }
            let start = start_at(asked.default_path.as_deref());
            if let Some(folder) = &start.folder {
                dialog.set_current_folder(folder);
            }
            if let Some(name) = &start.file_name {
                let full = start.folder.as_ref().map(|f| f.join(name));
                match full {
                    // An existing file is selected; a new name is typed in.
                    Some(path) if path.exists() => {
                        dialog.set_filename(&path);
                    }
                    _ if save => dialog.set_current_name(name),
                    _ => {
                        dialog.set_filename(name);
                    }
                }
            }
            // The box stays alive until it answers.
            let keep = std::rc::Rc::new(std::cell::RefCell::new(Some(dialog.clone())));
            let tx = std::cell::Cell::new(Some(tx));
            dialog.connect_response(move |dialog, response| {
                let picked = (response == gtk::ResponseType::Accept).then(|| dialog.filenames());
                if let Some(tx) = tx.take() {
                    let _ = tx.send(picked);
                }
                keep.borrow_mut().take();
            });
            dialog.show();
        })?;
        let picked = rx.await.unwrap_or(None);
        // The picked paths may be read and written, as the plugin allows them.
        if let Some(paths) = &picked {
            let scopes = window.state::<tauri::scope::Scopes>();
            for path in paths {
                if !save && options.directory {
                    if let Some(s) = window.try_fs_scope() {
                        s.allow_directory(path, options.recursive).map_err(|e| e.to_string())?;
                    }
                    scopes.allow_directory(path, options.directory).map_err(|e| e.to_string())?;
                } else {
                    if let Some(s) = window.try_fs_scope() {
                        s.allow_file(path).map_err(|e| e.to_string())?;
                    }
                    scopes.allow_file(path).map_err(|e| e.to_string())?;
                }
            }
        }
        Ok(file_result(save, &options, picked))
    }
}

/// Whether this shell shows the boxes over their window (Linux): the page
/// asks once before sending boxes here, so a page run without these commands
/// keeps the plugin's own boxes.
#[tauri::command]
pub fn parented_dialogs_available() -> bool {
    cfg!(target_os = "linux")
}

/// The plugin's `message` box (also behind `ask` and `confirm`), over `window`.
#[tauri::command]
pub async fn parented_message(
    window: tauri::Window,
    message: String,
    title: Option<String>,
    kind: Option<MessageDialogKind>,
    buttons: Option<MessageDialogButtons>,
) -> Result<MessageDialogResult, String> {
    #[cfg(target_os = "linux")]
    {
        gtk_boxes::message(window, message, title, kind, buttons.unwrap_or_default()).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, message, title, kind, buttons);
        Err("the dialog plugin gives its boxes their parent on this system".into())
    }
}

/// The plugin's `open` (save: false) and `save` file boxes, over `window`.
#[tauri::command]
pub async fn parented_file_dialog(
    window: tauri::Window,
    save: bool,
    options: FileBoxOptions,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "linux")]
    {
        gtk_boxes::file(window, save, options).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, save, options);
        Err("the dialog plugin gives its boxes their parent on this system".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn custom_buttons_answer_with_their_label() {
        let save = MessageDialogButtons::YesNoCancelCustom("Save".into(), "Don't Save".into(), "Cancel".into());
        assert_eq!(box_result(&save, Response::Yes), MessageDialogResult::Custom("Save".into()));
        assert_eq!(box_result(&save, Response::No), MessageDialogResult::Custom("Don't Save".into()));
        assert_eq!(box_result(&save, Response::Cancel), MessageDialogResult::Custom("Cancel".into()));
        let ask = MessageDialogButtons::OkCancelCustom("Restore".into(), "Discard".into());
        assert_eq!(box_result(&ask, Response::Ok), MessageDialogResult::Custom("Restore".into()));
        assert_eq!(box_result(&ask, Response::Cancel), MessageDialogResult::Custom("Discard".into()));
    }

    #[test]
    fn a_closed_box_answers_cancel() {
        for buttons in [
            MessageDialogButtons::Ok,
            MessageDialogButtons::YesNo,
            MessageDialogButtons::OkCancelCustom("A".into(), "B".into()),
            MessageDialogButtons::YesNoCancelCustom("A".into(), "B".into(), "C".into()),
        ] {
            assert_eq!(box_result(&buttons, Response::Closed), MessageDialogResult::Cancel);
        }
    }

    #[test]
    fn standard_buttons_answer_as_the_plugin() {
        assert_eq!(box_result(&MessageDialogButtons::YesNo, Response::Yes), MessageDialogResult::Yes);
        assert_eq!(box_result(&MessageDialogButtons::YesNo, Response::No), MessageDialogResult::No);
        assert_eq!(box_result(&MessageDialogButtons::OkCancel, Response::Ok), MessageDialogResult::Ok);
        assert_eq!(box_result(&MessageDialogButtons::Ok, Response::Ok), MessageDialogResult::Ok);
        assert_eq!(serde_json::to_value(MessageDialogResult::Yes).unwrap(), "Yes");
        assert_eq!(serde_json::to_value(MessageDialogResult::Custom("Save".into())).unwrap(), "Save");
    }

    #[test]
    fn every_button_set_shows_its_buttons() {
        assert_eq!(box_buttons(&MessageDialogButtons::Ok).len(), 1);
        assert_eq!(box_buttons(&MessageDialogButtons::OkCancel).len(), 2);
        let three = box_buttons(&MessageDialogButtons::YesNoCancelCustom("S".into(), "D".into(), "C".into()));
        assert_eq!(
            three.iter().map(|b| (b.label.as_deref(), b.response)).collect::<Vec<_>>(),
            vec![(Some("S"), Response::Yes), (Some("D"), Response::No), (Some("C"), Response::Cancel)],
        );
    }

    #[test]
    fn the_plugin_arguments_are_read() {
        let buttons: MessageDialogButtons =
            serde_json::from_value(serde_json::json!({ "OkCancelCustom": ["Restore", "Discard"] })).unwrap();
        assert!(matches!(buttons, MessageDialogButtons::OkCancelCustom(..)));
        let options: FileBoxOptions = serde_json::from_value(serde_json::json!({
            "filters": [{ "name": "PDF", "extensions": ["pdf"] }],
            "multiple": true,
            "defaultPath": "drawings/a.pdf",
        }))
        .unwrap();
        assert!(options.multiple && !options.directory);
        assert_eq!(options.default_path.as_deref(), Some(Path::new("drawings/a.pdf")));
    }

    #[test]
    fn a_default_path_is_a_folder_or_a_file_name() {
        let dir = std::env::temp_dir();
        assert_eq!(start_at(Some(&dir)), StartAt { folder: Some(dir.clone()), file_name: None });
        let file = dir.join("not-there-yet.pdf");
        assert_eq!(
            start_at(Some(&file)),
            StartAt { folder: Some(dir.clone()), file_name: Some("not-there-yet.pdf".into()) },
        );
        assert_eq!(
            start_at(Some(Path::new("copy.pdf"))),
            StartAt { folder: None, file_name: Some("copy.pdf".into()) },
        );
        assert_eq!(start_at(None), StartAt::default());
    }

    #[test]
    fn picked_paths_come_back_as_the_plugin_gives_them() {
        let one = vec![PathBuf::from("a.pdf")];
        let many = FileBoxOptions { multiple: true, ..Default::default() };
        assert_eq!(file_result(false, &FileBoxOptions::default(), Some(one.clone())), serde_json::json!("a.pdf"));
        assert_eq!(file_result(false, &many, Some(one.clone())), serde_json::json!(["a.pdf"]));
        assert_eq!(file_result(true, &many, Some(one)), serde_json::json!("a.pdf"));
        assert_eq!(file_result(false, &many, None), serde_json::Value::Null);
        assert_eq!(file_result(false, &many, Some(vec![])), serde_json::Value::Null);
    }
}
