// SPDX-License-Identifier: AGPL-3.0-only
//! The one list of commands and events. It registers them with Tauri and generates src/backend/bindings.ts.

use tauri_specta::{Builder, collect_commands, collect_events};

use crate::{commands, events};

pub(crate) fn builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![commands::app_info])
        .events(collect_events![events::AppFocusChanged])
}

#[cfg(test)]
mod tests {
    use std::{env, fs, path::Path};

    use specta_typescript::Typescript;

    use super::builder;

    /// Fails when src/backend/bindings.ts is not what the Rust side generates. `bun run bindings` rewrites it.
    #[test]
    fn typescript_bindings_are_in_step() {
        let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/backend/bindings.ts");
        let dir = tempfile::tempdir().expect("temporary directory");
        let fresh = dir.path().join("bindings.ts");
        builder()
            .export(Typescript::default(), &fresh)
            .expect("generate the TypeScript bindings");
        let fresh = fs::read_to_string(&fresh).expect("read the generated bindings");
        if env::var_os("UPDATE_BINDINGS").is_some() {
            fs::write(&file, &fresh).expect("write src/backend/bindings.ts");
        }
        let committed = fs::read_to_string(&file)
            .unwrap_or_default()
            .replace("\r\n", "\n");
        assert!(
            committed == fresh,
            "src/backend/bindings.ts is out of step with the Rust side: run `bun run bindings`"
        );
    }
}
