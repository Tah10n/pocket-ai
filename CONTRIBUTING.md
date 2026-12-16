# Contributing to Pocket AI

Thanks for contributing. This document explains how to report issues, propose changes, and prepare contributions that are practical to review and maintain.

## Code of conduct

All participation in this project is expected to follow the [Code of Conduct](./CODE_OF_CONDUCT.md).

## Repository scope

This repository contains the Pocket AI app, supporting documentation, and project scripts.

If you plan to work on a non-trivial change, open an issue first so the scope, constraints, and expected outcome are clear before implementation starts.

## Ways to contribute

Contributions that help most:

- Bug reports with clear reproduction steps
- Feature requests grounded in a real user problem
- Documentation improvements
- Focused fixes with tests or verification notes
- UI feedback with screenshots or screen recordings

## Before opening an issue

Please:

- Search existing issues and pull requests first
- Reproduce the problem on the latest code you can access
- Keep one problem or proposal per issue when possible
- Use a clear title that describes the user-facing problem
- Use GitHub Discussions for troubleshooting questions, Q&A, and early brainstorming

## Reporting bugs

Good bug reports reduce review time significantly. Include:

- Device model and platform
- OS version
- App version, commit, or branch if known
- Exact reproduction steps
- Expected result
- Actual result
- Screenshots, logs, or recordings when relevant
- Model name and source if the issue is model-specific

If the problem is intermittent, say so and describe the failure rate or the conditions that seem to trigger it.

## Requesting features

Feature requests are most useful when they explain:

- The problem you are trying to solve
- Who benefits from the change
- What behavior you expect
- Why the current behavior is insufficient
- Any alternatives you considered

## Contribution workflow

For most code changes, the expected workflow is:

1. Fork the repository.
2. Create a focused branch from `main`.
3. Make one logical change at a time.
4. Run the relevant checks locally.
5. Commit with a clear message.
6. Open a pull request to `main` with a **Conventional Commit-style PR title** (required).
7. Complete the [pull request template](./.github/PULL_REQUEST_TEMPLATE.md).

## Development setup

Pocket AI is a native Expo / React Native project. A native development environment is required for local inference features.

### Prerequisites

- Node.js 20.19.4+ and npm
- Android Studio for Android work
- Xcode for iOS work
- A working native toolchain for Expo native builds

### Install dependencies

```bash
npm install
```

### Dependency and security updates

If your contribution updates packages:

