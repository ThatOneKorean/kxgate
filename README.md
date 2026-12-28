# KXGate

**A modern web console for Raritan KX II and Dominion LX KVM-over-IP switches.**
No Java, no applets, and no lowering your browser's security settings.

[![CI](https://github.com/ThatOneKorean/kxgate/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ThatOneKorean/kxgate/actions/workflows/ci.yml)
[![Container image](https://github.com/ThatOneKorean/kxgate/actions/workflows/docker.yml/badge.svg?branch=main)](https://github.com/ThatOneKorean/kxgate/pkgs/container/kxgate)
[![CodeQL](https://github.com/ThatOneKorean/kxgate/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/ThatOneKorean/kxgate/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

The KX II's own client needs an old Java runtime, and only works once you turn Java's
security off and allow TLS 1.0. KXGate replaces it. It is a small Node.js gateway with
its own implementation of Raritan's `e-RIC RFB` console protocol. Your browser talks to
KXGate over modern HTTPS and WebSocket. KXGate makes the legacy TLS 1.0 connection to
the KVM, so nothing else on your machine has to accept TLS 1.0.

```
browser ──HTTPS / WSS──▶ KXGate ──TLS 1.0 · e-RIC RFB──▶ KX II / Dominion LX
```

![Targets on a KVM tab](docs/screenshots/targets.png)

<table>
  <tr>
    <td><img src="docs/screenshots/console.png" alt="Live console" /></td>
    <td><img src="docs/screenshots/add-kvm.png" alt="Adding a KVM, with its certificate shown for confirmation" /></td>
  </tr>
  <tr>
    <td align="center">Live console in the browser</td>
    <td align="center">Adding a KVM: confirm and pin its certificate</td>
  </tr>
</table>

## Features

- **Live console in a canvas.** It decodes Raritan's LRLE hardware video in every mode
  the KVM offers: 15-bit, 7-bit, 4-bit, 16- and 4-level grey, and black and white. Optional
  zlib compression works too.
- **Keyboard.** Keys are sent by physical position, and the target's Num, Caps and Scroll
  Lock lights are shown. There's Ctrl+Alt+Del, the KVM's own hotkey macros, built-in macros,
  and _Type text_, which types a string for you. Chrome and Edge in fullscreen also capture
  Esc, Win and Alt+Tab.
- **Mouse.** Absolute or intelligent mode with mouse sync. Pointer lock gives a single cursor.
  The wheel works.
- **Video tools.** Fit or 1:1 scaling, fullscreen, refresh, auto-sense, colour calibration,
  manual brightness, contrast, clock and phase, screenshots, and live fps and bandwidth.
- **Several KVMs, one tab each.** You add KVMs on the Settings page. Each target shows its
  state: available, in use, offline or no CIM. Targets with outlets attached get power control.
- **Rename targets.** Administrators can rename a target from its card. The new name is
  saved on the KVM itself, so it also shows in the KVM's own interface. Ports with a
  blade chassis, KVM switch, linked outlets or USB profiles are left to the KVM's own page.
- **Its own accounts.** Administrators and users sign in to KXGate, and the KVM logins
  stay on the server, encrypted at rest.
- **Security:** each KVM's certificate is pinned, pages run under a strict Content Security
  Policy, writes are checked for same origin, and repeated failed sign-ins are throttled.
- **Flow control.** If the browser or network falls behind, you get fewer, newer frames
  instead of a growing backlog.

## Quick start

### Docker

```sh
docker run -d --name kxgate --restart unless-stopped \
  -p 8080:8080 \
  -v kxgate-data:/app/data \
  ghcr.io/thatonekorean/kxgate:latest
```

The `kxgate-data` volume holds the accounts, KVMs and encryption key, so they survive
upgrades. To upgrade, pull the new image and recreate the container:

```sh
docker pull ghcr.io/thatonekorean/kxgate:latest
docker rm -f kxgate   # the data volume is kept
# then run the same docker run command again
```

### Docker Compose

Save this as `docker-compose.yml` (it's also in the repository) and run `docker compose up -d`:

```yaml
services:
  kxgate:
    image: ghcr.io/thatonekorean/kxgate:latest
    container_name: kxgate
    restart: unless-stopped
    ports:
      - '8080:8080'
    volumes:
      - kxgate-data:/app/data
      # For built-in HTTPS, mount your certificate and set TLS_CERT / TLS_KEY below:
      # - ./certs:/certs:ro
    # environment:
    #   TLS_CERT: /certs/cert.pem
    #   TLS_KEY: /certs/key.pem

volumes:
  kxgate-data:
```

To upgrade: `docker compose pull && docker compose up -d`.

Images are built for `linux/amd64` and `linux/arm64`. Tags:

| Tag                 | What it is                                             |
| ------------------- | ------------------------------------------------------ |
| `latest`            | The newest release (the `main` branch)                 |
| `1.2.3`, `1.2`, `1` | A specific release, or the newest release in that line |
| `dev`               | The `development` branch: newest changes, less tested  |
| `0.2.0-dev.ab12cd3` | One specific development build                         |
| `sha-ab12cd3…`      | The build of one commit                                |

For a server you don't want to change by surprise, pin a release line such as `0.1` or `1.2`
instead of `latest`.

### From source

Requires Node.js 22 or newer.

```sh
git clone https://github.com/ThatOneKorean/kxgate.git
cd kxgate
npm ci --omit=dev
npm start
```

### First run

1. Open <http://localhost:8080> and create the administrator account.
   Until that account exists, anyone who can reach KXGate could create it, so do this
   right after the first start.
2. Go to **Settings › Add KVM**. Enter the KVM's address and an account on the KVM.
3. KXGate connects and shows the KVM's certificate. Confirm it, and from then on that
   certificate is pinned. KXGate signs in once to check the account, then saves the KVM.
   It appears as a tab.

<img src="docs/screenshots/settings.png" alt="Settings page with KVMs, users and account" width="720" />

## Accounts and KVM logins

- **Administrators** manage KVMs and users. **Users** can open consoles and use power control.
- KXGate signs in to each KVM with the account stored for it and shares that session among
  everyone using KXGate. The session opens when someone needs the KVM, is kept alive while
  in use, and is signed out after 10 minutes idle.
- If a KVM rejects the stored login, KXGate stops retrying, because the KX II locks accounts
  after repeated failures. Use **Try again**, or fix the login in Settings.
- After 5 wrong passwords from one address, sign-in is refused for a minute.
- **Lost the only administrator password?** Stop KXGate, delete `users.json` from the data
  directory, and start it again. The setup page comes back, and your KVMs are kept.

## Configuration

Set these as environment variables, or in a `config.json` next to `package.json`.
Environment variables win.

| Variable               | Default   | Meaning                                                                       |
| ---------------------- | --------- | ----------------------------------------------------------------------------- |
| `LISTEN_HOST`          | `0.0.0.0` | Interface to listen on                                                        |
| `LISTEN_PORT`          | `8080`    | Port to listen on                                                             |
| `TLS_CERT`, `TLS_KEY`  | empty     | Serve HTTPS with this certificate and key (PEM files)                         |
| `DATA_DIR`             | `data`    | Where accounts, KVMs and the encryption key are stored                        |
| `KX_SECRET_KEY`        | empty     | Use this key (32 bytes, base64) instead of `secret.key` in the data directory |
| `SESSION_IDLE_MINUTES` | `720`     | Sign a user out after this long with no page and no console open              |

### Data directory

The data directory holds three files:

- `users.json`: accounts, with scrypt password hashes
- `kvms.json`: KVMs and their logins, with passwords encrypted using AES-256-GCM
- `secret.key`: the key that encrypts those passwords

Back up the whole directory together, and keep it private: `secret.key` decrypts the
stored KVM passwords.

### HTTPS

Keystrokes travel from your browser to KXGate, including passwords you type on targets.
Serve KXGate over HTTPS whenever it is reachable from anything but `localhost`. You can use
the built-in TLS:

```sh
tools/make-cert.sh kxgate.lan 192.168.1.20   # self-signed; or use your own certificate
TLS_CERT=certs/cert.pem TLS_KEY=certs/key.pem npm start
```

Or run it behind a reverse proxy. The proxy has to pass WebSocket upgrades on `/ws/`. With nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 1h;
}
```

Caddy (`reverse_proxy 127.0.0.1:8080`) and Traefik handle WebSockets without extra settings.

## Compatibility

Tested with a Dominion LX (DLX-216), firmware 2.7.0.5, console protocol 01.29, in current
Firefox and Chromium. Other KX II models speak the same protocol and should work. If yours
doesn't, please [open an issue](https://github.com/ThatOneKorean/kxgate/issues) with the
model, the firmware, and the protocol version from the log (`protocol 01.xx`).

Not implemented yet:

- Virtual media (mounting ISOs or drives) and audio
- Serial ports and blade-chassis switching
- Protocol versions older than 01.27, which use some different message layouts

## How it works

| File                           | Role                                                                                                                 |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `src/kx/tls.js`                | Opt-in TLS 1.0 / `AES256-SHA` and certificate pinning, used only for connections to KVMs                             |
| `src/kx/web.js`                | The KVM's web interface: sign-in, port status (parsed without `eval`), power, sign-out                               |
| `src/kx/ports.js`              | Builds the KVM's port settings form to rename a target, and refuses ports whose settings it doesn't fully know       |
| `src/kx/rfb.js`                | e-RIC RFB client: handshake, challenge/response auth, port selection, framebuffer updates, keyboard, mouse and video |
| `src/kx/lrle.js`               | Decoder for Raritan's LRLE hardware encoding and the raw encoding                                                    |
| `src/bridge.js`                | Connects one browser WebSocket to one KVM console. Sends changed areas as deflated RGB, paced by browser acks        |
| `src/kvms.js`                  | KVM list and the shared session to each KVM                                                                          |
| `src/users.js`, `src/store.js` | Accounts (scrypt), and the data directory with encrypted secrets                                                     |
| `src/server.js`                | HTTP(S) server, sign-in, REST API and WebSocket upgrade                                                              |
| `public/`                      | Front end: plain JavaScript, no build step                                                                           |

### Protocol notes

- The console runs over TLS on the KVM's **web port** (443). Port 5000 is the CC-SG
  proxy interface, which KXGate doesn't use.
- Handshake:
  1. The client sends `e-RIC AUTH=`. The KVM answers `e-RIC RFB 01.29\n`, and the client
     echoes it back.
  2. The KVM sends its auth capabilities (msg 32). The client sends an auth request
     (msg 32, method 1 = HTTP session).
  3. The KVM sends a 65-byte challenge (msg 33). The client answers with
     `HEX(MD5|SHA256(challenge[0..63] + pp_session_id))` (msg 33). The KVM confirms (msg 34).
  4. The client sends session init (msg 7) and a port select (msg 137).
  5. The KVM sends its parameters (msg 18), the resolution (msg 128), and the first frame.
- Keys are Raritan position codes (see `public/js/keymap.js`). Bit 15 set means pressed.
- LRLE uses 16×16 tiles of byte codes for copy-above, palette, grey and repeat runs.
  Bits 12–15 of the encoding number give the colour type, and bits 8–11 the zlib level.

## Development

```sh
npm ci
npm run check        # ESLint + Prettier + tests
npm run format       # apply Prettier
npm test             # unit and API tests (no KVM needed)
```

Tools for testing against a real KVM. They read credentials from files, so passwords stay
out of your shell history, and they only watch: no input is sent to targets.

```sh
node tools/snapshot.js <host> <userFile> <passFile> [portName] out.png   # grab one frame
node tools/modes.js <host> <userFile> <passFile> <portName> <outDir>    # every colour mode
node tools/e2e.js http://localhost:8080 <user> <pass> <kvmId> <portName> out.png   # through KXGate
```

**Releasing:** on `development`, bump the version with `npm version minor --no-git-tag-version`
(or `patch` / `major`), and move the `Unreleased` notes in `CHANGELOG.md` under the new
version. CI checks that `package.json`, `package-lock.json` and the changelog agree. Merging
into `main` releases it.

**Branches:** work happens on `development`. `main` is protected: changes reach it by pull
request, and CI has to pass first (lint, tests on Node 22/24/26, dependency audit, Docker
build and smoke test). Each push to `main` publishes `ghcr.io/thatonekorean/kxgate:latest`.

## Versions and releases

KXGate uses [semantic versioning](https://semver.org/). The version in `package.json` is
the single source:

- The running version is shown at the bottom of the **Settings** page and in the first
  log line, e.g. `KXGate 0.1.0 (4f2c9e1)`. The part in brackets is the commit.
- Images carry it as a tag and in the `org.opencontainers.image.version` label.
  Development builds are versioned `X.Y.Z-dev.<commit>`.
- When a new version reaches `main`, CI publishes the image tags, then creates the git tag
  `vX.Y.Z` and a [GitHub release](https://github.com/ThatOneKorean/kxgate/releases) with
  notes from [CHANGELOG.md](CHANGELOG.md). Release tags can't be moved or deleted.

## Security

See [SECURITY.md](SECURITY.md). Please report vulnerabilities privately through GitHub's
**Report a vulnerability** button, not in public issues.

## License

[MIT](LICENSE).

KXGate is an independent project. It is not affiliated with, endorsed by, or supported by
Raritan or Legrand. "Raritan", "Dominion" and "KX II" are trademarks of their owners and are
used here only to describe compatibility.
