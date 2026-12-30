// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-ios/Conversation/SharedLocationPresentation.swift (SharedLocation.parse, SharedLocationText) and
// whitenoise-android/…/share/LocationShare.kt (the `Location: …maps?q=` form, which only Android parses)
// What a shared location is on the wire, which messages are one, and where "Open in maps" goes.
import { describe, expect, it } from "vitest";
import { coordinateLine, locationText, mapsUrl, parseLocation, placeOf } from "./location";

const berlin = { latitude: 52.520008, longitude: 13.404954 };

describe("a shared location as sent", () => {
  it("is White Noise iOS's Google Maps link and nothing else, six decimals with a dot", () => {
    expect(locationText(berlin)).toBe("https://www.google.com/maps/search/?api=1&query=52.520008%2C13.404954");
    expect(locationText({ latitude: -33.8, longitude: -70.1234567 })).toBe(
      "https://www.google.com/maps/search/?api=1&query=-33.800000%2C-70.123457",
    );
  });

  it("is read back as the same place", () => {
    expect(parseLocation(locationText(berlin))).toEqual(berlin);
    expect(parseLocation(`  ${locationText(berlin)}\n`)).toEqual(berlin);
  });

  it("is said as its coordinates", () => {
    expect(coordinateLine(placeOf(berlin))).toBe("52.520008, 13.404954");
  });
});

describe("a message that is a location", () => {
  it("is one of iOS's two links: a Google Maps search with api=1, or Apple Maps with ll", () => {
    expect(parseLocation("https://www.google.com/maps/search?api=1&query=1.5,2.5")).toEqual({ latitude: 1.5, longitude: 2.5 });
    expect(parseLocation("https://WWW.GOOGLE.COM/maps/search/?query=1,2&api=1")).toEqual({ latitude: 1, longitude: 2 });
    expect(parseLocation("https://maps.apple.com/?ll=-12.5,170")).toEqual({ latitude: -12.5, longitude: 170 });
    expect(parseLocation("https://maps.apple.com?ll=0,0&q=Home")).toEqual({ latitude: 0, longitude: 0 });
  });

  it("is Android's form too, with or without its Location: prefix", () => {
    expect(parseLocation("Location: https://maps.google.com/maps?q=52.520008,13.404954")).toEqual(berlin);
    expect(parseLocation("https://maps.google.com/?q=-1.5%2C2.25")).toEqual({ latitude: -1.5, longitude: 2.25 });
  });

  it("is not a link among other words, nor another link", () => {
    expect(parseLocation(`Meet me here: ${locationText(berlin)}`)).toBeNull();
    expect(parseLocation(`${locationText(berlin)} tonight`)).toBeNull();
    expect(parseLocation("Location: https://maps.google.com/maps?q=1,2 tonight")).toBeNull();
    expect(parseLocation("https://www.google.com/maps/place/Berlin")).toBeNull();
    expect(parseLocation("https://example.com/maps/search/?api=1&query=1,2")).toBeNull();
    expect(parseLocation("")).toBeNull();
  });

  it("is refused where iOS refuses it: not https, a user or port, api missing, a value twice, not two numbers", () => {
    expect(parseLocation("http://www.google.com/maps/search/?api=1&query=1,2")).toBeNull();
    expect(parseLocation("https://me@www.google.com/maps/search/?api=1&query=1,2")).toBeNull();
    expect(parseLocation("https://www.google.com:8443/maps/search/?api=1&query=1,2")).toBeNull();
    expect(parseLocation("https://www.google.com/maps/search/?query=1,2")).toBeNull();
    expect(parseLocation("https://www.google.com/maps/search/?api=1&query=1,2&query=3,4")).toBeNull();
    expect(parseLocation("https://maps.apple.com/?ll=1,2,3")).toBeNull();
    expect(parseLocation("https://maps.apple.com/?ll=1,")).toBeNull();
    expect(parseLocation("https://maps.apple.com/?ll=north,2")).toBeNull();
    expect(parseLocation("https://maps.apple.com/place?ll=1,2")).toBeNull();
    expect(parseLocation(`https://maps.apple.com/?ll=1,2&x=${"a".repeat(2100)}`)).toBeNull();
  });

  it("is a place on Earth: latitude within 90, longitude within 180", () => {
    expect(parseLocation("https://maps.apple.com/?ll=90,180")).toEqual({ latitude: 90, longitude: 180 });
    expect(parseLocation("https://maps.apple.com/?ll=90.1,0")).toBeNull();
    expect(parseLocation("https://maps.apple.com/?ll=0,-180.5")).toBeNull();
    expect(parseLocation("Location: https://maps.google.com/maps?q=91,0")).toBeNull();
  });
});

describe("Open in maps", () => {
  it("opens Apple Maps on an iPhone, the chosen maps app on Android, and Google Maps on a computer", () => {
    expect(mapsUrl(placeOf(berlin), "ios")).toBe("https://maps.apple.com/?ll=52.520008,13.404954&q=52.520008,13.404954");
    expect(mapsUrl(placeOf(berlin), "android")).toBe("geo:52.520008,13.404954?q=52.520008,13.404954");
    expect(mapsUrl(placeOf(berlin), null)).toBe("https://www.google.com/maps/search/?api=1&query=52.520008%2C13.404954");
  });
});
