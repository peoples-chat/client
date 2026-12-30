// SPDX-License-Identifier: AGPL-3.0-only
//! What is done to the bytes of an attachment before it goes: its kind, pictures made smaller and without metadata,
//! their ThumbHash, the waveform of sound, the size of a video, and the limits. See docs/uploads.md. And what is read of
//! a GIF that came, before it may play (`gif`).
//!
//! This crate reads no file of an account and sends nothing: it names no MDK crate, no Tauri and no crate of ours but
//! pc-wire (docs/core-split/README.md, 4.2). The app's `media::write` adds attachments to a draft, uploads and sends.

pub mod gif;
pub mod kinds;
pub mod limits;
pub mod prepare;
pub mod quality;
pub mod thumbhash;
pub mod video_dim;
pub mod waveform;

pub use limits::MediaUploadLimits;
pub use prepare::{AttachmentRefusal, AttachmentSource};
pub use quality::MediaQuality;
