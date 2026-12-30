# Radio presets by country

The starting list of radio settings for someone who pairs a new radio and has no contacts with radios (#476). The app
is to suggest, in this order: the legal limits of the user's country, then the preset most of their direct contacts'
radio records use ([radio-format-v0.md](radio-format-v0.md), #128), then this list. Nothing here touches a radio. The
back end's check of the paired radio's settings reads it (#486, [radio.md](radio.md#checking-the-radios-settings-486)).

**Status: researched, checked 2026-12-10.** Every value is from the sources listed under [Sources](#sources), fetched
on 2026-12-10; none is from memory. Where the sources do not give a value, the list says so and the data has `null`.
Read [Conflicts and flags](#conflicts-and-flags) and [What the sources do not cover](#what-the-sources-do-not-cover)
before relying on an entry.

**Transmit power is never taken from a contact or a community.** It is always the country's legal limit. A preset in
this list has no power field, and the test fails if one appears.

## Sources

All checked on 2026-12-10.

| Short name | Document | Version and date | Link |
| --- | --- | --- | --- |
| ERC 70-03 | CEPT ERC Recommendation 70-03, Annex 1 (non-specific short range devices, EN 300 220), and Appendix 1 (national implementation) | Cover: "Edition of October 2026"; the document page says "latest amended on 9 October 2026 (FM#114)"; the Annex 1 page footers say "Edition of October 2025" | <https://docdb.cept.org/download/5013> (page: <https://docdb.cept.org/document/845>) |
| BEK 501 | Denmark: Bekendtgørelse om radiogrænseflader, Digitaliseringsstyrelsen, Bilag 16, Radiogrænseflade 00 032 (pp. 189–203) | BEK nr. 501 of 29 May 2026, in force 1 July 2026 | <https://www.retsinformation.dk/eli/lta/2026/501/pdf> |
| Danish frequency plan | Frekvensplan, Digitaliseringsstyrelsen: 862–870 MHz referred to ERC/REC 70-03 | 2026 | <https://en.digst.dk/media/mf5bi11c/frekvensplan-2026-1.pdf> |
| RP002 | LoRa Alliance LoRaWAN Regional Parameters, Table 1 (channel plan per country) | RP002-1.0.5, October 2025 | <https://resources.lora-alliance.org/technical-specifications/rp002-1-0-5-lorawan-regional-parameters> |
| MeshCore list | The MeshCore app's suggested radio settings, served by its API; `meshcore-dev/MeshCore` `docs/radio_presets.md` says they "are just suggestions" | Live list as fetched on 2026-12-10 | <https://api.meshcore.nz/api/v1/config> |
| MeshCore firmware default | `meshcore-dev/MeshCore` `platformio.ini` and `docs/cli_commands.md` line 240: `869.618,62.5,8,5` | As fetched on 2026-12-10 | <https://github.com/meshcore-dev/MeshCore> |
| meshguide.dk | Danish MeshCore guide: EU/UK Narrow, `set radio 869.618,62.5,8,8` | As read on 2026-12-10 | <https://meshguide.dk> |
| meshnet.dk wiki | Radioindstillinger | Edited 29 August 2026 | <https://wiki.meshnet.dk/wiki/Radioindstillinger> |
| potatomesh.net | About page of a Berlin mesh | Undated | <https://potatomesh.net/pages/about> |
| sarfend.co.uk, essexham.co.uk | Two UK club pages | As read on 2026-12-10 | <https://www.sarfend.co.uk/?p=1621>, <https://www.essexham.co.uk/?p=36305> |
| Meshtastic | LoRa configuration docs, and firmware `src/mesh/RadioInterface.cpp`, RDEF table, lines 123–362 | Docs v2.8 | <https://meshtastic.org/docs/configuration/radio/lora/> |

## Legal limits

### Europe: ERC 70-03, Annex 1

All rows are under EN 300 220, with bandwidth "Not specified".

| Row | Band | Maximum power | Access | In the data |
| --- | --- | --- | --- | --- |
| h1.2 | 863–870 MHz (non-FHSS) | 25 mW e.r.p., −4.5 dBm/100 kHz | ≤ 0.1% duty cycle or LBT+AFA | no |
| h1.3 | 863–865 MHz | 25 mW e.r.p. | ≤ 0.1% or LBT+AFA | no: national status not in the sources |
| h1.4 | 865–868 MHz | 25 mW e.r.p. | ≤ 1% or LBT+AFA | no: national status not in the sources |
| h1.5 | 868.0–868.6 MHz | 25 mW e.r.p. | ≤ 1% or LBT+AFA | yes |
| h1.6 | 868.7–869.2 MHz | 25 mW e.r.p. | ≤ 0.1% or LBT+AFA | yes |
| h1.7 | 869.4–869.65 MHz | 500 mW e.r.p. | ≤ 10% or LBT+AFA | yes |
| h1.8 | 869.7–870 MHz | 5 mW e.r.p. | No requirement | yes |
| h1.9 | 869.7–870 MHz | 25 mW e.r.p. | ≤ 1% or LBT+AFA | where implemented |

National implementation, from Appendix 1 of the same document:

| Country | h1.5 to h1.8 | h1.9 | h1.0 / h1.2 | National regulation read | RP002 Table 1 |
| --- | --- | --- | --- | --- | --- |
| Denmark | Y | Y | | BEK 501 (below) | 863–873 MHz, EU868 |
| Sweden | Y | Y | L (limited) | no | 862–873 MHz, EU868 |
| Norway | Y | Y | N (not implemented) | no | 863–873 MHz, EU868 |
| Finland | Y | Y | | no | 862–870 MHz, EU868 |
| Germany | Y | ? | | no | 862–870 MHz, EU868 |
| Netherlands | Y | ? | | no | 863–870 MHz, EU868 |
| United Kingdom | Y | Y | | no | 862–876 MHz, EU868 |

Row h1.9 is left out of the data for Germany and the Netherlands, where Appendix 1 has "?". The RP002 column is the
range of the LoRaWAN plan, given for comparison; the legal bands in the data are the ERC rows.

**Denmark, BEK 501, Radiogrænseflade 00 032:**

- 869.4–869.65 MHz: 500 mW e.r.p.; spectrum-access techniques, alternatively 10 % duty cycle (EU 2006/771 band 54).
- 869.7–870 MHz: 5 mW e.r.p. with no requirement (band 56a); 25 mW e.r.p. with the alternative "10 %" (band 56b).

Power in the data is in mW as the source has it, and in dBm rounded down to a hundredth, so that it is never above the
limit: 500 mW is 26.98 dBm, 25 mW is 13.97 dBm, 5 mW is 6.98 dBm, all ERP. `dutyCyclePercent` is 100 where the source
says "No requirement"; `listenBeforeTalk` is `true` where LBT+AFA may be used instead of the duty cycle.

### Elsewhere: RP002 Table 1

RP002 gives the band and the LoRaWAN channel plan per country. It does not give the regulator's maximum power, duty
cycle or listen-before-talk rule, and no national regulation outside Denmark was among the sources: those fields are
`null` (unknown) in the data.

| Country | Band | Plan | In the data |
| --- | --- | --- | --- |
| United States | 902–928 MHz | US915 | yes |
| Canada | 902–928 MHz | US915 | yes |
| Australia | 915–928 MHz | AS923-1 / AU915 | yes |
| New Zealand | 915–928 MHz and 864–868 MHz | AS923-1 / AU915, and IN865 | yes |
| Brazil | 915–928 MHz | AU915 | yes |
| Japan | range not in the research report | AS923-1 | no legal band |
| India | range not in the research report | IN865 | no legal band |
| South Korea | range not in the research report | KR920 | no legal band |

## The list

"Inside" is what `checkPreset` finds: the channel (centre ± half the bandwidth) lies wholly inside one legal band. No
community preset in the list falls outside its country's legal limits.

| Country | Legal band of the preset | MeshCore community preset | Source of the preset | Against the legal limits | Confidence | Checked |
| --- | --- | --- | --- | --- | --- | --- |
| Denmark | 869.4–869.65 MHz, 500 mW e.r.p., ≤ 10% or LBT+AFA (ERC 70-03 h1.7; BEK 501) | EU/UK (Narrow): 869.618 MHz, 62.5 kHz, SF 8, CR 4/8 | meshguide.dk; meshnet.dk wiki; MeshCore list | inside (869.58675–869.64925 MHz) | high | 2026-12-10 |
| Sweden | 869.4–869.65 MHz, 500 mW e.r.p., ≤ 10% or LBT+AFA (ERC 70-03 h1.7) | **none found** | | | medium | 2026-12-10 |
| Norway | as Sweden | **none found** | | | medium | 2026-12-10 |
| Finland | as Sweden | **none found** | | | medium | 2026-12-10 |
| Germany | as Sweden | EU/UK (Narrow): 869.618 MHz, 62.5 kHz, SF 8, CR 4/8 | potatomesh.net (Berlin, undated); MeshCore list | inside | low | 2026-12-10 |
| Netherlands | as Sweden | Netherlands: 869.618 MHz, 62.5 kHz, SF 7, CR 4/5 | MeshCore list | inside | medium | 2026-12-10 |
| United Kingdom | as Sweden | EU/UK (Narrow): 869.618 MHz, 62.5 kHz, SF 8, CR 4/8 | sarfend.co.uk; essexham.co.uk; MeshCore list | inside | medium | 2026-12-10 |
| United States | 902–928 MHz (RP002); power and duty cycle unknown | USA: 910.525 MHz, 62.5 kHz, SF 7, CR 4/5 | MeshCore list | inside | low | 2026-12-10 |
| Canada | 902–928 MHz (RP002); power and duty cycle unknown | Canada: 910.525 MHz, 62.5 kHz, SF 7, CR 4/5 | MeshCore list | inside | low | 2026-12-10 |
| Australia | 915–928 MHz (RP002); power and duty cycle unknown | Australia (Narrow): 916.575 MHz, 62.5 kHz, SF 7, CR 4/7 | MeshCore list | inside | low | 2026-12-10 |
| New Zealand | 915–928 MHz (RP002); power and duty cycle unknown | New Zealand (Narrow): 917.375 MHz, 62.5 kHz, SF 7, CR 4/5 | MeshCore list | inside | low | 2026-12-10 |
| Brazil | 915–928 MHz (RP002); power and duty cycle unknown | Brazil: 923.125 MHz, 62.5 kHz, SF 8, CR 4/8 | MeshCore list | inside | low | 2026-12-10 |
| Japan | none in the data | **none found** | | | low | 2026-12-10 |
| India | none in the data | **none found** | | | low | 2026-12-10 |
| South Korea | none in the data | **none found** | | | low | 2026-12-10 |

**No community preset could be found** for Sweden, Norway or Finland: the research found no community site for them.
MeshCore's list has the general EU/UK (Narrow) preset, which is not recorded as theirs. MeshCore's list has no preset
for Japan, India or South Korea.

Confidence: **high** where the national regulation and two community sources were read; **medium** where the legal
entry rests on ERC 70-03 and its implementation table alone, or the community sources are local; **low** where the
legal entry is the RP002 band only, or the community source is a single undated page.

### Other presets in MeshCore's list

Not the country's entry in the data, listed for the record (MeshCore list, 2026-12-10):

| Preset | Frequency | Bandwidth | SF | CR |
| --- | --- | --- | --- | --- |
| EU/UK (Deprecated) | 869.525 MHz | 250 kHz | 11 | 4/5 |
| Netherlands (Limburg) | 869.618 MHz | 62.5 kHz | 8 | 4/8 |
| USA - Southern California | 927.875 MHz | 62.5 kHz | 7 | 4/5 |
| Australia | 915.800 MHz | 250 kHz | 10 | 4/5 |
| Australia (Mid) | 915.075 MHz | 125 kHz | 9 | 4/5 |
| Australia: SA, WA | 923.125 MHz | 62.5 kHz | 8 | 4/8 |
| Australia: QLD | 923.125 MHz | 62.5 kHz | 8 | 4/5 |
| New Zealand (Gisborne) | 917.375 MHz | 250 kHz | 11 | 4/5 |

The list also has presets for countries with no legal entry in the sources, so they are not in the data: Switzerland
(869.618 MHz, 62.5 kHz, SF 8, CR 4/8), Czech Republic (Narrow) (869.432, 62.5, SF 7, CR 4/5), Hungary (869.618, 62.5,
SF 7, CR 4/5), Slovakia (869.618, 62.5, SF 7, CR 4/5), Portugal 868 (869.618, 62.5, SF 7, CR 4/6), Portugal 433
(433.375, 62.5, SF 9, CR 4/6), EU 433MHz (Long Range) (433.650, 250, SF 11, CR 4/5), EU 433MHz (Narrow) (433.650,
62.5, SF 8, CR 4/8), Costa Rica (910.525, 125, SF 11, CR 4/5), Thailand (921, 62.5, SF 7, CR 4/5), Vietnam (Narrow)
(920.250, 62.5, SF 8, CR 4/5) and Vietnam (Deprecated) (920.250, 250, SF 11, CR 4/5).

## Meshtastic: a separate network

Meshtastic radios do not talk to MeshCore radios. Its regions are listed alongside under `meshtasticRegion`, never
under `community`, and are never to be offered for a MeshCore radio. From the Meshtastic docs (v2.8) and the firmware's
RDEF table:

| Region code | Band | Duty cycle | Firmware power limit | Countries in the data |
| --- | --- | --- | --- | --- |
| `EU_868` | 869.4–869.65 MHz | 10 % | 27 dBm | Denmark, Sweden, Norway, Finland, Germany, Netherlands, United Kingdom |
| `US` | 902–928 MHz | | 30 dBm | United States |
| `ANZ` | 915–928 MHz | | 30 dBm | Australia, New Zealand |
| `JP` | 920.5–923.5 MHz | | 13 dBm | Japan |
| `KR` | 920–923 MHz | | 23 dBm | South Korea |
| `IN` | 865–867 MHz | | 30 dBm | India |

- The default preset is `LONG_FAST` in every region; a US node whose region is first set from its own screen starts on
  `LONG_TURBO`. `EU_868` does not offer the three Turbo presets, "as 500 kHz bandwidth is not permitted in the 869.4 -
  869.65 MHz band".
- The firmware's power figures are its own limits; the docs don't say whether they are ERP. They are in the region's
  `note` for the record, not as a field, and are never a power to transmit with.
- `EU_868` is given for the European countries because its band is the one they implement (row h1.7); Meshtastic's own
  list of countries per region was not among the sources.
- Not in the sources: the bandwidth, spreading factor and coding rate of `LONG_FAST` and its frequency per region (so
  `meshtastic`, the preset itself, is `null` everywhere), the region for Canada, and the band of `BR_902` (Brazil) and
  `NZ_865`.

## Conflicts and flags

Each is also in the `flags` of the countries it concerns.

1. **ERC 70-03 edition dates.** The cover says "Edition of October 2026", the Annex 1 page footers "Edition of October
   2025". Both are recorded in the source's `version`.
2. **Denmark, 869.7–870 MHz at 25 mW.** BEK 501 (band 56b) says 10 % duty cycle; ERC 70-03 row h1.9 says 1 %. The data
   has both (`dutyCyclePercent` 1, `nationalDutyCyclePercent` 10). No preset in the list uses this band.
3. **A Danish wiki gives "27 dBm EIRP".** The legal limit of 869.4–869.65 MHz is 500 mW e.r.p.: 27 dBm ERP, about
   29.15 dBm EIRP. The community's figure is not used in any case.
4. **MeshCore coding rate.** The app's EU/UK (Narrow) preset is CR 4/8; the firmware default is `869.618,62.5,8,5`,
   CR 4/5. The list follows the app and the community sites (CR 4/8), as `EXPECTED_PRESET` in
   `core/crates/domain/src/radio/view.rs` does.
5. **The Netherlands has two settings in use:** SF 7, CR 4/5 (the app's "Netherlands" preset, recorded) and SF 8,
   CR 4/8 (older community pages, and the app's "Netherlands (Limburg)"). Same frequency and bandwidth, so the legal
   check is the same.
6. **EU/UK (Narrow) sits at the band's edge.** 869.618 MHz with 62.5 kHz spans about 869.587–869.649 MHz, under 1 kHz
   inside the upper edge of row h1.7's band (869.65 MHz). Legal, with no margin for frequency error.

No community preset falls outside its country's legal limits.

## What the sources do not cover

- **National adoption outside Denmark.** For Sweden, Norway, Finland, Germany, the Netherlands and the United Kingdom
  only ERC 70-03's implementation table was read, not the national regulation.
- **Power and duty cycle outside Europe.** RP002 has the band and plan only.
- **Legal bands for Japan, India and South Korea:** the plan's name only; `legal` is empty, so nothing can be checked
  against it.
- **Iceland** and every country not named above.
- **How the documents were read.** The worker that filled the list read the foreman's value-by-value research report
  (`~/factory/local/research/476/sources.md`) and, of the downloaded documents, MeshCore's preset list and
  `docs/radio_presets.md` and Meshtastic's LoRa docs. The other downloads (ERC 70-03, BEK 501, RP002, the firmware
  files, the community pages) could not be opened in that run, so their values are as the report quotes them.

## The data file

[`src/features/radio/presets.json`](../src/features/radio/presets.json), typed in
[`presets.ts`](../src/features/radio/presets.ts). Frequencies are in kHz and bandwidths in Hz, as in a radio record.

| Field | Meaning |
| --- | --- |
| `status` | `incomplete` until no entry is `unverified`, then `researched`. The app must not suggest settings from an incomplete list. |
| `countries[].code`, `name` | ISO 3166-1 alpha-2 and the English name. One entry per country. |
| `confidence` | `high`, `medium`, `low` or `unverified`. Anything above `unverified` needs every source linked and dated. |
| `checked` | The day the entry was last checked against its sources, `YYYY-MM-DD`; `null` only with `unverified`. |
| `legal[]` | The bands the country allows: `band`, `fromKhz`, `toKhz`, `maxPowerMw`, `maxPowerDbm` with `powerBasis` (`erp` or `eirp`), `dutyCyclePercent`, `listenBeforeTalk`, `access` (the rule in the source's words), `source`, `adoption` (the national regulation, where read), `nationalDutyCyclePercent` (only where it differs). Unknown values are `null`. |
| `community` | The MeshCore community's preset: `name`, `frequencyKhz`, `bandwidthHz`, `spreadingFactor`, `codingRate` (the denominator, 5 to 8), `outsideLegal`, `source`. `null` where no community preset could be found; a flag says so. |
| `meshtastic` | A Meshtastic preset in the same shape. `null` everywhere for now: its settings are not in the sources. |
| `meshtasticRegion` | Meshtastic's `regionCode`, band, duty cycle and `defaultPreset` by name. A separate network. |
| `flags[]` | Conflicts between sources, and whatever else to know before using the entry. |
| `source` | `title`, `url`, `version` (the document's edition or date), optionally `repository`, and `checked`. |

## The check against the legal limits

`checkPreset(legal, preset)` in `presets.ts` takes the channel as the centre frequency plus and minus half the
bandwidth. All of it has to lie inside one of the country's bands; a channel that straddles a band's edge is outside.
A country without a legal entry gives `unknown`.

[`presets.test.ts`](../src/features/radio/presets.test.ts) runs it for every community and Meshtastic preset in the
file and requires `outsideLegal` to say what it finds (`false` inside, `true` outside, `null` unknown), so a preset
outside the limits cannot be in the file without its flag. It checks the band only. Duty cycle and power are limits on
how a radio is used, not on a preset: the app's hourly airtime cap is in `core/crates/meshcore/src/airtime.rs`, and power is
never taken from a preset.
