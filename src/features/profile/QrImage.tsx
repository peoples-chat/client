// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Components/WNQRCodeCard.swift (the code itself)
import { useQrPath } from "./useQrPath";

/** Dark ink on light paper in both themes, so that every camera reads it. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const code = useQrPath(text);
  if (!code) return null;
  return (
    <svg role="img" aria-label={label} className="qr-code" viewBox={`0 0 ${code.size} ${code.size}`} data-testid="qr-code">
      <rect className="qr-paper" width={code.size} height={code.size} />
      <path className="qr-marks" d={code.marks} />
      <path className="qr-rings" fillRule="evenodd" d={code.rings} />
    </svg>
  );
}