- Start with `npm audit`, `npm outdated`, or `npm ls <package>` to confirm whether the issue is direct or transitive.
- For Expo-managed packages, prefer supported versions and run `npx expo install --fix` after changing them.
- Treat `expo` and `react-native` upgrades as dedicated, higher-risk PRs.
- Avoid `npm audit fix --force` unless maintainers explicitly ask for that trade-off.
- Avoid force-pinning unsupported transitive Expo toolchain dependencies just to silence audit output.
- Choose the dependency verification route in [Quality checks](#quality-checks); the Android aggregate replaces the base aggregate rather than following it.
- If an advisory remains in Expo-managed transitive dependencies, mention that explicitly in the PR instead of forcing a risky workaround.

### Run locally

```bash
npm start
```

```bash
npm run android
```

The Android launcher prefers a connected phone and falls back to a running or available
emulator when no phone is connected. Pass `--emulator` to force emulator use or
`--serial <serial>` to select an exact target.

```bash
npm run ios
```

## Quality checks

Choose the smallest route that covers the changed surface. These are alternatives, not a sequence of commands. Run commands from the package root.

| Change | Required verification |
| --- | --- |
| Documentation only | Review changed claims, relative links, and paths; no app test/build gate unless executable examples or tooling changed. |
| Bounded TypeScript logic, tests, or local styling | Focused Jest checks for affected behavior, `npm run typecheck`, and `npm run lint`. Add the relevant device/visual check below for visible behavior. |
| Cross-layer behavior, dependencies, native configuration, or build tooling | `npm run verify:mobile-change`, plus affected device scenarios when native or visible behavior changes. |
| Base verification plus Android runtime behavior | `npm run verify:mobile-change:android` instead of the base aggregate; add other affected packs only when needed. |
| Release work | Follow the release checklist and `npm run verify:release`, including its required native/build evidence. |

`verify:mobile-change` includes `anydoc:verify`, typecheck, lint, and the full Jest suite. The Android aggregate includes that entire gate plus the fail-closed `runtime` pack. If the base gate already passed for unchanged source, dependencies, and configuration, run `npm run android:scenarios:runtime` directly instead of repeating the aggregate. Targeted tests during development provide fast feedback; do not rerun successful checks solely for commit preparation or a prose-only report update. Rerun checks whose inputs changed, and still satisfy required PR/CI checks on the submitted revision.

When a coverage report is required, `npm run coverage` replaces `npm test` for that run. For a full deterministic gate with coverage, run `anydoc:verify`, typecheck, lint, and coverage once each instead of also running `verify:mobile-change`. Coverage output is written to `coverage/`.

Visible UI changes require inspection of the affected screen/flow, including a screenshot; a local copy or spacing change does not by itself require every scenario pack. Navigation, native-module, storage, download, and model-execution changes require the affected device scenarios and native evidence; JS tests or an app launch do not establish native inference correctness. Preserve security regression checks, fail-on-skip requirements, and release acceptance gates. If execution is unavailable or not authorized, report the missing check and residual risk as unverified; do not mark that acceptance gate passed. Reuse existing authorization within its scope and request only missing authorization before resource-intensive device/build work.

The Android aggregate expects a connected phone by default. Use explicit `:emulator` scripts only when emulator coverage is intended. Reuse a verified current build with `--skip-build` when supported; rebuild when native inputs or APK provenance changed.

Android scenario packs are intentionally small. The default pack is `core` (`home-smoke`, `bottom-tabs`, `new-chat-cta`); use `catalog` for live model-catalog checks such as `variant-picker-smoke`, `dependency-ui` for styling dependency changes, `runtime` for i18n or state changes, `storage` for Storage Manager or cache-clear changes, `documents` for the heavyweight synthetic document release matrix, `branch-regeneration` for the destructive prepared 15-step branch replacement matrix, `native` for Expo or native-module changes, `extended` for the broader stable pass without live catalog smoke, and `all` only for targeted investigation. The `storage`, `documents`, `document-benchmark`, and `branch-regeneration` packs are intentionally excluded from `all`:

```bash
npm run android:scenarios -- --pack catalog
npm run android:scenarios -- --pack dependency-ui
npm run android:scenarios -- --pack runtime
npm run android:scenarios:storage -- --skip-build
npm run android:scenarios:documents
npm run android:scenarios:branch-regeneration -- --fail-on-skip
npm run android:scenarios -- --pack native
```

In GitHub PRs, `Run Android checks` runs the fail-closed `runtime` pack by default. `Run Android scenarios` keeps the legacy extended pack. `Run Android document pack` or the `android-pack-documents` label runs the release document pack with synthetic fixtures and a commit-pinned public QA model; the shipping-build guard rejects that QA bootstrap from distributable builds. Maintainers can also apply `android-pack-all`, `android-pack-native`, `android-pack-runtime`, `android-pack-dependency-ui`, `android-pack-catalog`, or `android-pack-extended`. The `document-benchmark` pack remains an explicit maintainer/device command, and `documents` remains excluded from `android-pack-all`. If multiple pack labels are present, CI uses the first match in this priority order: `android-pack-all`, `android-pack-documents`, `android-pack-native`, `android-pack-runtime`, `android-pack-dependency-ui`, `android-pack-catalog`, then `android-pack-extended`.

The destructive `branch-regeneration` pack is local-only and is never dispatched by GitHub Actions. Run it with `--fail-on-skip` from a trusted maintainer workstation connected to a disposable device that contains a loaded local model plus the prepared fixture and sentinel conversations. Missing device, model, fixture, or provenance preconditions must fail the local run. A successful run destroys the prepared conversations, so reprepare the device before running it again. Use `android-pack-catalog` for hosted live catalog checks such as `variant-picker-smoke`; keep performance scenarios targeted via `--scenario <id>` unless `android-pack-all` is selected.

## Localization

When a change adds or edits user-facing copy:

- Add translation keys to both [`src/i18n/locales/en.json`](./src/i18n/locales/en.json) and [`src/i18n/locales/ru.json`](./src/i18n/locales/ru.json)
- Render copy through `useTranslation()` and `t(...)` instead of inline literals
- Keep pluralized keys complete for both locales
- Run the focused [`__tests__/i18n/translations.test.ts`](./__tests__/i18n/translations.test.ts) check, or use its result from the selected full Jest gate; do not run another full suite just for locale parity.

Avoid landing mixed-language UI or English-only strings in translated screens.

## PR titles (required)

This repository uses **squash merge** and **automated releases** (Release Please).

That means the **PR title** must follow the [Conventional Commits](https://www.conventionalcommits.org/) format so versioning and changelog can be generated automatically:

- `feat`: new user-facing behavior
- `fix`: bug fixes or regressions
- `docs`: documentation-only changes
- `test`: test coverage or test-only changes
- `refactor`: internal restructuring without intended behavior change
- `chore`: tooling, configuration, or maintenance work

Examples:

- `feat: add storage warning before large model download`
- `fix: prevent duplicate conversation restore on app launch`
- `docs: clarify Android release setup`

Notes:

- Scopes are optional (`feat(ui): ...` is fine, but not required).
- Dependabot PRs are exempt from the title rule.

## Code and documentation expectations

Please keep changes:

- Focused on a single logical improvement
- Consistent with the existing project structure and naming
- Backed by tests when behavior changes
- Backed by updated documentation when public behavior or setup changes

Avoid unrelated refactors in the same pull request unless they are necessary to make the fix safe.

## Pull request guidelines

Before opening a pull request:

- Follow the [pull request template](./.github/PULL_REQUEST_TEMPLATE.md)
- Link the related issue if one exists
- Explain the problem and the chosen approach
- List the checks you ran
- Include screenshots for UI changes
- Call out platform-specific impact
- Note any localization, migration, or model-compatibility impact
- Keep the diff as small as reasonably possible

Pull requests that are easier to review usually:

- Solve one problem
- Include verification notes
- Avoid unnecessary formatting churn
- Add or update tests near the changed behavior

## Review and merge process

All pull requests are reviewed against product fit, maintenance cost, correctness, and release risk.

Maintainers may:

- Request revisions before merge
- Ask to narrow or split a large pull request
- Close changes that are stale, duplicate existing work, or do not fit the current roadmap

Keeping pull requests focused and well-verified gives them the best chance of moving quickly.

## Security and sensitive reports

Do not post secrets, access tokens, private keys, or detailed exploit instructions in public issues.

If you believe you found a security vulnerability:

- Follow the reporting policy in [SECURITY.md](./SECURITY.md)
- Use GitHub private vulnerability reporting as the primary disclosure channel when it is available
- Otherwise open a minimal issue without exploit details and ask for a private follow-up

If you have a question, design idea, or early product discussion instead of a confirmed bug or scoped feature request, use [GitHub Discussions](https://github.com/Tah10n/pocket-ai/discussions) instead of Issues.

## Community expectations

Be respectful, specific, and constructive. Assume good intent, keep feedback technical, and focus on improving the product. If a discussion becomes heated or unproductive, step back and return to the issue with concrete technical context.

## License

By contributing to this repository, you agree that your contributions will be licensed under the [MIT License](./LICENSE).
