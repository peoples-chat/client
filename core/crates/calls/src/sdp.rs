// SPDX-License-Identifier: AGPL-3.0-only
// From the calls spike (#992, calls-spike/src/sdp.rs). White Noise and Pika have no SDP: Pika carries media over MoQ.
//! What the app reads out of an SDP itself. The offer and the answer arrive in MLS-authenticated messages of the call's
//! chat, so the DTLS fingerprint each announces is trusted; a call is only good if the certificate the other side showed
//! in the DTLS handshake has that fingerprint.

/// A DTLS certificate fingerprint: the hash algorithm in lower case and the bytes as upper-case hex pairs with colons, the
/// form of SDP's `a=fingerprint` (RFC 8122) and of libwebrtc's certificate stats.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fingerprint {
    pub algorithm: String,
    pub value: String,
}

impl Fingerprint {
    pub fn new(algorithm: &str, value: &str) -> Fingerprint {
        Fingerprint {
            algorithm: algorithm.trim().to_ascii_lowercase(),
            value: value.trim().to_ascii_uppercase(),
        }
    }
}

/// The fingerprints an SDP announces, session-level and per media section, without repeats. A bundled call has one.
pub fn fingerprints(sdp: &str) -> Vec<Fingerprint> {
    let mut found = Vec::new();
    for line in sdp.lines() {
        let Some(rest) = line.trim_end_matches('\r').strip_prefix("a=fingerprint:") else {
            continue;
        };
        let mut parts = rest.split_whitespace();
        let (Some(algorithm), Some(value)) = (parts.next(), parts.next()) else {
            continue;
        };
        let fingerprint = Fingerprint::new(algorithm, value);
        if !found.contains(&fingerprint) {
            found.push(fingerprint);
        }
    }
    found
}

/// Whether the certificate seen on the connection is the one the trusted SDP announced. Exactly one fingerprint must be
/// announced: an SDP with two different ones would let either certificate through.
pub fn fingerprint_matches(trusted_sdp: &str, seen: &Fingerprint) -> bool {
    matches!(fingerprints(trusted_sdp).as_slice(), [only] if only == seen)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SDP: &str = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n\
        a=fingerprint:sha-256 ab:CD:01\r\na=candidate:1 1 udp 2122260223 192.168.1.2 50000 typ host\r\n\
        m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=fingerprint:sha-256 AB:CD:01\r\n";

    #[test]
    fn the_fingerprint_is_read_once_in_one_form() {
        assert_eq!(
            fingerprints(SDP),
            vec![Fingerprint::new("SHA-256", "AB:CD:01")]
        );
    }

    #[test]
    fn only_the_announced_certificate_matches() {
        assert!(fingerprint_matches(
            SDP,
            &Fingerprint::new("sha-256", "ab:cd:01")
        ));
        assert!(!fingerprint_matches(
            SDP,
            &Fingerprint::new("sha-256", "AB:CD:02")
        ));
        assert!(!fingerprint_matches(
            SDP,
            &Fingerprint::new("sha-1", "AB:CD:01")
        ));
    }

    #[test]
    fn two_different_fingerprints_or_none_match_nothing() {
        let two = format!("{SDP}a=fingerprint:sha-256 FF:FF:FF\r\n");
        assert!(!fingerprint_matches(
            &two,
            &Fingerprint::new("sha-256", "AB:CD:01")
        ));
        assert!(!fingerprint_matches(
            "v=0\r\n",
            &Fingerprint::new("sha-256", "AB:CD:01")
        ));
    }
}
