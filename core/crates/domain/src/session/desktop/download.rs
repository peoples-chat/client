// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/Media/MediaFileDownloader.swift,
// MediaDownloadDestination.swift and MediaDownloadPanels.swift (the panels)
//! An attachment is saved on a computer: where it goes, which panel asks, and the copy from the attachment server,
//! piece by piece. How the file gets to the disk is `save`.

use std::path::Path;

use http::{Method, Request, Response, StatusCode, header};
use marmot_app::MAX_ATTACHMENT_LOCAL_READ_BYTES;

use super::{
    DesktopError, DesktopErrorCode, SaveOutcome, apply_preferences, lock,
    save::{self, Staged},
};
use crate::{Core, media::read::serve, ports::desktop::DesktopShell};

/// Only addresses of the app's own attachment server are read.
fn is_attachment_address(url: &str) -> bool {
    url.starts_with("attachment://localhost/") || url.starts_with("http://attachment.localhost/")
}

/// Asks the attachment server, as the web view does.
async fn ask(
    core: &Core,
    url: &str,
    method: Method,
    range: Option<(u64, u64)>,
) -> Option<Response<Vec<u8>>> {
    let mut request = Request::builder().method(method).uri(url);
    if let Some((first, last)) = range {
        request = request.header(header::RANGE, format!("bytes={first}-{last}"));
    }
    let request = request.body(Vec::new()).ok()?;
    Some(serve::respond(&request, core.runtime(), core.session()).await)
}

/// Copies the attachment at `url`, piece by piece, into `staged`.
async fn copy_into(core: &Core, url: &str, staged: &mut Staged) -> Result<(), DesktopError> {
    copy_with(|method, range| ask(core, url, method, range), staged).await
}

/// The copy itself, over whatever answers as the attachment server does: its length first, then range after range.
async fn copy_with<F, Answer>(ask: F, staged: &mut Staged) -> Result<(), DesktopError>
where
    F: Fn(Method, Option<(u64, u64)>) -> Answer,
    Answer: Future<Output = Option<Response<Vec<u8>>>>,
{
    let unreadable = DesktopError::new(DesktopErrorCode::AttachmentUnreadable);
    let head = ask(Method::HEAD, None).await.ok_or(unreadable)?;
    if head.status() != StatusCode::OK {
        return Err(unreadable);
    }
    let length: u64 = head
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .ok_or(unreadable)?;
    let mut offset = 0;
    while offset < length {
        let last = (offset + serve_chunk() - 1).min(length - 1);
        let part = ask(Method::GET, Some((offset, last)))
            .await
            .ok_or(unreadable)?;
        let body = part.body();
        if part.status() != StatusCode::PARTIAL_CONTENT || body.is_empty() {
            return Err(unreadable);
        }
        staged
            .write(body)
            .map_err(|_| DesktopError::new(DesktopErrorCode::SaveFailed))?;
        offset += body.len() as u64;
    }
    Ok(())
}

fn serve_chunk() -> u64 {
    MAX_ATTACHMENT_LOCAL_READ_BYTES as u64
}

