---
name: release
description: Create a new release by bumping the version, generating a changelog, and pushing a version tag
---

<!-- Follows the release skill of eddie.chat (https://github.com/eddiechat/client), MIT, copyright its authors. -->

# Release Skill

Create a new release by bumping the version, generating a changelog, and pushing a version tag. A release has two parts:
a branch with the version and changelog, merged into `main`; then a tag on the merged commit.

Use `AskUserQuestion` for every question. An answer counts for that question only: agreeing to push the branch is not
agreeing to tag. If nobody can answer, stop before the push and say what is ready.

## Steps

### 1. Check the starting point

- `git fetch origin --tags`, then start from `origin/main`.
- If the working directory is dirty (`git status --porcelain`), warn the person and ask whether to continue.

### 2. Determine current version and suggest the next

- Current version: `npm run version`. It prints the version in `package.json` and fails when another file differs; stop
  and report if it does.
- Latest release tag: `git tag --list 'v[0-9]*' --sort=-v:refname` (not `dev-*` tags). With none, suggest the current
  version as the first release.
- Suggest three options: **patch** (`0.1.5` → `0.1.6`), **minor** (`0.1.5` → `0.2.0`), **major** (`0.1.5` → `1.0.0`).
  Ask the person to choose one or give another.
- The version must be three plain numbers (`X.Y.Z`, no suffix: the stores and the Windows installer refuse one), greater
  than the last release tag, and not be a tag already (`git ls-remote --tags origin vX.Y.Z`). If it isn't, explain why
  and ask again.

### 3. Generate the changelog entry

- Commits since the last release tag: `git log <last_tag>..origin/main --oneline` (all of them, for the first
  release). If there are none, say so and ask whether to release anyway.
- Sort them by their first word: "Add", "Implement", "Create" → **Added**; "Fix", "Resolve" → **Fixed**; everything else
  → **Changed**. Leave out an empty section.
- Write it for the people who use the app, with today's date and no `v` in the heading:
  ```markdown
  ## [X.Y.Z] - YYYY-MM-DD

  ### Added
  - Feature 1

  ### Changed
  - Change 1

  ### Fixed
  - Fix 1
  ```
- Show it to the person, and ask them to accept it or give an edited text. An edited text must not be empty and must start
  with `## [X.Y.Z] - date`.

### 4. Branch, version, changelog

- `git switch -c release/vX.Y.Z origin/main`
- `npm run version -- X.Y.Z`. It changes `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`,
  `src-tauri/Cargo.lock` and the iOS project (`project.yml`, `project.push.yml` and two `Info.plist` files in
  `src-tauri/gen/apple/`). Never edit those by hand.
- Insert the entry in `CHANGELOG.md` above the newest one, with a blank line between. If there is no `CHANGELOG.md`, make
  one with the heading `# Changelog`.
- Write the entry without its `##` heading to `RELEASE_NOTES.txt`, replacing what was there. CI puts it in TestFlight's
  "What to Test".
- Show the person `git diff`.

### 5. Commit and push the branch

- **Ask: push the branch?** Name the branch, the version and the remote.
- Only after a yes:
  ```sh
  git add CHANGELOG.md RELEASE_NOTES.txt package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock \
    src-tauri/gen/apple/project.yml src-tauri/gen/apple/project.push.yml \
    src-tauri/gen/apple/peoples-chat_iOS/Info.plist src-tauri/gen/apple/NotificationService/Info.plist
  git commit -m "Update CHANGELOG for vX.Y.Z"
  npm run version --silent -- --release-only origin/main   # must print true; stop if it prints false
  git push -u origin release/vX.Y.Z
  ```
- A release changes nothing but the version, `CHANGELOG.md` and `RELEASE_NOTES.txt`, so its pull request gets the
  short verify. If the check prints `false`, something else is on the branch: stop and show `git diff --stat origin/main`.
- The person has it reviewed and merged into `main`. Never push to `main`.

### 6. Tag the merged commit

- When it is merged: `git fetch origin`, and find the commit on `origin/main` that has the changelog entry.
- Check it: `git switch --detach <commit>`, then `npm run version -- --check vX.Y.Z`. CI refuses a tag that isn't the version.
- **Ask: tag and push the tag?** Say the commit, the tag, and what the tag starts: builds for every platform; signed store
  builds when their secrets are set; and, when the repository variable `PUBLISH_RELEASES` is `true`, a public GitHub
  release and store uploads. `gh variable get PUBLISH_RELEASES` tells which; if it cannot be read, say so.
- Only after a yes:
  ```sh
  git tag vX.Y.Z <commit>
  git push origin vX.Y.Z
  ```
- Tell the person the tag is pushed, which commit it points to, and where to watch:
  `https://github.com/{owner}/{repo}/actions`.

## If something goes wrong

- A git command fails: show the error and stop.
- The tag exists on the remote: show the error and suggest the next version. Never move or delete a pushed tag, and never
  push with force.
- A version check fails: fix it on a branch with `npm run version`, not by changing the tag.
