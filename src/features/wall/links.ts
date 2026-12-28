// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. What a link to a piece says without asking anybody: which site it is, and so what kind of thing.
import type { WallKind } from "../../backend/wall";

export interface Site {
  host: string;
  name: string;
  kind: WallKind;
  /** It tells about the thing, and does not play or sell it. */
  about?: true;
}

export const sites: readonly Site[] = [
  { host: "bandcamp.com", name: "Bandcamp", kind: "music" },
  { host: "soundcloud.com", name: "SoundCloud", kind: "music" },
  { host: "open.spotify.com", name: "Spotify", kind: "music" },
  { host: "music.apple.com", name: "Apple Music", kind: "music" },
  { host: "tidal.com", name: "Tidal", kind: "music" },
  { host: "deezer.com", name: "Deezer", kind: "music" },
  { host: "qobuz.com", name: "Qobuz", kind: "music" },
  { host: "music.youtube.com", name: "YouTube Music", kind: "music" },
  { host: "store.steampowered.com", name: "Steam", kind: "game" },
  { host: "store.epicgames.com", name: "Epic", kind: "game" },
  { host: "itch.io", name: "itch.io", kind: "game" },
  { host: "gog.com", name: "GOG", kind: "game" },
  { host: "nintendo.com", name: "Nintendo", kind: "game" },
  { host: "xbox.com", name: "Xbox", kind: "game" },
  { host: "playstation.com", name: "PlayStation", kind: "game" },
  { host: "artstation.com", name: "ArtStation", kind: "art" },
  { host: "instagram.com", name: "Instagram", kind: "art" },
  { host: "deviantart.com", name: "DeviantArt", kind: "art" },
  { host: "behance.net", name: "Behance", kind: "art" },
  { host: "cara.app", name: "Cara", kind: "art" },
  { host: "tumblr.com", name: "Tumblr", kind: "art" },
  { host: "pixiv.net", name: "Pixiv", kind: "art" },
  { host: "wikimedia.org", name: "Wikimedia", kind: "art" },
  { host: "boardgamegeek.com", name: "BoardGameGeek", kind: "board", about: true },
  { host: "goodreads.com", name: "Goodreads", kind: "book", about: true },
  { host: "openlibrary.org", name: "Open Library", kind: "book" },
  { host: "books.google.com", name: "Google Books", kind: "book" },
  { host: "gutenberg.org", name: "Project Gutenberg", kind: "book" },
  { host: "librarything.com", name: "LibraryThing", kind: "book", about: true },
  { host: "thestorygraph.com", name: "StoryGraph", kind: "book", about: true },
  { host: "bookshop.org", name: "Bookshop", kind: "book" },
  { host: "saxo.com", name: "Saxo", kind: "book" },
  { host: "bibliotek.dk", name: "bibliotek.dk", kind: "book", about: true },
  { host: "ereolen.dk", name: "eReolen", kind: "book" },
  { host: "imdb.com", name: "IMDb", kind: "film", about: true },
  { host: "letterboxd.com", name: "Letterboxd", kind: "film", about: true },
  { host: "themoviedb.org", name: "TMDB", kind: "film", about: true },
];

/** The web link in what was typed or pasted, which may have words around it. Always `https`. */
export function linkIn(text: string): URL | null {
  const found = /https?:\/\/\S+/i.exec(text)?.[0] ?? text.trim();
  const address = /^https?:/i.test(found) ? found.replace(/^http:/i, "https:") : `https://${found}`;
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  const plain = url.protocol === "https:" && url.username === "" && url.password === "" && url.port === "";
  return plain && /\.[a-z]{2,}$/i.test(url.hostname) ? url : null;
}

export function siteOf(url: URL | null): Site | null {
  if (!url) return null;
  return sites.find(({ host }) => url.hostname === host || url.hostname.endsWith(`.${host}`)) ?? null;
}

const pathWords = /^(track|album|app|boardgame|boardgameexpansion|p|film|books?|show|isbn|works|ebooks|watch|intl-\w+|title|artwork|games?|art|en|us|store)$/i;

function tidy(part: string | undefined): string {
  let text = part ?? "";
  try {
    text = decodeURIComponent(text);
  } catch {
    // As it is.
  }
  text = text.replace(/^\d+[.-]/, "").replace(/\.\w{2,4}$/, "").replace(/[-_+]+/g, " ").replace(/\s+/g, " ").trim();
  // A number or a code is no title.
  return /^[\w ]*\d{5,}|^\w{18,}$|^$/.test(text) ? "" : text.charAt(0).toUpperCase() + text.slice(1);
}

/** The title is often at the end of the address, and the maker in front. For when the link itself could not be read. */
export function guess(url: URL): { title: string; by: string } {
  const parts = url.pathname.split("/").filter((part) => part && !pathWords.test(part) && !/^\d+$/.test(part));
  const [name = ""] = url.hostname.split(".");
  if (/(bandcamp\.com|itch\.io)$/.test(url.hostname) && name !== "www") return { title: tidy(parts.at(-1)), by: tidy(name) };
  if (/soundcloud\.com$/.test(url.hostname)) return { title: tidy(parts[1]), by: tidy(parts[0]) };
  return { title: siteOf(url) ? tidy(parts.at(-1)) : "", by: "" };
}
