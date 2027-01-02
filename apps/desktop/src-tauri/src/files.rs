use serde::Deserialize;
use serde_json::Value;
use std::{
    borrow::Cow,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    State, WebviewWindow,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

const MIB: u64 = 1024 * 1024;
const MAX_NAME_BYTES: usize = 4096;

#[derive(Default)]
pub struct LastSavedFile(Mutex<Option<PathBuf>>);

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportKind {
    Step,
    Pdf,
    Image,
    Svg,
}

impl ImportKind {
    fn filter(&self) -> (&str, &[&str]) {
        match self {
            Self::Step => ("STEP models", &["step", "stp"]),
            Self::Pdf => ("PDF documents", &["pdf"]),
            Self::Image => ("Reference images", &["png", "jpg", "jpeg", "webp"]),
            Self::Svg => ("SVG drawings", &["svg"]),
        }
    }

    fn limit(&self) -> u64 {
        match self {
            Self::Step => 50 * MIB,
            Self::Pdf | Self::Image | Self::Svg => 25 * MIB,
        }
    }
}

fn pick_file(window: WebviewWindow, kind: ImportKind) -> Result<Vec<u8>, String> {
    let (label, extensions) = kind.filter();
    let Some(selection) = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(format!("Import {label}"))
        .add_filter(label, extensions)
        .blocking_pick_file()
    else {
        // An empty frame indicates cancellation; a selected file always has a filename.
        return Ok(Vec::new());
    };
    let path = selection
        .into_path()
        .map_err(|_| "Choose a local file.".to_owned())?;
    read_import(&path, &kind)
}

fn read_import(path: &Path, kind: &ImportKind) -> Result<Vec<u8>, String> {
    let (label, extensions) = kind.filter();
    let extension = path.extension().and_then(|ext| ext.to_str()).unwrap_or("");
    if !extensions
        .iter()
        .any(|ext| ext.eq_ignore_ascii_case(extension))
    {
        return Err(format!("Choose a file matching the {label} filter."));
    }
    let filename = path
        .file_name()
        .ok_or("The selected file has no name.")?
        .to_string_lossy();
    let metadata = fs::metadata(path).map_err(|_| "Could not read the selected file.")?;
    let limit = kind.limit();
    let size_error = || format!("Choose a non-empty file up to {} MiB.", limit / MIB);
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > limit {
        return Err(size_error());
    }

    // See the matching frame decoding in desktop-files.ts. Large CAD files stay binary over IPC.
    let name = filename.as_bytes();
    let heading = 4 + name.len();
    let mut payload = Vec::with_capacity(heading + metadata.len() as usize);
    payload.extend_from_slice(&(name.len() as u32).to_le_bytes());
    payload.extend_from_slice(name);
    File::open(path)
        .and_then(|file| file.take(limit + 1).read_to_end(&mut payload))
        .map_err(|_| "Could not read the selected file.")?;
    if payload.len() == heading || payload.len() - heading > limit as usize {
        return Err(size_error());
    }
    Ok(payload)
}

#[tauri::command]
pub async fn studio_pick_import_file(
    window: WebviewWindow,
    kind: ImportKind,
) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || pick_file(window, kind))
        .await
        .map_err(|_| "Could not open the import dialog.".to_owned())?
        .map(Response::new)
}

fn parse_export(payload: &[u8]) -> Result<(&str, &[u8]), &'static str> {
    let invalid = "Invalid export data.";
    let prefix = payload
        .get(..4)
        .ok_or(invalid)?
        .try_into()
        .map_err(|_| invalid)?;
    let name_length = u32::from_le_bytes(prefix) as usize;
    if !(1..=MAX_NAME_BYTES).contains(&name_length) {
        return Err(invalid);
    }
    let name_end = 4 + name_length;
    let name =
        std::str::from_utf8(payload.get(4..name_end).ok_or(invalid)?).map_err(|_| invalid)?;
    if matches!(name, "." | "..")
        || name.trim().is_empty()
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
    {
        return Err("Invalid suggested filename.");
    }
    Ok((name, &payload[name_end..]))
}

fn export_payload(body: &InvokeBody) -> Result<Cow<'_, [u8]>, &'static str> {
    let invalid = "Invalid export data.";
    match body {
        InvokeBody::Raw(payload) => Ok(Cow::Borrowed(payload)),
        // Tauri's postMessage fallback serializes an ArrayBuffer as JSON bytes.
        InvokeBody::Json(Value::Array(bytes)) => bytes
            .iter()
            .map(|value| {
                value
                    .as_u64()
                    .and_then(|byte| u8::try_from(byte).ok())
                    .ok_or(invalid)
            })
            .collect::<Result<Vec<_>, _>>()
            .map(Cow::Owned),
        _ => Err(invalid),
    }
}

