// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/MarmotClient+Attachments.swift (attachmentData,
// RetainedAttachmentReader) and whitenoise-mac/whitenoise-mac/Features/Attachments/AttachmentViewModel.swift
// (readRetainedAsset)
//! The bytes of attachments for the web view, over the scheme `attachment`. They never cross as JSON.
//!
//! `attachment://localhost/<scope>/<group>/<message>/<source message>/<index>/<reference>/<media type>`, with the path
//! percent-encoded as a whole. An address never shows another attachment, and MDK checks for every piece that the message
//! is still there and may be seen.

use std::future::Future;

use marmot_app::{AttachmentAssetRef, MAX_ATTACHMENT_LOCAL_READ_BYTES};
use tauri::{
    Manager, UriSchemeContext, UriSchemeResponder, Wry,
    http::{HeaderValue, Method, Request, Response, StatusCode, header},
};

use super::AttachmentLocalTarget;
use crate::{ids::group_id_from_hex, ipc::U64Text, runtime::AppRuntime, scope::SessionState};

/// What one read of MDK's gives at most, and one answer to a request for a range: players ask for the next one.
const CHUNK_BYTES: u64 = MAX_ATTACHMENT_LOCAL_READ_BYTES as u64;

/// The most that is put in memory for a request without a range, as for a picture.
const WHOLE_BYTES: u64 = 64 * 1024 * 1024;

/// Serves attachments to the web view.
pub(crate) fn serve(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let response = match (
            app.try_state::<AppRuntime>(),
            app.try_state::<SessionState>(),
        ) {
            (Some(runtime), Some(session)) => respond(&request, &runtime, &session).await,
            // The app is still starting.
            _ => empty(StatusCode::NOT_FOUND),
        };
        responder.respond(response);
    });
}

/// Whatever is wrong with an address is "not found", so that nothing can be told from it.
pub(crate) async fn respond(
    request: &Request<Vec<u8>>,
    runtime: &AppRuntime,
    session: &SessionState,
) -> Response<Vec<u8>> {
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return empty(StatusCode::METHOD_NOT_ALLOWED);
    }
    let Some(address) = Address::parse(request.uri().path()) else {
        return empty(StatusCode::NOT_FOUND);
    };
    let Some(length) = address.length(runtime, session).await else {
        return empty(StatusCode::NOT_FOUND);
    };
    let wanted = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .map_or(Wanted::Whole, |value| Wanted::of(value, length));
    let head = *request.method() == Method::HEAD;
    let (offset, count) = match wanted.part(length, head) {
        Ok(part) => part,
        Err(StatusCode::RANGE_NOT_SATISFIABLE) => {
            return answer(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{length}"))
                .body(Vec::new())
                .unwrap_or_default();
        }
        Err(status) => return empty(status),
    };
    let bytes = if head {
        Some(Vec::new())
    } else {
        assemble(offset, count, |offset, limit| {
            address.read(runtime, session, offset, limit)
        })
        .await
    };
    // Taken away while it was read: what was put together is dropped.
    let Some(bytes) = bytes else {
        return empty(StatusCode::NOT_FOUND);
    };
    let response = match wanted {
        Wanted::Part { .. } => answer(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {offset}-{}/{length}", offset + count - 1),
        ),
        _ => answer(StatusCode::OK),
    };
    response
        .header(header::CONTENT_TYPE, address.content_type())
        .header(header::CONTENT_LENGTH, count)
        .header(header::ACCEPT_RANGES, "bytes")
        .body(bytes)
        .unwrap_or_default()
}

fn answer(status: StatusCode) -> tauri::http::response::Builder {
    Response::builder()
        .status(status)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
        // The app's page reads some attachments before it shows them. Only pages in this web view reach the scheme.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        )
}

fn empty(status: StatusCode) -> Response<Vec<u8>> {
    answer(status).body(Vec::new()).unwrap_or_default()
}

