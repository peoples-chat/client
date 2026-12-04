// SPDX-License-Identifier: AGPL-3.0-only
// libwebrtc's Apple code adds Objective-C categories (on NSString, among others). A static library's categories are linked
// only with `-ObjC`; without it the peer connection factory throws "unrecognized selector" when it lists the H.264 encoders.
// webrtc-sys asks for the flag on iOS only, so a Mac build needs it from here (and the app, when it links the engine).
fn main() {
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if os == "macos" || os == "ios" {
        println!("cargo:rustc-link-arg=-ObjC");
    }
}
