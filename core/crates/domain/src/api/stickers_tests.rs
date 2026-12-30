// SPDX-License-Identifier: AGPL-3.0-only
// Partly after White Noise's MDK v0.19.0: crates/marmot-app/tests/stickers.rs and src/emoji_sets/tests.rs
//! Sticker packs and emoji sets over a real runtime, with a relay and a server of pictures in this process.

use std::sync::atomic::{AtomicUsize, Ordering};

use base64::{Engine, engine::general_purpose::STANDARD};
use nostr::prelude::{EventBuilder, FinalizeEvent, Keys, Kind, Tag};
use sonar_stickers::{PackAddress, Sticker, StickerPack, build_pack_tags};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::Notify,
    task::JoinHandle,
};

use super::*;
use crate::{
    api::{
        emoji::*,
        media_read::{
            MediaAutoDownloadLevel, MediaAutoDownloadType, set_media_auto_download,
            set_media_connectivity,
        },
        stickers::*,
    },
    chats::list::StickerRef,
    runtime::RuntimePhase,
    stickers::pictures,
};

/// One pixel.
const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/// Serves the picture, and counts who asks. `/held` waits until it is released.
struct Pictures {
    url: String,
    asked: Arc<AtomicUsize>,
    release: Arc<Notify>,
    server: JoinHandle<()>,
}

impl Pictures {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("an address"));
        let asked = Arc::new(AtomicUsize::new(0));
        let release = Arc::new(Notify::new());
        let (counted, released) = (asked.clone(), release.clone());
        let server = tokio::spawn(async move {
            while let Ok((mut client, _)) = listener.accept().await {
                let (counted, released) = (counted.clone(), released.clone());
                tokio::spawn(async move {
                    let mut request = [0; 4096];
                    let read = client.read(&mut request).await.unwrap_or(0);
                    counted.fetch_add(1, Ordering::SeqCst);
                    let request = String::from_utf8_lossy(&request[..read]).into_owned();
                    if request.contains("/held") {
                        released.notified().await;
                    }
                    let (kind, body) = if request.contains("/page") {
                        ("text/html", b"<html></html>".to_vec())
                    } else {
                        ("image/png", STANDARD.decode(PNG).expect("base64"))
                    };
                    let head = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = client.write_all(head.as_bytes()).await;
                    let _ = client.write_all(&body).await;
                });
            }
        });
        Self {
            url,
            asked,
            release,
            server,
        }
    }

    fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }
}

impl Drop for Pictures {
    fn drop(&mut self) {
        self.server.abort();
    }
}

fn tag(values: &[&str]) -> Tag {
    Tag::parse(values.iter().map(|value| (*value).to_owned())).expect("a tag")
}

impl Kit {
    /// Puts an event of somebody else on the relay. Answers its id.
    async fn publish(&self, keys: &Keys, kind: u16, tags: Vec<Tag>) -> String {
        let event = EventBuilder::new(Kind::Custom(kind), "")
            .tags(tags)
            .finalize(keys)
            .expect("sign");
        let client = nostr_sdk::prelude::Client::builder().build();
        client
            .add_relay(self._relay.url())
            .await
            .expect("a relay address");
        client.connect().await;
        client.send_event(&event).await.expect("publish");
        client.shutdown().await;
        event.id.to_hex()
    }

    async fn publish_set(&self, keys: &Keys, title: &str, emoji: &[(&str, String)]) -> String {
        let mut tags = vec![tag(&["d", "blobs"]), tag(&["title", title])];
        tags.extend(emoji.iter().map(|(name, url)| tag(&["emoji", name, url])));
        self.publish(keys, 30030, tags).await
    }

    async fn sets(&self, installed: bool, search: Option<&str>) -> Result<Value, OpenError> {
        emoji_sets(
            self.core(),
            self.id(),
            installed,
            search.map(str::to_owned),
            None,
        )
        .await
        .map(|sets| serde_json::to_value(sets).expect("serialise"))
    }

    async fn install_set(&self, set: &str, version: &str) -> Result<Value, OpenError> {
        install_emoji_set(self.core(), self.id(), set.to_owned(), version.to_owned())
            .await
            .map(|result| serde_json::to_value(result).expect("serialise"))
    }

