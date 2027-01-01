// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/commands/attachment_access.rs,
// attachment_controls.rs and attachment_history.rs
//! Attachments over a real runtime, with a relay and a media server in this process.

use std::{collections::HashMap, sync::Mutex};

use http::{Method, Request, Response};
use marmot_app::{MediaUploadAttachmentRequest, MediaUploadRequest};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::Notify,
    task::JoinHandle,
};

use super::*;
use crate::{
    api::media_read::*,
    media::read::{
        AttachmentControl, AttachmentDownloadPolicy, AttachmentLocalTarget, MediaAutoDownloadLevel,
        MediaAutoDownloadType, policy::follow, serve,
    },
    runtime::RuntimePhase,
};

/// Keeps what is uploaded, in its encrypted form, and gives it back. `hold` makes downloads wait.
pub(crate) struct MediaServer {
    pub(crate) url: String,
    downloads: Arc<Mutex<usize>>,
    held: Arc<Mutex<Option<Arc<Notify>>>>,
    server: JoinHandle<()>,
}

impl MediaServer {
    pub(crate) async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("an address"));
        let blobs = Arc::new(Mutex::new(HashMap::<String, Vec<u8>>::new()));
        let downloads = Arc::new(Mutex::new(0));
        let held = Arc::new(Mutex::new(None::<Arc<Notify>>));
        let (base, counted, holding) = (url.clone(), downloads.clone(), held.clone());
        let server = tokio::spawn(async move {
            while let Ok((mut client, _)) = listener.accept().await {
                let (base, blobs) = (base.clone(), blobs.clone());
                let (counted, holding) = (counted.clone(), holding.clone());
                tokio::spawn(async move {
                    let Some((head, body)) = received(&mut client).await else {
                        return;
                    };
                    let answer = if head.starts_with("PUT") {
                        let hash = header(&head, "x-sha-256").expect("a hash");
                        let described = json!({
                            "url": format!("{base}/{hash}"), "sha256": hash, "size": body.len(),
                            "type": "application/octet-stream", "uploaded": 1,
                        });
                        blobs.lock().expect("lock").insert(hash, body);
                        (201, described.to_string().into_bytes())
                    } else {
                        *counted.lock().expect("lock") += 1;
                        let hold = holding.lock().expect("lock").clone();
                        if let Some(hold) = hold {
                            hold.notified().await;
                        }
                        let path = head.split_whitespace().nth(1).unwrap_or_default();
                        let key = path
                            .trim_start_matches('/')
                            .split('.')
                            .next()
                            .unwrap_or_default();
                        let blob = blobs.lock().expect("lock").get(key).cloned();
                        blob.map_or((404, Vec::new()), |blob| (200, blob))
                    };
                    let head = format!(
                        "HTTP/1.1 {} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                        answer.0,
                        answer.1.len()
                    );
                    let _ = client.write_all(head.as_bytes()).await;
                    let _ = client.write_all(&answer.1).await;
                });
            }
        });
        Self {
            url,
            downloads,
            held,
            server,
        }
    }

    /// With an account whose groups use it.
    pub(super) async fn kit() -> (Self, Kit) {
        let server = Self::start().await;
        let kit = Kit::with_media_servers(0, vec![server.url.clone()]).await;
        (server, kit)
    }

    pub(crate) fn downloads(&self) -> usize {
        *self.downloads.lock().expect("lock")
    }

    fn hold(&self) -> Arc<Notify> {
        let hold = Arc::new(Notify::new());
        *self.held.lock().expect("lock") = Some(hold.clone());
        hold
    }
}

impl Drop for MediaServer {
    fn drop(&mut self) {
        self.server.abort();
    }
}

fn header(head: &str, name: &str) -> Option<String> {
    head.lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.trim().to_owned())
}

async fn received(client: &mut tokio::net::TcpStream) -> Option<(String, Vec<u8>)> {
    let mut request = Vec::new();
    let mut buffer = [0; 8192];
    let end = loop {
        let read = client
            .read(&mut buffer)
            .await
            .ok()
            .filter(|read| *read > 0)?;
        request.extend_from_slice(&buffer[..read]);
        if let Some(end) = request.windows(4).position(|part| part == b"\r\n\r\n") {
            break end + 4;
        }
    };
    let head = String::from_utf8_lossy(&request[..end]).into_owned();
    let length = header(&head, "content-length").map_or(0, |text| text.parse().expect("a length"));
    while request.len() < end + length {
        let read = client
            .read(&mut buffer)
            .await
            .ok()
            .filter(|read| *read > 0)?;
        request.extend_from_slice(&buffer[..read]);
    }
    Some((head, request[end..].to_vec()))
}

/// More than one piece, and no piece like another.
fn content() -> Vec<u8> {
    (0..1_300_000_u32).map(|n| (n % 249) as u8).collect()
}

fn file(media_type: &str, plaintext: Vec<u8>) -> MediaUploadAttachmentRequest {
    MediaUploadAttachmentRequest {
        file_name: "PRIVATE name.bin".to_owned(),
        media_type: media_type.to_owned(),
        plaintext,
        dim: None,
        thumbhash: None,
    }
}

fn wire<T: serde::Serialize>(answer: Result<T, OpenError>) -> Value {
    match answer {
        Ok(data) => serde_json::to_value(data).expect("serialise"),
        Err(error) => panic!("{}", serde_json::to_value(error).expect("serialise")),
    }
}

/// The place an entry of the history names.
fn target_of(entry: &Value) -> AttachmentLocalTarget {
    serde_json::from_value(json!({
        "messageIdHex": entry["messageIdHex"],
        "sourceMessageIdHex": entry["sourceMessageIdHex"],
        "attachmentIndex": entry["attachment"]["attachmentIndex"],
    }))
    .expect("a target")
}

fn nothing() -> AttachmentLocalTarget {
    AttachmentLocalTarget {
        message_id_hex: "aa".repeat(32),
        source_message_id_hex: "bb".repeat(32),
        attachment_index: 0,
    }
}