/// Puts `count` bytes together. None when a piece is not there, or is not as long as it has to be.
async fn assemble<F, B>(
    offset: u64,
    count: u64,
    mut read: impl FnMut(u64, usize) -> F,
) -> Option<Vec<u8>>
where
    F: Future<Output = Option<B>>,
    B: AsRef<[u8]>,
{
    let count = usize::try_from(count).ok()?;
    let mut bytes = Vec::with_capacity(count);
    while bytes.len() < count {
        let limit = (count - bytes.len()).min(MAX_ATTACHMENT_LOCAL_READ_BYTES);
        let piece = read(offset + bytes.len() as u64, limit).await?;
        let piece = piece.as_ref();
        if piece.is_empty() || piece.len() > limit {
            return None;
        }
        bytes.extend_from_slice(piece);
    }
    Some(bytes)
}

/// What a `Range` header asks for. One that cannot be read, or asks for several ranges, counts as none.
#[derive(Debug, PartialEq, Eq)]
enum Wanted {
    Whole,
    Part {
        first: u64,
        last: u64,
    },
    /// Nothing the attachment has.
    None,
}

impl Wanted {
    fn of(header: &str, length: u64) -> Self {
        let Some((first, last)) = header
            .trim()
            .strip_prefix("bytes=")
            .and_then(|range| range.split_once('-'))
        else {
            return Self::Whole;
        };
        let number = |text: &str| {
            let text = text.trim();
            text.bytes()
                .all(|byte| byte.is_ascii_digit())
                .then(|| text.parse::<u64>().ok())
                .flatten()
        };
        match (first.trim(), last.trim()) {
            ("", count) => match number(count) {
                None => Self::Whole,
                Some(0) => Self::None,
                Some(_) if length == 0 => Self::None,
                Some(count) => Self::Part {
                    first: length.saturating_sub(count),
                    last: length - 1,
                },
            },
            (first, last) => {
                let Some(first) = number(first) else {
                    return Self::Whole;
                };
                let last = match last {
                    "" => u64::MAX,
                    last => match number(last) {
                        Some(last) if last >= first => last,
                        _ => return Self::Whole,
                    },
                };
                if first >= length {
                    return Self::None;
                }
                Self::Part {
                    first,
                    last: last.min(length - 1),
                }
            }
        }
    }
}

impl Wanted {
    /// Where the answer starts, and how long it is.
    fn part(&self, length: u64, head: bool) -> Result<(u64, u64), StatusCode> {
        match self {
            Self::Whole if length > WHOLE_BYTES && !head => Err(StatusCode::PAYLOAD_TOO_LARGE),
            Self::Whole => Ok((0, length)),
            Self::Part { first, last } => Ok((*first, (last - first + 1).min(CHUNK_BYTES))),
            Self::None => Err(StatusCode::RANGE_NOT_SATISFIABLE),
        }
    }
}

struct Address {
    scope: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
    reference: String,
    media_type: String,
}

impl Address {
    /// The path is percent-encoded as a whole.
    fn parse(path: &str) -> Option<Self> {
        let path = percent_encoding::percent_decode_str(path.strip_prefix('/')?)
            .decode_utf8()
            .ok()?;
        let mut parts = path.splitn(7, '/').map(str::to_owned);
        Some(Self {
            scope: U64Text(parts.next()?.parse().ok()?),
            group_id_hex: parts.next()?,
            target: AttachmentLocalTarget {
                message_id_hex: parts.next()?,
                source_message_id_hex: parts.next()?,
                attachment_index: parts.next()?.parse().ok()?,
            },
            reference: parts.next()?,
            media_type: parts.next()?,
        })
    }

    /// How long the attachment is, while what is kept is still what the address names.
    async fn length(&self, runtime: &AppRuntime, session: &SessionState) -> Option<u64> {
        let group = group_id_from_hex(&self.group_id_hex).ok()?;
        let scope = session.scope(self.scope.into()).ok()?;
        let lease = runtime.lease().ok()?;
        let assets = lease
            .runtime
            .attachment_local_assets(
                &scope.account().account_ref,
                &group,
                vec![self.target.clone().into()],
            )
            .await
            .ok()?;
        let asset = assets.into_iter().next()??;
        (asset.reference.to_opaque() == self.reference).then_some(asset.byte_count)
    }

