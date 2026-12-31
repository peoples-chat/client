// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/AttachmentRejection.swift (the limit in reasonDescription)
// A limit in bytes as the user reads it.

/** As the Mac formats a limit: in binary units, so 50 MiB reads "50 MB". */
export function formattedLimit(bytes: number, locale?: string): string {
  const units = ["bytes", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: value < 10 && unit > 0 ? 1 : 0 }).format(value);
  return `${number} ${units[unit]}`;
}