    async fn preview(&self, set: &str, version: &str, name: &str) -> Result<Value, OpenError> {
        fetch_emoji_set_asset(
            self.core(),
            self.id(),
            set.to_owned(),
            version.to_owned(),
            name.to_owned(),
        )
        .await
        .map(|asset| serde_json::to_value(asset).expect("serialise"))
    }

    async fn cover(&self, set: &str, version: &str) -> Result<Value, OpenError> {
        fetch_emoji_set_cover(self.core(), self.id(), set.to_owned(), version.to_owned())
            .await
            .map(|asset| serde_json::to_value(asset).expect("serialise"))
    }

    /// Follows the library of an account's scope.
    async fn open_library_in(&self, scope: U64Text) -> Result<(Value, Messages), OpenError> {
        let (sender, updates) = mpsc::unbounded_channel();
        let opened = open_library(self.core(), scope, Box::new(Sent(sender))).await?;
        let snapshot = serde_json::to_value(&opened.snapshot).expect("serialise");
        Ok((snapshot, updates))
    }

    async fn open_library(&self) -> (Value, Messages) {
        self.open_library_in(self.id()).await.expect("opened")
    }

    /// The library's next update, answered as the front end does.
    async fn library_update(&self, updates: &mut Messages) -> Value {
        let message = tokio::time::timeout(Duration::from_secs(60), updates.recv())
            .await
            .expect("an update in time")
            .expect("a message");
        assert_eq!(message["type"], "update", "{message}");
        let sub_id: U64Text = serde_json::from_value(message["subId"].clone()).expect("an id");
        self.registry().acknowledge(sub_id.into());
        message["data"].clone()
    }

    /// Follows the library until `wanted` holds.
    async fn library_until(
        &self,
        updates: &mut Messages,
        wanted: impl Fn(&Value) -> bool,
    ) -> Value {
        loop {
            let library = self.library_update(updates).await;
            if wanted(&library) {
                return library;
            }
        }
    }

    /// Puts a pack of one sticker on the relay. Answers its coordinate.
    async fn publish_pack(&self, keys: &Keys, identifier: &str) -> String {
        let address = PackAddress::new(keys.public_key().to_hex(), identifier.to_owned());
        let sticker = Sticker::new(
            "wave".to_owned(),
            format!("https://stickers.example/{}.png", "11".repeat(32)),
            "11".repeat(32),
            "image/png".to_owned(),
            Some(1),
            Some(1),
            None,
            None,
        );
        let pack = StickerPack::new(
            address.expect("an address"),
            identifier.to_owned(),
            None,
            None,
            vec![sticker.expect("a sticker")],
            None,
        )
        .expect("a pack");
        let tags = build_pack_tags(&pack).into_iter().map(|tag| {
            let values: Vec<String> =
                serde_json::from_value(serde_json::to_value(tag).expect("serialise"))
                    .expect("values");
            Tag::parse(values).expect("a tag")
        });
        self.publish(keys, 30031, tags.collect()).await;
        pack.address.coordinate()
    }

    async fn packs(&self, installed: bool, search: Option<&str>) -> Result<Value, OpenError> {
        sticker_packs(
            self.core(),
            self.id(),
            installed,
            search.map(str::to_owned),
            None,
        )
        .await
        .map(|packs| serde_json::to_value(packs).expect("serialise"))
    }

    async fn send_a_sticker(
        &self,
        sticker: &StickerRef,
        reply_to: Option<String>,
    ) -> Result<String, OpenError> {
        send_sticker(
            self.core(),
            self.id(),
            self.group_hex(),
            sticker.clone(),
            reply_to,
        )
        .await
        .map(|summary| summary.message_ids[0].clone())
    }