    /// The account is asked for again for every piece: it can be switched meanwhile.
    async fn read(
        &self,
        runtime: &AppRuntime,
        session: &SessionState,
        offset: u64,
        limit: usize,
    ) -> Option<impl AsRef<[u8]> + use<>> {
        let reference = AttachmentAssetRef::from_opaque(&self.reference).ok()?;
        let scope = session.scope(self.scope.into()).ok()?;
        let lease = runtime.lease().ok()?;
        let account = &scope.account().account_ref;
        let bytes = lease
            .runtime
            .read_attachment_asset(account, reference, offset, limit)
            .await
            .ok()??;
        session.scope(self.scope.into()).ok()?;
        Some(Bytes(bytes))
    }

    /// The sender says what an attachment is. Only what cannot run anything is believed.
    fn content_type(&self) -> HeaderValue {
        let declared = self.media_type.split(';').next().unwrap_or_default();
        let declared = declared.trim().to_ascii_lowercase();
        let harmless = ["image/", "video/", "audio/"]
            .iter()
            .any(|kind| declared.starts_with(kind))
            && !declared.contains("xml");
        harmless
            .then(|| HeaderValue::from_str(&declared).ok())
            .flatten()
            .unwrap_or(HeaderValue::from_static("application/octet-stream"))
    }
}

/// MDK's buffer, which it wipes.
struct Bytes(zeroize::Zeroizing<Vec<u8>>);