async fn until<F: Future<Output = bool>>(passes: impl Fn() -> F) {
    tokio::time::timeout(Duration::from_secs(60), async {
        while !passes().await {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("in time");
}

impl Kit {
    /// Sends attachments as an account, over the media server.
    async fn attach(
        &self,
        account: &str,
        server: &MediaServer,
        files: Vec<MediaUploadAttachmentRequest>,
    ) {
        let lease = self.owner.lease().expect("lease");
        let request = MediaUploadRequest {
            attachments: files,
            caption: None,
            send: false,
            blossom_server: Some(server.url.clone()),
            message_tags: vec![],
        };
        let uploaded = lease.runtime.upload_media(account, &self.group, request);
        let uploaded = uploaded.await.expect("uploaded").attachments;
        let references = uploaded.into_iter().map(|one| one.reference).collect();
        let sent = lease
            .runtime
            .send_media_attachments(account, &self.group, references, None);
        sent.await.expect("sent");
    }

    async fn attach_own(&self, server: &MediaServer, files: Vec<MediaUploadAttachmentRequest>) {
        let account = self.scope.account().account_ref.clone();
        self.attach(&account, server, files).await;
    }

    async fn attachments(&self, limit: u32, cursor: Option<U64Text>) -> Value {
        self.history_in(self.group_hex(), limit, cursor).await
    }

    async fn history_in(&self, group: String, limit: u32, cursor: Option<U64Text>) -> Value {
        let page = attachment_history_page(self.core(), self.id(), group, limit, cursor);
        wire(page.await)
    }

    async fn change_since(&self, version: &Value) -> Value {
        let since = serde_json::from_value(version.clone()).expect("a version");
        let version = attachment_history_version(self.core(), self.id(), self.group_hex(), since);
        wire(version.await)
    }

    async fn assets(&self, targets: Vec<AttachmentLocalTarget>) -> Result<Value, OpenError> {
        attachment_local_assets(
            self.core(),
            self.id(),
            self.group_hex().to_uppercase(),
            targets,
        )
        .await
        .map(|assets| serde_json::to_value(assets).expect("serialise"))
    }

    async fn asset(&self, target: &AttachmentLocalTarget) -> Value {
        wire(self.assets(vec![target.clone()]).await)[0].clone()
    }

    async fn transfer(&self, target: &AttachmentLocalTarget) -> Value {
        let snapshot = attachment_transfer_snapshot(
            self.core(),
            self.id(),
            self.group_hex(),
            vec![target.clone()],
        );
        wire(snapshot.await)["items"][0].clone()
    }

    async fn until_state(&self, target: &AttachmentLocalTarget, state: &str) {
        until(|| async { self.transfer(target).await["state"] == state }).await;
    }

    async fn control(
        &self,
        reference: &str,
        control: AttachmentControl,
    ) -> Result<bool, OpenError> {
        control_attachment(self.core(), self.id(), reference.to_owned(), control).await
    }

    async fn explicit(&self, target: AttachmentLocalTarget) -> Result<Option<String>, OpenError> {
        request_explicit_attachment(self.core(), self.id(), self.group_hex(), target).await
    }

    async fn again(&self, target: AttachmentLocalTarget) -> Result<Option<String>, OpenError> {
        download_attachment_again(self.core(), self.id(), self.group_hex(), target).await
    }

    async fn automatic(&self, target: AttachmentLocalTarget) -> Result<Value, OpenError> {
        request_automatic_attachment(self.core(), self.id(), self.group_hex(), target)
            .await
            .map(|request| serde_json::to_value(request).expect("serialise"))
    }

    async fn handoff(&self, target: AttachmentLocalTarget, name: &str) -> Result<Value, OpenError> {
        open_attachment_handoff(
            self.core(),
            self.id(),
            self.group_hex(),
            target,
            name.to_owned(),
        )
        .await
        .map(|opening| serde_json::to_value(opening).expect("serialise"))
    }

    async fn release(&self, lease: &str) -> Value {
        let released = release_attachment_handoff(self.core(), lease.to_owned());
        wire(released.await)
    }

    fn address(&self, target: &AttachmentLocalTarget, reference: &str, media_type: &str) -> String {
        format!(
            "/{}/{}/{}/{}/{}/{reference}/{media_type}",
            self.id(),
            self.group_hex(),
            target.message_id_hex,
            target.source_message_id_hex,
            target.attachment_index
        )
    }

    /// What the web view gets.
    async fn get(&self, method: Method, path: &str, range: Option<&str>) -> Response<Vec<u8>> {
        let mut request = Request::builder()
            .method(method)
            .uri(format!("attachment://localhost{path}"));
        if let Some(range) = range {
            request = request.header("range", range);
        }
        let request = request.body(Vec::new()).expect("a request");
        let session = self.core.session();
        serve::respond(&request, &self.owner, session).await
    }

    async fn served(&self, path: &str) -> (u16, Vec<u8>) {
        let response = self.get(Method::GET, path, None).await;
        (response.status().as_u16(), response.body().clone())
    }

    /// The core's bridge that grants automatic downloads, as `Core::start` starts it. Answers with how often the core
    /// said that the permission changed.
    pub(super) fn start_policy(&self) -> Arc<Mutex<usize>> {
        let policy = self.core.attachments().clone();
        tokio::spawn(follow(self.owner.clone(), policy.bridge.clone()));
        self.permission_told.clone()
    }

    /// One attachment of each kind that was sent and is kept here, the newest first.
    async fn sent_files(&self, server: &MediaServer) -> Vec<Value> {
        self.attach_own(
            server,
            vec![
                file("image/png", content()),
                file("application/pdf", b"pages".to_vec()),
            ],
        )
        .await;
        let page = self.attachments(10, None).await;
        let entries = page["entries"].as_array().expect("entries").clone();
        assert_eq!(entries.len(), 2);
        for entry in &entries {
            self.until_state(&target_of(entry), "ready").await;
        }
        entries
    }
}

fn header_of(response: &Response<Vec<u8>>, name: &str) -> String {
    let value = response.headers().get(name).expect("the header");
    value.to_str().expect("text").to_owned()
}

#[tokio::test(flavor = "multi_thread")]
async fn bytes_are_served_whole_and_in_ranges() {
    let (server, kit) = MediaServer::kit().await;
    let entries = kit.sent_files(&server).await;
    let image = entries
        .iter()
        .find(|entry| entry["category"] == "image")
        .expect("the image");
    let target = target_of(image);
    let asset = kit.asset(&target).await;
    let bytes = content();
    assert_eq!(asset["byteCount"], bytes.len());
    let reference = asset["reference"].as_str().expect("a reference");
    let path = kit.address(&target, reference, "image/png");

    let whole = kit.get(Method::GET, &path, None).await;
    assert_eq!(whole.status(), 200);
    assert!(*whole.body() == bytes);
    assert_eq!(header_of(&whole, "content-type"), "image/png");
    assert_eq!(header_of(&whole, "accept-ranges"), "bytes");
    assert_eq!(header_of(&whole, "cache-control"), "no-store");
    assert_eq!(header_of(&whole, "access-control-allow-origin"), "*");
    assert_eq!(header_of(&whole, "x-content-type-options"), "nosniff");
    let head = kit.get(Method::HEAD, &path, None).await;
    assert_eq!(header_of(&head, "content-length"), bytes.len().to_string());
    assert!(head.body().is_empty());
    assert_eq!(kit.get(Method::POST, &path, None).await.status(), 405);

    // A player puts the pieces together itself.
    let mut played = Vec::new();
    while played.len() < bytes.len() {
        let range = format!("bytes={}-", played.len());
        let part = kit.get(Method::GET, &path, Some(&range)).await;
        assert_eq!(part.status(), 206);
        assert!(part.body().len() <= 1024 * 1024);
        assert_eq!(
            header_of(&part, "content-range"),
            format!(
                "bytes {}-{}/{}",
                played.len(),
                played.len() + part.body().len() - 1,
                bytes.len()
            )
        );
        played.extend_from_slice(part.body());
    }
    assert!(played == bytes);
    let first = kit.get(Method::GET, &path, Some("bytes=0-1")).await;
    assert_eq!(first.body(), &bytes[..2]);
    let last = kit.get(Method::GET, &path, Some("bytes=-3")).await;
    assert_eq!(last.body(), &bytes[bytes.len() - 3..]);
    let beyond = kit.get(Method::GET, &path, Some("bytes=9000000-")).await;
    assert_eq!(beyond.status(), 416);
    assert_eq!(
        header_of(&beyond, "content-range"),
        format!("bytes */{}", bytes.len())
    );

    // An address never shows another attachment, nor one of another account or of one that is gone.
    let other = target_of(
        entries
            .iter()
            .find(|entry| *entry != image)
            .expect("the other"),
    );
    let pages = kit.asset(&other).await;
    let pages = pages["reference"].as_str().expect("a reference");
    for wrong in [
        kit.address(&target, pages, "image/png"),
        kit.address(&other, reference, "image/png"),
        kit.address(&nothing(), reference, "image/png"),
        path.replacen(&format!("/{}/", kit.id()), "/999/", 1),
        path.replace(&kit.group_hex(), &"ab".repeat(16)),
        "/".to_owned(),
    ] {
        assert_eq!(kit.served(&wrong).await.0, 404, "{wrong}");
    }
    assert_eq!(
        kit.served(&kit.address(&other, pages, "text/html")).await,
        (200, b"pages".to_vec())
    );

    // Nothing is read while the runtime is away, and reading does not bring it back.
    kit.owner.suspend().await;
    assert_eq!(kit.served(&path).await.0, 404);
    assert_eq!(kit.owner.state().phase, RuntimePhase::Suspended);
    kit.owner.resume().await.expect("resume");
    assert_eq!(kit.served(&path).await.0, 200);

    let removed = kit.control(reference, AttachmentControl::Remove).await;
    assert!(removed.expect("removed"));
    assert_eq!(kit.served(&path).await.0, 404);
    let old_scope = kit.address(&other, pages, "image/png");
    assert_eq!(kit.served(&old_scope).await.0, 200);
    kit.core.session().deactivate().await;
    assert_eq!(kit.served(&old_scope).await.0, 404);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_removed_attachment_is_downloaded_again_and_its_transfer_is_followed() {
    let (server, kit) = MediaServer::kit().await;
    let entries = kit.sent_files(&server).await;
    let target = target_of(&entries[0]);
    let (sender, mut messages) = mpsc::unbounded_channel();
    let channel = Sent(sender);
    let opened = open_attachment_transfers(
        kit.core(),
        kit.id(),
        kit.group_hex(),
        vec![target.clone(), nothing(), target.clone()],
        Box::new(channel),
    )
    .await
    .expect("open");
    let first = serde_json::to_value(&opened.snapshot).expect("serialise");
    let states = |snapshot: &Value| {
        let items = snapshot["items"].as_array().expect("items").clone();
        items
            .iter()
            .map(|item| item["state"].as_str().expect("a state").to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(states(&first), ["ready", "unavailable", "ready"]);
    assert_eq!(server.downloads(), 0, "what is sent is kept");

    let reference = first["items"][0]["reference"]
        .as_str()
        .expect("a reference");
    let removed = kit.control(reference, AttachmentControl::Remove).await;
    assert!(removed.expect("removed"));
    let mut next = async || {
        let message = tokio::time::timeout(Duration::from_secs(60), messages.recv())
            .await
            .expect("an update in time")
            .expect("a message");
        assert_eq!(message["type"], "update");
        kit.registry().acknowledge(opened.sub_id.into());
        let now = states(&message["data"]);
        assert_eq!((&now[1], &now[0]), (&"unavailable".to_owned(), &now[2]));
        now[0].clone()
    };
    assert_eq!(next().await, "removed");
    // A tap does not bring back what the user removed. A retry does.
    assert_eq!(kit.explicit(target.clone()).await.expect("an answer"), None);
    let hold = server.hold();
    let again = kit.again(target.clone()).await.expect("an answer");
    assert!(again.is_some());

    while next().await != "ready" {
        hold.notify_one();
    }
    assert_eq!(server.downloads(), 1);
    let again = kit.asset(&target).await;
    assert!(again["reference"].is_string());
    assert!(kit.explicit(target.clone()).await.is_ok());

    // It goes with the runtime.
    kit.owner.suspend().await;
    loop {
        let message = messages.recv().await.expect("a message");
        if message["type"] == "ended" {
            break;
        }
    }
    // What the user asks for brings the runtime back; what only looks does not.
    assert_eq!(code(kit.assets(vec![]).await), "runtimeUnavailable");
    kit.explicit(target).await.expect("an answer");
    assert_eq!(kit.owner.state().phase, RuntimePhase::Running);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_received_attachment_waits_for_the_network_and_comes_by_itself() {
    let (server, mut kit) = MediaServer::kit().await;
    let (peer, group) = kit.invited().await;
    let account = kit.scope.account().account_id_hex.clone();
    let runtime = kit.owner.lease().expect("lease").runtime.clone();
    tokio::time::timeout(Duration::from_secs(30), async {
        use marmot_app::AppError::AccountWorkerBusy;
        while let Err(error) = runtime.accept_group_invite(&account, &group).await {
            assert!(matches!(error, AccountWorkerBusy));
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("accepted in time");
    drop(runtime);
    kit.group = group;
    let applied = kit.start_policy();
    until(|| async { *applied.lock().expect("lock") > 0 }).await;
    kit.attach(
        &peer,
        &server,
        vec![
            file("image/png", b"a picture".to_vec()),
            file("video/mp4", b"a film".to_vec()),
        ],
    )
    .await;
    until(|| async {
        let page = kit.attachments(10, None).await;
        page["entries"].as_array().is_some_and(|all| all.len() == 2)
    })
    .await;
    let page = kit.attachments(10, None).await;
    let of = |category: &str| {
        let entries = page["entries"].as_array().expect("entries");
        target_of(
            entries
                .iter()
                .find(|entry| entry["category"] == category)
                .expect("it"),
        )
    };
    let (image, video) = (of("image"), of("video"));
    assert_eq!(kit.transfer(&image).await["state"], "notRequested");

    // Without a connection nothing is downloaded, however often it is asked for.
    let refused = kit.automatic(image.clone()).await.expect("an answer");
    assert_eq!(refused["newlyQueued"], false);
    assert_eq!(refused["status"]["state"], "policyBlocked");
    assert_eq!(server.downloads(), 0);

    let levels = set_media_auto_download(
        kit.core(),
        kit.id(),
        MediaAutoDownloadType::Video,
        MediaAutoDownloadLevel::Never,
    );
    assert_eq!(wire(levels.await)["video"], "never");
    let before = *applied.lock().expect("lock");
    set_media_connectivity(kit.core(), true)
        .await
        .expect("told");
    until(|| async { *applied.lock().expect("lock") > before }).await;
    let policy = kit.core().attachments().clone();
    until(|| async { policy.bridge.is_reconciled() }).await;

    let asked = kit.automatic(image.clone()).await.expect("an answer");
    assert_eq!(asked["newlyQueued"], true);
    kit.until_state(&image, "ready").await;
    let refused = kit.automatic(video.clone()).await.expect("an answer");
    assert_eq!(refused["newlyQueued"], false, "the user chose never");
    let account = &kit.scope.account().account_id_hex;
    let now = |kind| policy.auto_download.allows_now(account, kind);
    assert!(now(MediaAutoDownloadType::Image));
    assert!(!now(MediaAutoDownloadType::Video));
    let reference = kit.asset(&image).await["reference"].clone();
    let path = kit.address(
        &image,
        reference.as_str().expect("a reference"),
        "image/png",
    );
    assert_eq!(kit.served(&path).await, (200, b"a picture".to_vec()));

    // A tap downloads what is not allowed automatically, and is cancelled for good.
    let hold = server.hold();
    kit.explicit(video.clone())
        .await
        .expect("asked")
        .expect("a reference");
    until(|| async { server.downloads() == 2 }).await;
    let reference = kit.transfer(&video).await["reference"].clone();
    let reference = reference.as_str().expect("a reference").to_owned();
    let cancelled = kit.control(&reference, AttachmentControl::Cancel).await;
    assert!(cancelled.expect("cancelled"));
    kit.until_state(&video, "cancelled").await;
    assert_eq!(
        kit.asset(&video).await,
        json!({ "reference": null, "byteCount": 0 })
    );
    let retried = kit.control(&reference, AttachmentControl::Retry).await;
    assert!(retried.expect("retried"));
    until(|| async {
        hold.notify_one();
        kit.transfer(&video).await["state"] == "ready"
    })
    .await;

    // The connection goes, and with it the permission.
    set_media_connectivity(kit.core(), false)
        .await
        .expect("told");
    until(|| async { policy.bridge.is_reconciled() }).await;
    assert!(!now(MediaAutoDownloadType::Image), "no connection");
    let levels = reset_media_auto_download(kit.core(), kit.id());
    assert_eq!(wire(levels.await)["video"], "wifiOnly");
    let levels = media_auto_download(kit.core(), kit.id());
    assert_eq!(wire(levels.await)["video"], "wifiOnly");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_limits_are_read_and_saved_with_the_permission() {
    let kit = Kit::new(0).await;
    let applied = kit.start_policy();
    until(|| async { *applied.lock().expect("lock") > 0 }).await;
    let policy = || attachment_download_policy(kit.core(), kit.id());
    let set = |policy: AttachmentDownloadPolicy| {
        set_attachment_download_policy(kit.core(), kit.id(), policy)
    };
    let mut limits = policy().await.expect("the limits");
    assert!(limits.automatic);
    limits.automatic = false;
    limits.retained_bytes = 8 * 1024 * 1024 * 1024;
    set(limits.clone()).await.expect("saved");
    let saved = policy().await.expect("the limits");
    assert_eq!(saved.retained_bytes, limits.retained_bytes);
    assert!(saved.automatic, "that is the permission's");
    limits.transfer_limit = 0;
    assert_eq!(code(set(limits).await), "InvalidMediaReference");

    // A runtime that comes back is granted anew.
    let before = *applied.lock().expect("lock");
    kit.owner.suspend().await;
    kit.owner.resume().await.expect("resume");
    until(|| async { *applied.lock().expect("lock") > before }).await;
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_history_is_paged_and_says_what_changed() {
    let (server, kit) = MediaServer::kit().await;
    let empty = kit.attachments(10, None).await;
    assert_eq!(
        (&empty["type"], &empty["entries"], &empty["hasMore"]),
        (&json!("page"), &json!([]), &json!(false))
    );
    kit.attach_own(
        &server,
        vec![
            file("image/png", b"one".to_vec()),
            file("audio/ogg", b"two".to_vec()),
        ],
    )
    .await;
    assert_ne!(
        kit.change_since(&empty["version"]).await["change"],
        "unchanged"
    );
    let target = target_of(&kit.attachments(1, None).await["entries"][0]);
    kit.until_state(&target, "ready").await;
    let first = kit.attachments(1, None).await;
    let baseline = first["version"].clone();
    assert_eq!(first["hasMore"], true);
    let cursor: U64Text = serde_json::from_value(first["nextCursor"].clone()).expect("a cursor");
    let second = kit.attachments(1, Some(cursor)).await;
    assert_eq!(
        (&second["hasMore"], &second["nextCursor"]),
        (&json!(false), &Value::Null)
    );
    let mut seen: Vec<_> = [&first, &second]
        .into_iter()
        .map(|page| {
            let entry = &page["entries"][0];
            assert_eq!(entry["attachment"]["type"], "accepted");
            assert_eq!(entry["role"], "shared");
            assert!(entry["sourceEpoch"].is_string(), "exact as text");
            (
                entry["attachment"]["attachmentIndex"]
                    .as_u64()
                    .expect("a place"),
                entry["category"].as_str().expect("a category").to_owned(),
            )
        })
        .collect();
    seen.sort();
    assert_eq!(seen, [(0, "image".to_owned()), (1, "audio".to_owned())]);

    let unchanged = kit.change_since(&baseline).await;
    assert_eq!(
        (&unchanged["change"], &unchanged["version"]),
        (&json!("unchanged"), &baseline)
    );
    assert_eq!(kit.change_since(&Value::Null).await["change"], Value::Null);
    for limit in [0, 101] {
        assert_eq!(kit.attachments(limit, None).await["type"], "invalidLimit");
    }
    assert_eq!(
        kit.history_in("ab".repeat(16), 1, Some(cursor)).await["type"],
        "cursorMismatch"
    );
    assert_eq!(
        kit.attachments(1, Some(U64Text(99_999))).await["type"],
        "cursorMismatch"
    );
    assert_eq!(
        kit.change_since(&json!("99999")).await["change"],
        "restartRequired"
    );

    tokio::time::sleep(Duration::from_millis(1_100)).await;
    kit.attach_own(&server, vec![file("application/pdf", b"three".to_vec())])
        .await;
    assert_eq!(kit.change_since(&baseline).await["change"], "additions");
    assert_eq!(kit.attachments(1, Some(cursor)).await["type"], "page");
    let message = first["entries"][0]["messageIdHex"].as_str().expect("an id");
    let lease = kit.owner.lease().expect("lease");
    let account = &kit.scope.account().account_ref;
    let deleted = lease.runtime.delete_message(account, &kit.group, message);
    deleted.await.expect("deleted");
    drop(lease);
    assert_eq!(
        kit.change_since(&baseline).await["change"],
        "restartRequired"
    );
    assert_eq!(
        kit.attachments(1, Some(cursor)).await["type"],
        "restartRequired"
    );
    let fresh = kit.attachments(10, None).await;
    assert_eq!(fresh["entries"].as_array().map(Vec::len), Some(1));

    // A message deleted for oneself has no place in the gallery (conversation/withheld.rs).
    let left = fresh["entries"][0]["messageIdHex"].as_str().expect("an id");
    let hidden =
        crate::api::mutations::hide_message(kit.core(), kit.id(), kit.group_hex(), left.to_owned());
    hidden.await.expect("hidden");
    let none = kit.attachments(10, None).await;
    assert_eq!(
        (&none["type"], &none["entries"]),
        (&json!("page"), &json!([]))
    );

    // Cursors and versions mean nothing to the next runtime.
    kit.owner.suspend().await;
    kit.owner.resume().await.expect("resume");
    assert_eq!(
        kit.change_since(&fresh["version"]).await["change"],
        "restartRequired"
    );
    assert_eq!(
        kit.attachments(1, Some(cursor)).await["type"],
        "cursorMismatch"
    );
    let reaction =
        |id: &str| reaction_attachment(kit.core(), kit.id(), kit.group_hex(), id.to_owned());
    assert!(
        reaction(&"aa".repeat(32))
            .await
            .expect("an answer")
            .is_none()
    );
    assert_eq!(code(reaction("aa").await), "InvalidMediaReference");
    kit.owner.shut_down().await;
}

/// What the viewer pages through: pictures and films, oldest first, an album in its order; no GIF, no sound.
#[tokio::test(flavor = "multi_thread")]
async fn the_gallery_has_the_pictures_and_films_oldest_first() {
    let (server, kit) = MediaServer::kit().await;
    let gallery = |around: Option<String>, older: Option<U64Text>| {
        let read =
            crate::api::search::media_gallery(kit.core(), kit.id(), kit.group_hex(), around, older);
        async move { wire(read.await) }
    };
    let empty = gallery(None, None).await;
    assert_eq!(
        (&empty["type"], &empty["entries"], &empty["older"]),
        (&json!("gallery"), &json!([]), &Value::Null)
    );
    kit.attach_own(&server, vec![file("image/png", b"first".to_vec())])
        .await;
    // A second apart: within one, MDK orders by the ids.
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    kit.attach_own(&server, vec![file("image/gif", b"moving".to_vec())])
        .await;
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    kit.attach_own(
        &server,
        vec![
            file("video/mp4", b"film".to_vec()),
            file("audio/ogg", b"sound".to_vec()),
            file("image/jpeg", b"last".to_vec()),
        ],
    )
    .await;

    let newest = gallery(None, None).await;
    let shown: Vec<_> = newest["entries"]
        .as_array()
        .expect("entries")
        .iter()
        .map(|entry| {
            let reference = &entry["attachment"]["reference"];
            (
                reference["mediaType"].as_str().expect("a type").to_owned(),
                entry["attachment"]["attachmentIndex"].clone(),
            )
        })
        .collect();
    assert_eq!(
        shown,
        [
            ("image/png".to_owned(), json!(0)),
            ("video/mp4".to_owned(), json!(0)),
            ("image/jpeg".to_owned(), json!(2)),
        ]
    );
    assert_eq!(newest["older"], Value::Null);
    assert_eq!(newest["checked"], 5, "every attachment looked at");
    let unchanged = kit.change_since(&newest["version"]).await;
    assert_eq!(unchanged["change"], "unchanged");

    // Around the oldest: the same, read through it.
    let first = newest["entries"][0]["messageIdHex"]
        .as_str()
        .expect("an id");
    let around = gallery(Some(first.to_uppercase()), None).await;
    assert_eq!(around["entries"], newest["entries"]);
    let bad = crate::api::search::media_gallery(
        kit.core(),
        kit.id(),
        kit.group_hex(),
        Some("ab".to_owned()),
        None,
    );
    assert_eq!(code(bad.await), "InvalidHex");
    assert_eq!(gallery(None, Some(U64Text(99_999))).await["type"], "stale");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn pictures_of_custom_emoji_are_told_apart_and_found_by_their_reaction() {
    let (server, kit) = MediaServer::kit().await;
    kit.attach_own(&server, vec![file("image/png", b"shared".to_vec())])
        .await;
    // Older than the emoji by a second: within one, MDK orders by the ids.
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    kit.send("hello").await;
    let (_, _, screen) = kit.open_live(latest(), 50).await;
    let target = screen.order().last().expect("a message").clone();
    let lease = kit.owner.lease().expect("lease");
    let account = &kit.scope.account().account_ref;
    let mut references = Vec::new();
    for bytes in [b"wave", b"grin"] {
        let request = MediaUploadRequest {
            attachments: vec![file("image/png", bytes.to_vec())],
            caption: None,
            send: false,
            blossom_server: Some(server.url.clone()),
            message_tags: vec![],
        };
        let uploaded = lease
            .runtime
            .upload_media(account, &kit.group, request)
            .await
            .expect("uploaded");
        references.push(uploaded.attachments[0].reference.clone());
    }
    let emoji = |name: &str, reference: &marmot_app::MediaAttachmentReference| {
        let locator = reference.locators[0].value.clone();
        vec![vec!["emoji".to_owned(), name.to_owned(), locator]]
    };
    let reacted = lease
        .runtime
        .react_with_media(
            account,
            &kit.group,
            &target,
            ":wave:",
            emoji("wave", &references[0]),
            vec![references[0].clone()],
        )
        .await
        .expect("reacted");
    lease
        .runtime
        .send_tagged_media(
            account,
            &kit.group,
            vec![references[1].clone()],
            Some(":grin:".to_owned()),
            emoji("grin", &references[1]),
        )
        .await
        .expect("sent");
    drop(lease);
    let picture = reaction_attachment(
        kit.core(),
        kit.id(),
        kit.group_hex(),
        reacted.message_ids[0].to_uppercase(),
    );
    let picture = wire(picture.await);
    assert_eq!(picture["role"], "inlineEmoji");
    assert_eq!(picture["category"], "image");
    assert_eq!(picture["messageIdHex"], reacted.message_ids[0]);
    kit.until_state(&target_of(&picture), "ready").await;

    // The pages have no custom emoji: those of the two newest messages are read past.
    let page = kit.attachments(1, None).await;
    let entries = page["entries"].as_array().expect("entries");
    assert_eq!(entries.len(), 1, "{page}");
    assert_eq!(entries[0]["role"], "shared");
    assert_eq!(entries[0]["category"], "image");
    assert_eq!(page["hasMore"], false);

    // 21 pages are read at most: after 22 of them the answer is empty, and the next one goes on.
    let lease = kit.owner.lease().expect("lease");
    for index in 0..20_u8 {
        let request = MediaUploadRequest {
            attachments: vec![file("image/png", vec![index])],
            caption: None,
            send: false,
            blossom_server: Some(server.url.clone()),
            message_tags: vec![],
        };
        let uploaded = lease.runtime.upload_media(account, &kit.group, request);
        let reference = uploaded.await.expect("uploaded").attachments[0]
            .reference
            .clone();
        let sent = lease.runtime.send_tagged_media(
            account,
            &kit.group,
            vec![reference.clone()],
            Some(":grin:".to_owned()),
            emoji("grin", &reference),
        );
        sent.await.expect("sent");
    }
    drop(lease);
    let empty = kit.attachments(1, None).await;
    assert_eq!(empty["entries"], json!([]), "{empty}");
    assert_eq!(empty["hasMore"], true);
    let cursor: U64Text = serde_json::from_value(empty["nextCursor"].clone()).expect("a cursor");
    let next = kit.attachments(1, Some(cursor)).await;
    assert_eq!(next["entries"][0]["role"], "shared", "{next}");
    kit.owner.shut_down().await;
}

#[cfg(not(windows))] // MDK lends no copies there.
#[tokio::test(flavor = "multi_thread")]
async fn a_copy_is_lent_released_and_taken_back_when_the_account_goes() {
    let (server, kit) = MediaServer::kit().await;
    let entries = kit.sent_files(&server).await;
    let target = target_of(&entries[0]);
    let held = kit.asset(&target).await;
    let held_bytes = held["byteCount"].as_u64().expect("a length");
    assert_eq!(
        kit.handoff(nothing(), "none").await.expect("an answer"),
        json!({ "type": "notHeld" })
    );
    assert_eq!(code(kit.handoff(target.clone(), "").await), "Runtime");

    let opened = kit.handoff(target.clone(), "a").await.expect("opened");
    assert_eq!(opened["type"], "opened");
    let handoff = &opened["handoff"];
    assert_eq!(handoff["fileName"], "PRIVATE name.bin");
    assert_eq!(handoff["byteCount"], held_bytes);
    let lease = handoff["lease"].as_str().expect("a lease");
    // The page is not told where the copy is (#934); the back end finds it by the lease.
    assert!(handoff.get("path").is_none(), "{handoff}");
    let lent = |lease: &str| {
        let copy = kit.scope.attachments().handoffs.lent(lease).expect("lent");
        std::path::PathBuf::from(copy.path)
    };
    let path = lent(lease);
    let copied = std::fs::metadata(&path).expect("the copy").len();
    assert_eq!(copied, held_bytes);
    let progress = attachment_handoff_progress(kit.core(), kit.id(), "a".to_owned());
    assert_eq!(wire(progress.await), Value::Null, "it is made");
    let cancel = |name: &str| cancel_attachment_handoff(kit.core(), kit.id(), name.to_owned());
    cancel("a").await.expect("no error");

    // The runtime that gave the lease need not be the one that takes it.
    kit.owner.suspend().await;
    assert!(path.exists(), "a share sheet can be open meanwhile");
    kit.owner.resume().await.expect("resume");
    assert_eq!(kit.release(lease).await, "released");
    assert!(!path.exists());
    assert_eq!(kit.release(lease).await, "released", "again is no error");
    assert_eq!(kit.release("not a lease").await, "rejected");

    let left = kit.handoff(target.clone(), "b").await.expect("opened");
    let left = lent(left["handoff"]["lease"].as_str().expect("a lease"));
    assert!(left.exists());
    kit.core.session().deactivate().await;
    until(|| async { !left.exists() }).await;
    assert_eq!(code(kit.handoff(target, "c").await), "scopeClosed");
    kit.owner.shut_down().await;
}

/// A phone that could not make a file unreadable while it is locked, and the file it was asked about.
#[derive(Default)]
struct Unprotecting(Mutex<Option<std::path::PathBuf>>);

#[async_trait::async_trait]
impl crate::ports::Platform for Unprotecting {
    fn phone_system(&self) -> Option<crate::ports::platform::PhoneSystem> {
        Some(crate::ports::platform::PhoneSystem::Ios)
    }

    async fn set_appearance(&self, _: crate::ports::platform::Appearance) -> bool {
        false
    }

    async fn camera_access(&self) -> crate::ports::platform::CameraAccess {
        crate::ports::platform::CameraAccess::NotDetermined
    }

    async fn open_app_settings(&self) -> bool {
        false
    }

    fn take_opened_link(&self) -> Option<String> {
        None
    }

    fn protect_file(&self, path: &std::path::Path) -> bool {
        assert!(path.exists(), "the copy is there when the system is asked");
        *self.0.lock().expect("lock") = Some(path.to_owned());
        false
    }
}

/// A computer's "Save" (docs/desktop.md): the copy comes from the attachment server, as the web view's does.
#[tokio::test(flavor = "multi_thread")]
async fn a_computer_saves_an_attachment_where_downloads_go_and_never_over_a_file_there() {
    use crate::{
        api::desktop::{SaveOutcome, save_attachment, set_always_ask_where_to_save},
        ports::desktop::testing::Scripted,
    };

    let (server, kit) = MediaServer::kit().await;
    let entries = kit.sent_files(&server).await;
    let image = entries
        .iter()
        .find(|entry| entry["category"] == "image")
        .expect("the image");
    let target = target_of(image);
    let asset = kit.asset(&target).await;
    let reference = asset["reference"].as_str().expect("a reference");
    // The same account in a core of a computer, whose panels answer as the test says.
    let downloads = tempfile::tempdir().expect("folder");
    let shell = Arc::new(Scripted {
        downloads: Some(downloads.path().to_owned()),
        file: Some("as chosen.png".into()),
        ..Scripted::default()
    });
    let core = Core::builder(
        kit.owner.clone(),
        crate::api::chats::command_tests::about(),
        Arc::new(|_: crate::ports::CoreEvent| {}),
    )
    .desktop_shell(shell.clone())
    .build();
    let session = core.session();
    let account = kit.scope.account().clone();
    let scope = session.activate(session.request(), account).await;
    let id = scope.expect("activate").id().wire();
    let url = format!(
        "attachment://localhost/{}/{}/{}/{}/{}/{reference}/image/png",
        id.0,
        kit.group_hex(),
        target.message_id_hex,
        target.source_message_id_hex,
        target.attachment_index
    );
    let save = || {
        save_attachment(
            &core,
            url.clone(),
            "../Holiday.png".to_owned(),
            "image/png".to_owned(),
            "Folder".to_owned(),
        )
    };
    let saved = |outcome: Result<SaveOutcome, crate::api::desktop::DesktopError>| match outcome
        .expect("saved")
    {
        SaveOutcome::Saved { file_name } => file_name,
        SaveOutcome::Cancelled => panic!("cancelled"),
    };

    // Into the download folder, under the name without its folders; a second time under a name no file there has.
    assert_eq!(saved(save().await), "Holiday.png");
    assert_eq!(saved(save().await), "Holiday 2.png");
    for name in ["Holiday.png", "Holiday 2.png"] {
        assert!(std::fs::read(downloads.path().join(name)).expect("read") == content());
    }
    assert!(shell.take_asked().is_empty(), "no panel");

    // Asked where every download goes: the save panel offers the name there, and what it answers is written, over a
    // file of that name, which the panel asked about.
    set_always_ask_where_to_save(&core, true).expect("kept");
    std::fs::write(downloads.path().join("as chosen.png"), b"older").expect("file");
    shell.take_asked();
    assert_eq!(saved(save().await), "as chosen.png");
    assert_eq!(
        shell.take_asked(),
        [format!(
            "save panel Holiday.png in {}",
            downloads.path().display()
        )]
    );
    assert!(std::fs::read(downloads.path().join("as chosen.png")).expect("read") == content());
    assert_eq!(
        std::fs::read_dir(downloads.path()).expect("list").count(),
        3,
        "nothing staged is left"
    );
    kit.owner.shut_down().await;
}

#[cfg(not(windows))] // MDK lends no copies there.
#[tokio::test(flavor = "multi_thread")]
async fn a_copy_the_system_cannot_protect_is_taken_back_and_not_lent() {
    let (server, kit) = MediaServer::kit().await;
    let entries = kit.sent_files(&server).await;
    let target = target_of(&entries[0]);
    // The same account in a core whose system protects nothing.
    let system = Arc::new(Unprotecting::default());
    let core = Core::builder(
        kit.owner.clone(),
        crate::api::chats::command_tests::about(),
        Arc::new(|_: crate::ports::CoreEvent| {}),
    )
    .platform(system.clone())
    .build();
    let session = core.session();
    let account = kit.scope.account().clone();
    let scope = session.activate(session.request(), account).await;
    let scope = scope.expect("activate");
    let id = scope.id().wire();

    let opening = open_attachment_handoff(&core, id, kit.group_hex(), target, "a".to_owned());
    assert_eq!(code(opening.await), "Io");
    let copy = system.0.lock().expect("lock").clone().expect("asked");
    assert!(!copy.exists(), "{}", copy.display());
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_attached_gif_plays_when_the_core_read_that_it_moves() {
    use pc_media::gif::sample;
    let (server, kit) = MediaServer::kit().await;
    // One that moves, a GIF of one picture, and a text that says it is a GIF.
    let files = [sample(64, 36, 4), sample(16, 16, 1), b"no GIF".to_vec()];
    let moving = files[0].len();
    for bytes in files {
        kit.attach_own(&server, vec![file("image/gif", bytes)])
            .await;
    }
    let page = kit.attachments(10, None).await;
    let entries = page["entries"].as_array().expect("entries").clone();
    assert_eq!(entries.len(), 3);
    for entry in &entries {
        let target = target_of(entry);
        kit.until_state(&target, "ready").await;
        let asset = kit.asset(&target).await;
        let reference = asset["reference"].as_str().expect("a reference").to_owned();
        let asked = |reference: String| {
            attached_gif_plays(
                kit.core(),
                kit.id(),
                kit.group_hex(),
                target.clone(),
                reference,
            )
        };
        let plays = asset["byteCount"] == moving;
        assert_eq!(asked(reference).await, Ok(plays), "{asset}");
        // What is kept under another name is not read.
        assert_eq!(asked("1:00:00".to_owned()).await, Ok(false));
    }
    assert_eq!(
        attached_gif_plays(
            kit.core(),
            kit.id(),
            kit.group_hex(),
            nothing(),
            String::new()
        )
        .await,
        Ok(false),
        "nothing is kept"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shared_text_and_a_contact_are_read_by_the_core() {
    use crate::media::read::DocumentFormat::{Contact, Text};
    let (server, kit) = MediaServer::kit().await;
    let card = "BEGIN:VCARD\nFN:Ella\u{202e} Stone\nTEL:+45 1\nEND:VCARD";
    kit.attach_own(&server, vec![file("text/vcard", card.into())])
        .await;
    let page = kit.attachments(10, None).await;
    let target = target_of(&page["entries"][0]);
    kit.until_state(&target, "ready").await;
    let asset = kit.asset(&target).await;
    let reference = asset["reference"].as_str().expect("a reference");
    let read = |reference: &str, format| {
        let preview = document_preview(
            kit.core(),
            kit.id(),
            kit.group_hex(),
            target.clone(),
            reference.to_owned(),
            format,
        );
        async { serde_json::to_value(preview.await.expect("an answer")).expect("json") }
    };
    assert_eq!(
        read(reference, Contact).await,
        json!({ "format": "contact", "contact": { "name": "Ella Stone", "emails": [], "phones": ["+45 1"] } })
    );
    // As a text it is all there, without what turns it around.
    assert_eq!(
        read(reference, Text).await["text"],
        "BEGIN:VCARD\nFN:Ella Stone\nTEL:+45 1\nEND:VCARD"
    );
    assert_eq!(read("1:00:00", Contact).await, Value::Null, "another name");
}

#[tokio::test(flavor = "multi_thread")]
async fn bad_calls_are_refused_and_nothing_reaches_another_account() {
    let kit = Kit::new(0).await;
    let absent = kit.assets(vec![nothing(); 64]).await.expect("an answer");
    assert_eq!(absent.as_array().map(Vec::len), Some(64));
    assert_eq!(absent[0], json!({ "reference": null, "byteCount": 0 }));
    assert_eq!(
        code(kit.assets(vec![nothing(); 65]).await),
        "InvalidMediaReference"
    );
    let mut bad = nothing();
    bad.message_id_hex = "zz".to_owned();
    assert_eq!(
        code(kit.assets(vec![bad.clone()]).await),
        "InvalidMediaReference"
    );
    assert_eq!(
        code(kit.explicit(bad.clone()).await),
        "InvalidMediaReference"
    );
    assert_eq!(code(kit.again(bad).await), "InvalidMediaReference");
    assert_eq!(kit.explicit(nothing()).await.expect("an answer"), None);
    assert_eq!(kit.again(nothing()).await.expect("an answer"), None);
    assert_eq!(
        code(kit.control("bad", AttachmentControl::Retry).await),
        "Runtime"
    );
    let absent = format!("1:{}:{}", "00".repeat(16), "00".repeat(16));
    let retried = kit.control(&absent, AttachmentControl::Retry).await;
    assert!(!retried.expect("an answer"), "out of date");
    let unavailable = kit.automatic(nothing()).await.expect("an answer");
    assert_eq!(unavailable["status"]["state"], "unavailable");
    let bad_group = attachment_history_page(kit.core(), kit.id(), String::new(), 1, None);
    assert_eq!(code(bad_group.await), "InvalidHex");

    kit.start_policy();
    kit.core.session().deactivate().await;
    let page = attachment_history_page(kit.core(), kit.id(), kit.group_hex(), 1, None);
    let version = attachment_history_version(kit.core(), kit.id(), kit.group_hex(), None);
    for refused in [
        code(kit.assets(vec![]).await),
        code(kit.explicit(nothing()).await),
        code(kit.again(nothing()).await),
        code(kit.automatic(nothing()).await),
        code(kit.control(&absent, AttachmentControl::Remove).await),
        code(page.await),
        code(version.await),
        code(media_auto_download(kit.core(), kit.id()).await),
        code(attachment_download_policy(kit.core(), kit.id()).await),
        code(attachment_handoff_progress(kit.core(), kit.id(), "a".into()).await),
    ] {
        assert_eq!(refused, "scopeClosed");
    }
    kit.owner.shut_down().await;
}