fn write_export(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let directory = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    // Keep an existing export intact if the write fails before the replacement.
    let mut temp = tempfile::NamedTempFile::new_in(directory)?;
    temp.write_all(bytes)?;
    temp.persist(path)?;
    Ok(())
}

#[tauri::command]
pub async fn studio_save_bytes(
    window: WebviewWindow,
    request: Request<'_>,
    last_saved: State<'_, LastSavedFile>,
) -> Result<bool, String> {
    let payload = export_payload(request.body())?;
    let (filename, bytes) = parse_export(&payload)?;
    let (filename, bytes) = (filename.to_owned(), bytes.to_vec());

    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let dialog = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Save Studio export")
            .set_file_name(&filename);
        let dialog = match Path::new(&filename)
            .extension()
            .and_then(|ext| ext.to_str())
        {
            Some(extension) => dialog.add_filter(extension.to_uppercase(), &[extension]),
            None => dialog,
        };
        let Some(selection) = dialog.blocking_save_file() else {
            return Ok(None);
        };
        let path = selection
            .into_path()
            .map_err(|_| "Choose a local destination.")?;
        write_export(&path, &bytes)
            .map_err(|_| "Could not save the export at that destination.")?;
        Ok::<_, &str>(Some(path))
    })
    .await
    .map_err(|_| "Could not open the export dialog.".to_owned())??;

    if let Some(path) = outcome {
        *last_saved
            .0
            .lock()
            .map_err(|_| "Could not remember the export destination.")? = Some(path);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub fn studio_reveal_last_saved_file(
    window: WebviewWindow,
    last_saved: State<'_, LastSavedFile>,
) -> Result<bool, String> {
    let path = last_saved
        .0
        .lock()
        .map_err(|_| "Could not find the export destination.")?
        .clone();
    let Some(path) = path else {
        return Ok(false);
    };
    window
        .opener()
        .reveal_item_in_dir(path)
        .map_err(|_| "Could not reveal the export destination.")?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn framed(name: &str, data: &[u8]) -> Vec<u8> {
        let mut frame = (name.len() as u32).to_le_bytes().to_vec();
        frame.extend(name.as_bytes());
        frame.extend(data);
        frame
    }

    #[test]
    fn export_uses_a_bare_filename_and_never_treats_the_suggestion_as_a_path() {
        assert_eq!(
            parse_export(&framed("enseigne-α.pdf", &[0, 255])),
            Ok(("enseigne-α.pdf", &[0, 255][..]))
        );
        for name in [
            "",
            ".",
            "..",
            "../skip.pdf",
            "a\\b.pdf",
            "C:cross",
            "bad\n.pdf",
        ] {
            assert!(parse_export(&framed(name, &[])).is_err(), "{name:?}");
        }
        assert!(parse_export(&[255, 255, 255, 255]).is_err());
        assert!(parse_export(&[3, 0, 0, 0, b'A']).is_err());
    }

    #[test]
    fn selected_imports_are_framed_and_checked_for_extension_and_size() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("enseigne-α.STEP");
        fs::write(&path, [0, 255]).unwrap();
        assert_eq!(
            read_import(&path, &ImportKind::Step).unwrap(),
            framed("enseigne-α.STEP", &[0, 255])
        );
        assert!(read_import(&path, &ImportKind::Svg).is_err());
        let file = File::create(path.clone()).unwrap();
        assert!(read_import(&path, &ImportKind::Step).is_err());
        file.set_len(50 * MIB + 1).unwrap();
        assert!(read_import(&path, &ImportKind::Step).is_err());
    }

    #[test]
    fn save_replaces_an_existing_file_with_the_exact_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("shop.dxf");
        fs::write(&path, b"old longer export").unwrap();
        write_export(&path, &[0, 255]).unwrap();
        assert_eq!(fs::read(path).unwrap(), [0, 255]);
    }

    #[test]
    fn ipc_fallback_only_accepts_unsigned_byte_arrays() {
        let valid = InvokeBody::Json(serde_json::json!([0, 255]));
        assert_eq!(export_payload(&valid).unwrap().as_ref(), [0, 255]);
        let invalid = InvokeBody::Json(serde_json::json!([0, 256]));
        assert!(export_payload(&invalid).is_err());
    }
}
