// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! What a world's core reaches besides the world's relay and its media server: nothing on the internet. The app's core
//! fetches from addresses other people chose (who a Nostr address names, GIFs, the pages that links are previewed
//! from and their pictures), and offers a remote signer two public relays to answer on. In a world a fetch finds no
//! address, as on a machine without a network, and a remote signer is offered the world's relay.
//!
//! The pages below are the exception, and they are not fetched either: the dev host answers them itself, so that a
//! link has something to be previewed from. They are the pages the fake back end has
//! (src/backend/fake/areas/link_previews.ts).

use std::sync::Arc;

use pc_domain::{
    CoreBuilder,
    chats::people::{FetchError, FetchRequest, FetchedPage, PageTransport, People, Transport},
};

/// A page a world has: its address, and what it says of itself as a page does, for whoever previews a link.
struct Page {
    address: &'static str,
    title: &'static str,
    summary: Option<&'static str>,
    /// Its picture, at `PICTURES`.
    picture: Option<&'static str>,
}

const PAGES: [Page; 4] = [
    Page {
        address: "https://news.example.com/2026/03/the-quiet-web",
        title: "The quiet web: why small chats are coming back",
        summary: Some(
            "Group chats that nobody reads along with are having a moment. We asked why people are moving their talks there.",
        ),
        picture: Some("quiet-web.jpg"),
    },
    Page {
        address: "https://example.com/recipes/bread",
        title: "A simple loaf for beginners",
        summary: None,
        picture: None,
    },
    Page {
        address: "https://example.com/slow-picture",
        title: "A page whose picture is still on its way",
        summary: None,
        picture: Some("slow.jpg"),
    },
    Page {
        address: "https://www.example.org/broken-picture",
        title: "A page whose picture does not load",
        summary: Some("The card keeps its text when the picture fails."),
        picture: Some("fail.jpg"),
    },
];

/// Where the pictures of a world's pages are. One whose name starts with `fail` does not load; every other is `PIXEL`.
const PICTURES: &str = "pictures.example";

/// The smallest picture: one pixel, as a PNG.
const PIXEL: [u8; 70] = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0x64, 0xf8, 0xcf, 0x50,
    0x0f, 0x00, 0x03, 0x86, 0x01, 0x80, 0x5a, 0x34, 0x7d, 0x6b, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
    0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

impl Page {
    fn html(&self) -> String {
        let mut head = format!(r#"<meta property="og:title" content="{}">"#, self.title);
        if let Some(summary) = self.summary {
            head.push_str(&format!(
                r#"<meta property="og:description" content="{summary}">"#
            ));
        }
        if let Some(picture) = self.picture {
            head.push_str(&format!(
                r#"<meta property="og:image" content="https://{PICTURES}/{picture}">"#
            ));
        }
        format!("<!doctype html><html><head>{head}</head><body></body></html>")
    }
}

/// What a fetch of anything but a page gets: a picture of a world's pages, or no address for the name.
fn fetched(request: &FetchRequest) -> Result<Vec<u8>, FetchError> {
    if request.url.host_str() != Some(PICTURES) {
        return Err(FetchError::ResolutionFailed);
    }
    if request.url.path().starts_with("/fail") {
        return Err(FetchError::HttpStatus(404));
    }
    Ok(PIXEL.to_vec())
}

/// Gives the core a network that ends at this machine. `relay` is the world's.
pub(crate) fn within(builder: CoreBuilder, relay: &str) -> CoreBuilder {
    let people: Transport = Arc::new(|request| {
        let fetched = fetched(&request);
        Box::pin(async move { fetched })
    });
    let pages: PageTransport = Arc::new(|request| {
        let page = PAGES
            .iter()
            .find(|page| page.address == request.url.as_str());
        // No address for any other name: what a fetch gets where there is no network.
        let fetched = page.map(Page::html).ok_or(FetchError::ResolutionFailed);
        Box::pin(async move {
            Ok(FetchedPage {
                url: request.url,
                body: fetched?.into_bytes(),
            })
        })
    });
    builder
        .people(People::new(people))
        .pages(pages)
        .signer_relays(vec![relay.to_owned()])
}
