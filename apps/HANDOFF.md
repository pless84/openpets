# Handoff — OpenPets fork: notification mirror + speech bubble settings

**Goal:** Personal OpenPets variant (fork of OpenPetsHQ/openpets) that shows Linux desktop notifications on the pet and has adjustable speech bubble size/duration.

## Done this session
- Forked to `pless84/openpets`. Branch `feat/notification-mirror-bubble-settings`, commit `5c2c535`, pushed. No PR opened (create link: https://github.com/pless84/openpets/pull/new/feat/notification-mirror-bubble-settings).
- New: `apps/desktop/src/desktop-notification-mirror.ts` (owns `dbus-monitor --session` child, Linux only, off by default) and `desktop-notification-mirror-core.ts` (pure parse/format/filter). Settings → Desktop Notifications.
- New prefs `bubbleScale` (0.85/1/1.2/1.4, capped by `getEffectiveBubbleScale` in `pet-window-shape.ts`) and `bubbleDurationScale` (0.6–2.5×, in `pet-transient-policy.ts`). Settings → Pet Behavior.
- Tests: `tests/desktop-notification-mirror-core.test.ts`, extra cases in `pet-window-shape.test.ts` and `preference-patch.test.ts`. Full desktop suite passed. Docs: `docs/desktop.md`, `apps/desktop/src/codemap.md`.
- Code review done; fixed per-run teardown, LAN-away guard, backoff, ENOENT, emoji-safe truncation, Enter-to-save.

## In progress
- Nothing uncommitted (only stray `.omc/`, ignore it).
- Not verified on screen: the bubble size/duration settings UI and how Large/Huge bubbles look.

## Desktop-machine-only state (not on the laptop)
- `~/AppImages/openpets.appimage` = fork build; official saved as `~/AppImages/openpets-official-4.1.0.appimage`.
- `~/.config/@open-pets/desktop/openpets-state.json` has `notificationMirrorEnabled: true` (backup: `openpets-state.before-fork.json`).
- Old systemd forwarder `openpets-notify-forwarder.service` disabled; files in `~/Projects/private/openpets/notify-forwarder/`.

## Next steps (laptop)
1. `gh repo clone pless84/openpets && cd openpets && git checkout feat/notification-mirror-bubble-settings && git submodule update --init --recursive && pnpm install`.
2. `pnpm build && pnpm --filter @open-pets/desktop test`.
3. Run `pnpm dev:desktop`, open Settings, check bubble size/duration and notifications sections; send `notify-send -a Test "Hello"`.
4. To package: in `apps/desktop`: `node scripts/clean-package-output.cjs && pnpm exec electron-builder --linux AppImage` → `dist-electron/OpenPets-4.1.0-linux-x86_64.AppImage`.

## Open questions
- Open an upstream PR to OpenPetsHQ/openpets, or keep it fork-only?

## Gotchas
- `plugins/official/openpets.system-resources` is a git submodule; without it `packaging-contract.test` fails and stops the suite.
- SSH push to GitHub fails on the desktop; push with `git -c 'credential.helper=!gh auth git-credential' push https://github.com/pless84/openpets.git <branch>` and `GH_TOKEN` for pless84.
- `pet-transient-policy.ts` imports Electron, so it can't be unit-tested in plain Node.
- Upgrading upstream means merging `upstream/main` and rebuilding; no auto-updates on the fork build.
- Never `pkill -f <appimage path>` from a shell whose command line contains that path: it kills the shell. Stop by PID.