    /// What the web view gets at the picture's address.
    fn shown(&self, scope: U64Text, picture: &Value) -> (u16, Vec<u8>) {
        let picture = picture.as_str().expect("a picture");
        let session = self.core.session();
        let response = pictures::respond(&format!("/{scope}/{picture}"), Some(session));
        (response.status().as_u16(), response.body().clone())
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_emoji_set_is_found_installed_and_removed() {
    let kit = Kit::new(0).await;
    let server = Pictures::start().await;
    let author = Keys::generate();
    let at = |path: &str| format!("{}/{path}", server.url);
    let emoji = [
        ("wave", at("a.png")),
        ("page", at("page")),
        ("bad code", at("b.png")),
    ];
    let version = kit.publish_set(&author, "Blob cats", &emoji).await;
    let set = format!("30030:{}:blobs", author.public_key().to_hex());

    let missing = emoji_set(kit.core(), kit.id(), set.clone()).await;
    assert!(missing.expect("an answer").is_none());
    assert_eq!(
        code(kit.install_set(&set, &version).await),
        "EmojiSetNotFound"
    );
    let synced = sync_emoji_sets(kit.core(), kit.id(), String::new(), false).await;
    assert_eq!(synced.expect("synced").expect("read").discovered, 1);
    let all = kit.sets(false, Some("blob")).await.expect("the sets");
    assert_eq!(all[0]["coordinate"], set);
    assert_eq!(all[0]["eventIdHex"], version);
    assert_eq!(all[0]["title"], "Blob cats");
    assert_eq!(all[0]["emoji"].as_array().map(Vec::len), Some(2));
    assert_eq!(all[0]["skippedCount"], 1);
    assert_eq!(all[0]["skipped"][0]["reason"], "invalidShortcode");
    assert_eq!(all[0]["installed"], Value::Null);
    let other = kit.sets(false, Some("nothing")).await.expect("an answer");
    assert_eq!(other, json!([]));
    assert_eq!(kit.sets(true, None).await.expect("none"), json!([]));
    assert_eq!(server.asked(), 0, "reading sets loads no picture");

    let preview = kit.preview(&set, &version, "wave").await.expect("fetched");
    assert_eq!(preview["shortcode"], "wave");
    assert_eq!(
        (&preview["width"], &preview["mime"]),
        (&json!(1), &json!("image/png"))
    );
    let (status, bytes) = kit.shown(kit.id(), &preview["pictureId"]);
    assert_eq!(
        (status, bytes),
        (200, STANDARD.decode(PNG).expect("base64"))
    );
    let asked = server.asked();
    let changed = kit.preview(&set, &"00".repeat(32), "wave").await;
    assert_eq!(code(changed), "EmojiSetChanged");
    let refused = kit.install_set(&set, &"00".repeat(32)).await;
    assert_eq!(code(refused), "EmojiSetChanged");
    assert_eq!(
        server.asked(),
        asked,
        "nothing is loaded for another version"
    );
    assert_eq!(
        code(kit.preview(&set, &version, "unknown").await),
        "EmojiSetNotFound"
    );
    assert_eq!(
        code(kit.preview(&set, &version, "page").await),
        "EmojiImageUnsupported"
    );
    assert_eq!(code(kit.cover(&set, &version).await), "EmojiSetNotFound");

    let installed = kit.install_set(&set, &version).await;
    let installed = installed.expect("installed");
    assert_eq!(installed["installedCount"], 1);
    let reasons: Vec<_> = installed["skipped"]
        .as_array()
        .expect("skips")
        .iter()
        .map(|skip| skip["reason"].clone())
        .collect();
    assert_eq!(reasons, ["invalidShortcode", "unsupportedImage"]);
    assert_eq!(installed["set"]["installed"]["emojiCount"], 1);
    assert_eq!(installed["set"]["installed"]["updateAvailable"], false);

    let asked = server.asked();
    let (library, _) = kit.open_library().await;
    let picker = &library["installedEmoji"];
    assert_eq!(picker[0]["shortcode"], "wave");
    assert_eq!(picker[0]["setTitle"], "Blob cats");
    assert_eq!(picker[0]["shortcodeCollision"], false);
    let read = read_installed_custom_emoji(kit.core(), kit.id(), set.clone(), "wave".to_owned());
    let read = serde_json::to_value(read.await.expect("read")).expect("serialise");
    assert_eq!(read["pictureId"], picker[0]["sha256"]);
    assert_eq!(kit.shown(kit.id(), &read["pictureId"]).0, 200);
    assert_eq!(
        server.asked(),
        asked,
        "installed ones never touch the network"
    );

    let removed = uninstall_emoji_set(kit.core(), kit.id(), set.clone());
    assert!(removed.await.expect("removed"));
    let again = uninstall_emoji_set(kit.core(), kit.id(), set.clone());
    assert!(!again.await.expect("an answer"));
    let gone = read_installed_custom_emoji(kit.core(), kit.id(), set, "wave".to_owned());
    assert_eq!(code(gone.await), "EmojiSetNotFound");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_install_says_how_far_it_is_and_is_cancelled() {
    let kit = Kit::new(0).await;
    let server = Pictures::start().await;
    let author = Keys::generate();
    let held = [("held", format!("{}/held", server.url))];
    let version = kit.publish_set(&author, "Held", &held).await;
    let set = format!("30030:{}:blobs", author.public_key().to_hex());
    let fetched = fetch_emoji_set(kit.core(), kit.id(), set.clone());
    assert_eq!(fetched.await.expect("fetched").event_id_hex, version);

    let (opened, mut updates) = kit.open_library().await;
    assert_eq!(opened["installs"], json!([]));
    let cancel = || cancel_emoji_set_install(kit.core(), kit.id(), set.clone());
    cancel().await.expect("no error");
    let (answer, ()) = tokio::join!(kit.install_set(&set, &version), async {
        let mut now = kit.library_update(&mut updates).await;
        while now["installs"][0]["progress"]["totalEmoji"] != 1 {
            now = kit.library_update(&mut updates).await;
        }
        assert_eq!(now["installs"][0]["coordinate"], set);
        assert_eq!(now["installs"][0]["progress"]["completedEmoji"], 0);
        // The set is being installed, so a second install does not start.
        assert_eq!(code(kit.install_set(&set, &version).await), "Runtime");
        cancel().await.expect("cancelled");
    });
    assert_eq!(code(answer), "EmojiSetInstallCancelled");
    let mut now = kit.library_update(&mut updates).await;
    while now["installs"] != json!([]) {
        now = kit.library_update(&mut updates).await;
    }
    assert_eq!(now["sets"], json!([]));
    assert_eq!(kit.sets(true, None).await.expect("none"), json!([]));

    // The account's scope takes its installs with it, and they do not keep the runtime from being suspended.
    let before = server.asked();
    let (answer, ()) = tokio::join!(kit.install_set(&set, &version), async {
        while server.asked() == before {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        kit.core.session().deactivate().await;
    });
    assert_eq!(code(answer), "EmojiSetInstallCancelled");
    server.release.notify_waiters();
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_library_follows_what_is_installed_and_what_loads_by_itself() {
    let kit = Kit::new(0).await;
    let author = Keys::generate();
    let pack = kit.publish_pack(&author, "cats").await;
    let wave = [("wave", "https://emoji.example/wave.png".to_owned())];
    kit.publish_set(&author, "Blobs", &wave).await;

    let (opened, mut updates) = kit.open_library().await;
    assert_eq!(
        opened,
        json!({ "packs": [], "syncingPacks": false, "sets": [], "installedEmoji": [], "installs": [],
            "automaticPacks": [] })
    );

    // The relays are read once a session, unless asked again; who asks meanwhile waits.
    let sync = |force| sync_sticker_packs(kit.core(), kit.id(), force);
    let (first, second) = tokio::join!(sync(false), sync(false));
    assert_eq!(first.expect("synced").map(|read| read.discovered), Some(1));
    assert_eq!(second.expect("waited"), None);
    assert!(sync(true).await.expect("synced again").is_some());

    let installed = install_sticker_pack(kit.core(), kit.id(), pack.clone());
    installed.await.expect("installed");
    let now = kit
        .library_until(&mut updates, |now| now["packs"] != json!([]))
        .await;
    assert_eq!(now["packs"][0]["coordinate"], pack);
    assert_eq!(now["automaticPacks"], json!([]), "without a connection");

    // Its stickers load by themselves while pictures do.
    kit.start_policy();
    set_media_connectivity(kit.core(), true)
        .await
        .expect("told");
    let now = kit
        .library_until(&mut updates, |now| now["automaticPacks"] != json!([]))
        .await;
    assert_eq!(now["automaticPacks"], json!([pack]));
    let never = set_media_auto_download(
        kit.core(),
        kit.id(),
        MediaAutoDownloadType::Image,
        MediaAutoDownloadLevel::Never,
    );
    never.await.expect("set");
    kit.library_until(&mut updates, |now| now["automaticPacks"] == json!([]))
        .await;

    // An author's sets are read whenever they are searched for; the newest once.
    let sets =
        |search: &str, force| sync_emoji_sets(kit.core(), kit.id(), search.to_owned(), force);
    let npub = nostr::prelude::ToBech32::to_bech32(&author.public_key()).expect("an npub");
    for search in [npub.as_str(), &author.public_key().to_hex(), &npub] {
        assert!(
            sets(search, false).await.expect("read").is_some(),
            "{search}"
        );
    }
    assert!(sets("blob", false).await.expect("read").is_some());
    assert!(sets("blob", false).await.expect("an answer").is_none());
    assert!(sets("", true).await.expect("read").is_some());

    uninstall_sticker_pack(kit.core(), kit.id(), pack)
        .await
        .expect("removed");
    let now = kit
        .library_until(&mut updates, |now| now["packs"] == json!([]))
        .await;
    assert_eq!(now["syncingPacks"], false);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_accounts_own_list_suggests_sets() {
    let kit = Kit::new(0).await;
    let list = user_emoji_list(kit.core(), kit.id());
    let list = serde_json::to_value(list.await.expect("read")).expect("serialise");
    assert_eq!(list["eventIdHex"], Value::Null);
    assert_eq!(list["ownEmoji"], Value::Null);
    assert_eq!(
        (&list["sets"], &list["missingSetCoordinates"]),
        (&json!([]), &json!([]))
    );
    for bad in ["", "nothing", "30031:abc:x"] {
        let refused = fetch_emoji_set(kit.core(), kit.id(), bad.to_owned());
        assert_eq!(code(refused.await), "InvalidEmojiSet");
        let refused = emoji_set(kit.core(), kit.id(), bad.to_owned());
        assert_eq!(code(refused.await), "InvalidEmojiSet");
    }
    let unknown = format!("30030:{}:none", Keys::generate().public_key().to_hex());
    let missing = fetch_emoji_set(kit.core(), kit.id(), unknown);
    assert_eq!(code(missing.await), "EmojiSetNotFound");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sticker_pack_is_installed_shown_sent_and_removed() {
    let kit = Kit::new(1).await;
    let server = Pictures::start().await;
    let author = Keys::generate();
    // MDK names a preview by the hash of its bytes, which the pack names too.
    let picture = [("wave", format!("{}/a.png", server.url))];
    let version = kit.publish_set(&author, "Hash", &picture).await;
    let set = format!("30030:{}:blobs", author.public_key().to_hex());
    let fetched = fetch_emoji_set(kit.core(), kit.id(), set.clone());
    fetched.await.expect("fetched");
    let preview = kit.preview(&set, &version, "wave").await.expect("fetched");
    let hash = preview["pictureId"].as_str().expect("a hash").to_owned();

    let address = PackAddress::new(author.public_key().to_hex(), "cats".to_owned());
    let pack = StickerPack::new(
        address.expect("an address"),
        "Cats".to_owned(),
        None,
        None,
        vec![
            Sticker::new(
                "wave".to_owned(),
                // Packs only name https, which the server of this test does not speak.
                format!("{}/{hash}.png", server.url.replace("http:", "https:")),
                hash.clone(),
                "image/png".to_owned(),
                Some(1),
                Some(1),
                None,
                None,
            )
            .expect("a sticker"),
        ],
        None,
    )
    .expect("a pack");
    let coordinate = pack.address.coordinate();
    let tags = build_pack_tags(&pack).into_iter().map(|tag| {
        let values: Vec<String> =
            serde_json::from_value(serde_json::to_value(tag).expect("serialise")).expect("values");
        Tag::parse(values).expect("a tag")
    });
    kit.publish(&author, 30031, tags.collect()).await;
    let sticker = StickerRef {
        pack_coordinate: coordinate.clone(),
        shortcode: "wave".to_owned(),
        plaintext_sha256: hash.clone(),
    };
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let target = screen.order().last().expect("a message").clone();

    let unknown = kit.send_a_sticker(&sticker, None).await;
    assert_eq!(code(unknown), "StickerNotFound", "no pack says so");
    let unknown = sticker_pack(kit.core(), kit.id(), coordinate.clone());
    assert!(unknown.await.expect("an answer").is_none());
    let synced = sync_sticker_packs(kit.core(), kit.id(), false);
    let synced = synced.await.expect("synced").expect("read");
    assert_eq!((synced.discovered, synced.installed), (1, 0));
    let all = kit.packs(false, Some("cats")).await.expect("the packs");
    assert_eq!(all[0]["coordinate"], coordinate);
    assert_eq!(all[0]["stickers"][0]["plaintextSha256"], hash);
    assert_eq!(all[0]["installed"], false);
    assert_eq!(kit.packs(true, None).await.expect("none"), json!([]));

    let link = sticker_pack_share_link(kit.core(), kit.id(), coordinate.clone());
    let link = link.await.expect("a link");
    let installed = install_sticker_pack(kit.core(), kit.id(), link);
    assert!(installed.await.expect("installed").installed);
    let mine = kit.packs(true, None).await.expect("the packs");
    assert_eq!(mine[0]["installed"], true);

    let asset = fetch_sticker_asset(kit.core(), kit.id(), sticker.clone());
    assert_eq!(code(asset.await), "StickerNetwork");
    assert_eq!(kit.shown(kit.id(), &json!(hash)).0, 200, "the preview");

    let reply = Some(target.clone());
    let id = kit.send_a_sticker(&sticker, reply).await.expect("sent");
    while !screen.rows.contains_key(&id) {
        kit.next(&mut messages, &mut screen).await;
    }
    let row = &screen.rows[&id]["timeline"];
    assert_eq!(
        row["sticker"],
        json!({ "packCoordinate": coordinate, "shortcode": "wave", "plaintextSha256": hash })
    );
    assert_eq!(row["replyToMessageIdHex"], target);
    let nothing = Some("zz".to_owned());
    assert_eq!(
        code(kit.send_a_sticker(&sticker, nothing).await),
        "InvalidHex"
    );
    let mut other = sticker.clone();
    other.plaintext_sha256 = "11".repeat(32);
    assert_eq!(
        code(kit.send_a_sticker(&other, None).await),
        "StickerNotFound"
    );

    let removed = uninstall_sticker_pack(kit.core(), kit.id(), coordinate.clone());
    removed.await.expect("removed");
    assert_eq!(kit.packs(true, None).await.expect("none"), json!([]));
    // Its stickers are known as long as the pack is.
    let fetched = fetch_sticker_pack(kit.core(), kit.id(), coordinate);
    assert!(!fetched.await.expect("fetched").installed);

    for bad in ["", "nothing", "https://example.com/stickers?a=x"] {
        let refused = fetch_sticker_pack(kit.core(), kit.id(), bad.to_owned());
        assert_eq!(code(refused.await), "InvalidSticker");
    }

    // Pictures go with the account's scope, and are not another one's.
    let scope = kit.id();
    let picture = json!(hash);
    assert_eq!(kit.shown(U64Text(99), &picture).0, 404);
    assert_eq!(kit.shown(scope, &json!("00".repeat(32))).0, 404);
    kit.core.session().deactivate().await;
    assert_eq!(kit.shown(scope, &picture).0, 404);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_of_packs_reaches_another_account_and_reads_do_not_bring_the_runtime_back() {
    let kit = Kit::new(0).await;
    let set = format!("30030:{}:none", "ab".repeat(32));
    kit.owner.suspend().await;
    for refused in [
        code(kit.sets(false, None).await),
        code(kit.packs(false, None).await),
        code(kit.open_library_in(kit.id()).await),
    ] {
        assert_eq!(refused, "runtimeUnavailable");
    }
    assert_eq!(kit.owner.state().phase, RuntimePhase::Suspended);
    let synced = sync_emoji_sets(kit.core(), kit.id(), String::new(), false);
    synced.await.expect("synced");
    assert_eq!(kit.owner.state().phase, RuntimePhase::Running);

    kit.core.session().deactivate().await;
    let sticker = StickerRef {
        pack_coordinate: String::new(),
        shortcode: String::new(),
        plaintext_sha256: String::new(),
    };
    let asset = fetch_sticker_asset(kit.core(), kit.id(), sticker.clone());
    for refused in [
        code(asset.await),
        code(kit.sets(false, None).await),
        code(kit.packs(false, None).await),
        code(kit.send_a_sticker(&sticker, None).await),
        code(kit.install_set(&set, "").await),
        code(kit.preview(&set, "", "a").await),
        code(kit.cover(&set, "").await),
        code(cancel_emoji_set_install(kit.core(), kit.id(), set.clone()).await),
        code(user_emoji_list(kit.core(), kit.id()).await),
        code(sync_sticker_packs(kit.core(), kit.id(), false).await),
        code(kit.open_library_in(kit.id()).await),
    ] {
        assert_eq!(refused, "scopeClosed");
    }
    kit.owner.shut_down().await;
}
