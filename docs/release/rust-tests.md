# Rust tests with nextest: what the foreman installs

Proposals of #910. Nothing here is installed by it: `scripts/verify.sh` and `.github/` are guarded.

## `scripts/verify.sh`

```diff
-  step "Rust tests";      cargo test --manifest-path src-tauri/Cargo.toml
+  step "Rust tests";      npm run test:rust
```

`scripts/test-rust.ts` runs `cargo nextest run` and then the doc tests where nextest is installed, and plain `cargo test`
everywhere else. `RUST_TEST_THREADS` stays the limit. Until this line changes, verify runs `cargo test` as before, with
the same tests and at the old speed.

Optional, for the layers: `src-tauri/.config/` is unknown to the list in `verify.sh`, so a change there runs the browser
layer too. `src-tauri/(src|tests|.config)/` in the second pattern leaves it out.

## CI

CI runs `scripts/verify.sh`, so it needs no change to pass. To get the speed, install nextest before it, with a version that
is pinned and a checksum, as for Node in `scripts/install-node.sh`. 0.9.152 is what was used here:

```yaml
- name: Install cargo-nextest
  run: cargo install --locked --version 0.9.152 cargo-nextest
```

That builds it, which takes minutes; `swatinem/rust-cache`, which the workflow has, keeps `~/.cargo/bin`. A ready-made binary
from <https://get.nexte.st> is quicker, but needs a checksum that could not be looked up here.

GitHub's runners have few cores, so the gain is smaller there. Not measured: there is no CI in the factory.