impl AsRef<[u8]> for Bytes {
    fn as_ref(&self) -> &[u8] {
        &self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_names_an_account_an_attachment_and_its_content() {
        for path in [
            "/7/abcd/aa/bb/3/1:cc:dd/video/mp4",
            "/7%2Fabcd%2Faa%2Fbb%2F3%2F1%3Acc%3Add%2Fvideo%2Fmp4",
        ] {
            let address = Address::parse(path).expect("an address");
            assert_eq!(address.scope, U64Text(7));
            assert_eq!(address.group_id_hex, "abcd");
            assert_eq!(address.target.message_id_hex, "aa");
            assert_eq!(address.target.source_message_id_hex, "bb");
            assert_eq!(address.target.attachment_index, 3);
            assert_eq!(address.reference, "1:cc:dd");
            assert_eq!(address.media_type, "video/mp4");
        }
        for bad in [
            "",
            "/",
            "/x/abcd/aa/bb/3/1:cc:dd/video/mp4",
            "/7/abcd/aa/bb/-1/1:cc:dd/video/mp4",
            "/7/abcd/aa/bb/3/1:cc:dd",
            "/%ff",
        ] {
            assert!(Address::parse(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn what_could_run_is_only_bytes() {
        let content_type = |media_type: &str| {
            let address = Address::parse(&format!("/7/a/b/c/3/d/{media_type}"));
            address.expect("an address").content_type()
        };
        for (declared, told) in [
            ("image/png", "image/png"),
            ("Audio/OGG; codecs=opus", "audio/ogg"),
            ("video/quicktime", "video/quicktime"),
            ("image/svg+xml", "application/octet-stream"),
            ("text/html", "application/octet-stream"),
            ("application/pdf", "application/octet-stream"),
            ("image/png\r\nx: y", "application/octet-stream"),
            ("", "application/octet-stream"),
        ] {
            assert_eq!(content_type(declared), told, "{declared}");
        }
    }

    #[test]
    fn a_range_is_cut_to_what_there_is() {
        let part = |first, last| Wanted::Part { first, last };
        for (header, wanted) in [
            ("bytes=0-1", part(0, 1)),
            ("bytes=0-", part(0, 99)),
            (" bytes=50-500 ", part(50, 99)),
            ("bytes=99-99", part(99, 99)),
            ("bytes=-10", part(90, 99)),
            ("bytes=-500", part(0, 99)),
            ("bytes=100-", Wanted::None),
            ("bytes=-0", Wanted::None),
            ("bytes=5-4", Wanted::Whole),
            ("bytes=0-1,5-6", Wanted::Whole),
            ("bytes=a-b", Wanted::Whole),
            ("bytes=+1-2", Wanted::Whole),
            ("bytes=-", Wanted::Whole),
            ("items=0-1", Wanted::Whole),
        ] {
            assert_eq!(Wanted::of(header, 100), wanted, "{header}");
        }
        assert_eq!(Wanted::of("bytes=0-", 0), Wanted::None);
        assert_eq!(Wanted::of("bytes=-5", 0), Wanted::None);
    }

    #[test]
    fn what_is_put_in_memory_is_bounded() {
        let film = 512 * 1024 * 1024;
        let too_large = Err(StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(Wanted::Whole.part(WHOLE_BYTES, false), Ok((0, WHOLE_BYTES)));
        assert_eq!(Wanted::Whole.part(WHOLE_BYTES + 1, false), too_large);
        assert_eq!(
            Wanted::Whole.part(film, true),
            Ok((0, film)),
            "only its head"
        );
        let rest = Wanted::of("bytes=5-", film);
        assert_eq!(rest.part(film, false), Ok((5, CHUNK_BYTES)));
        let end = Wanted::of("bytes=-7", film);
        assert_eq!(end.part(film, false), Ok((film - 7, 7)));
        let beyond = Wanted::of("bytes=600000000-", film);
        assert_eq!(
            beyond.part(film, false),
            Err(StatusCode::RANGE_NOT_SATISFIABLE)
        );
    }

    #[test]
    fn the_web_view_may_load_pictures_films_and_sounds_from_here() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../../tauri.conf.json")).expect("JSON");
        let policy = config["app"]["security"]["csp"].as_str().expect("a policy");
        for kind in ["connect-src", "img-src", "media-src"] {
            let directive = policy
                .split(';')
                .find(|directive| directive.trim().starts_with(kind))
                .expect("a directive");
            // Windows and Android have the second form.
            for source in [" attachment:", " http://attachment.localhost"] {
                assert!(directive.contains(source), "{kind}{source}");
            }
        }
    }

    #[tokio::test]
    async fn pieces_are_put_together_until_all_is_there() {
        let data: Vec<u8> = (0..2_500_000).map(|n| (n % 251) as u8).collect();
        let mut reads = Vec::new();
        let read = assemble(10, 2_400_000, |offset, limit| {
            reads.push((offset, limit));
            // A short piece is followed by the rest.
            let from = offset as usize;
            let piece = data[from..from + limit.min(700_000)].to_vec();
            async move { Some(piece) }
        })
        .await;
        assert_eq!(read.as_deref(), Some(&data[10..2_400_010]));
        assert_eq!(reads[0], (10, MAX_ATTACHMENT_LOCAL_READ_BYTES));
        assert_eq!(reads[1].0, 700_010);
        assert!(
            reads
                .iter()
                .all(|(_, limit)| *limit <= MAX_ATTACHMENT_LOCAL_READ_BYTES)
        );
    }

    #[tokio::test]
    async fn what_became_unavailable_short_or_long_is_dropped() {
        let pieces = |last: Option<Vec<u8>>| {
            let mut given = vec![Some(vec![1; 4]), last].into_iter();
            assemble(0, 6, move |_, _| {
                let piece = given.next().flatten();
                async move { piece }
            })
        };
        assert_eq!(pieces(Some(vec![2; 2])).await, Some(vec![1, 1, 1, 1, 2, 2]));
        assert_eq!(pieces(None).await, None, "unavailable");
        assert_eq!(pieces(Some(vec![])).await, None, "shorter than it was");
        assert_eq!(
            pieces(Some(vec![2; 3])).await,
            None,
            "longer than asked for"
        );
        let nothing = assemble(0, 0, |_, _| async { None::<Vec<u8>> }).await;
        assert_eq!(nothing, Some(vec![]), "an empty file");
    }
}