/// Saves the attachment at `url`: into the download folder under a name no file there has, or where the user says when
/// they asked to be asked. A chosen folder that is not there now asks for one, and keeps the answer.
pub(crate) async fn save_attachment(
    core: &Core,
    shell: &dyn DesktopShell,
    url: String,
    file_name: String,
    media_type: String,
    folder_title: String,
) -> Result<SaveOutcome, DesktopError> {
    if !is_attachment_address(&url) {
        return Err(DesktopError::new(DesktopErrorCode::AttachmentUnreadable));
    }
    let failed = DesktopError::new(DesktopErrorCode::SaveFailed);
    let name = save::suggested_file_name(&file_name, &media_type);
    let stored = lock(&core.desktop().preferences).clone();
    let downloads_folder = shell.downloads();
    let destination =
        save::resolve_destination(stored.save_folder.as_deref(), downloads_folder.as_deref());
    // Where a panel opens: the folder downloads go to, else the one chosen before, else Downloads.
    let default_folder = destination
        .clone()
        .or(stored.save_folder.clone())
        .or(downloads_folder);
    if stored.always_ask_where_to_save {
        let Some(path) = shell.choose_file(name, default_folder).await else {
            return Ok(SaveOutcome::Cancelled);
        };
        let folder = path.parent().ok_or(failed)?.to_owned();
        let mut staged = Staged::new(&folder).map_err(|_| failed)?;
        copy_into(core, &url, &mut staged).await?;
        let saved = staged.replace(&path).map_err(|_| failed)?;
        return Ok(SaveOutcome::Saved {
            file_name: file_display_name(&saved),
        });
    }
    let folder = match destination {
        Some(folder) => folder,
        None => {
            let Some(folder) = shell.choose_folder(folder_title, default_folder).await else {
                return Ok(SaveOutcome::Cancelled);
            };
            // What the user chose now is where the next downloads go. A choice that cannot be kept forgets the old one.
            let kept = folder.clone();
            if apply_preferences(core, shell, |stored| stored.save_folder = Some(kept)).is_err() {
                let _ = apply_preferences(core, shell, |stored| stored.save_folder = None);
            }
            folder
        }
    };
    let mut staged = Staged::new(&folder).map_err(|_| failed)?;
    copy_into(core, &url, &mut staged).await?;
    let saved = staged.publish(&name).map_err(|_| failed)?;
    Ok(SaveOutcome::Saved {
        file_name: file_display_name(&saved),
    })
}

pub(crate) fn file_display_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    type Answer = std::future::Ready<Option<Response<Vec<u8>>>>;

    /// Answers as the attachment server does, for `bytes`; `broken` drops the range that starts there.
    fn server(
        bytes: Vec<u8>,
        broken: Option<u64>,
    ) -> impl Fn(Method, Option<(u64, u64)>) -> Answer {
        move |method, range| {
            let answer = match (method, range) {
                (Method::HEAD, None) => Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_LENGTH, bytes.len())
                    .body(Vec::new()),
                (Method::GET, Some((first, _))) if Some(first) == broken => Response::builder()
                    .status(StatusCode::NOT_FOUND)
                    .body(Vec::new()),
                (Method::GET, Some((first, last))) => {
                    let first = usize::try_from(first).expect("first");
                    let last = usize::try_from(last).expect("last").min(bytes.len() - 1);
                    Response::builder()
                        .status(StatusCode::PARTIAL_CONTENT)
                        .body(bytes[first..=last].to_vec())
                }
                _ => Response::builder()
                    .status(StatusCode::BAD_REQUEST)
                    .body(Vec::new()),
            };
            std::future::ready(answer.ok())
        }
    }

    #[tokio::test]
    async fn an_attachment_is_copied_range_by_range_and_published_whole() {
        let chunk = usize::try_from(serve_chunk()).expect("chunk");
        let bytes: Vec<u8> = (0..chunk * 2 + 17)
            .map(|index| u8::try_from(index % 251).expect("byte"))
            .collect();
        let folder = tempfile::tempdir().expect("folder");
        let mut staged = Staged::new(folder.path()).expect("stage");
        copy_with(server(bytes.clone(), None), &mut staged)
            .await
            .expect("copy");
        let saved = staged.publish("film.mp4").expect("publish");
        assert_eq!(std::fs::read(saved).expect("read"), bytes);
    }

    #[tokio::test]
    async fn an_attachment_that_goes_away_meanwhile_leaves_nothing() {
        let chunk = serve_chunk();
        let bytes = vec![7u8; usize::try_from(chunk).expect("chunk") + 5];
        let folder = tempfile::tempdir().expect("folder");
        let mut staged = Staged::new(folder.path()).expect("stage");
        let failed = copy_with(server(bytes, Some(chunk)), &mut staged).await;
        assert_eq!(
            failed.map_err(|error| error.code),
            Err(DesktopErrorCode::AttachmentUnreadable)
        );
        drop(staged);
        assert_eq!(std::fs::read_dir(folder.path()).expect("list").count(), 0);
    }

    #[test]
    fn only_the_apps_attachment_addresses_are_saved() {
        assert!(is_attachment_address("attachment://localhost/1/aa/bb"));
        assert!(is_attachment_address("http://attachment.localhost/1/aa"));
        assert!(!is_attachment_address("https://example.com/file"));
        assert!(!is_attachment_address("file:///etc/passwd"));
        assert!(!is_attachment_address("attachment://evil/1"));
    }
}
