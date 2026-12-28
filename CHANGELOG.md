# Changelog

All notable changes to KXGate are listed here. Versions follow
[Semantic Versioning](https://semver.org/). Each version that reaches `main` is
released automatically as a GitHub release and as container image tags.

## [Unreleased]

## [0.2.0] - 2026-12-28

### Added

- Administrators can rename targets. The name is changed on the KVM itself, and
  KXGate refuses ports whose settings it can't resend unchanged.

## [0.1.0] - 2026-12-28

First release.

### Added

- Native e-RIC RFB console client (protocol 01.29): LRLE video in every colour mode,
  keyboard with LED state, absolute, intelligent and relative mouse, macros, _Type text_,
  video adjustment, screenshots and fullscreen.
- Web UI accounts (administrators and users) with a first-run setup page.
- Settings page to add, edit, reorder and remove KVMs, with certificate confirmation and
  pinning. Each KVM gets its own tab.
- KVM logins stored encrypted (AES-256-GCM). One shared session per KVM, signed in on
  demand and signed out when idle.
- Power control for targets with outlets.
- Container image for `linux/amd64` and `linux/arm64`, Docker Compose file.

[Unreleased]: https://github.com/ThatOneKorean/kxgate/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/ThatOneKorean/kxgate/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/ThatOneKorean/kxgate/releases/tag/v0.1.0
