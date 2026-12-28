# Security policy

KXGate sits between browsers and KVM switches, so security problems in it matter.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting instead:
**Security › Report a vulnerability** on this repository. Include the version or
commit, what an attacker could do, and steps to reproduce.

You should get a reply within a week. Fixes are released from `main` and published as
a new container image.

## Scope notes

- The KX II only speaks TLS 1.0. KXGate accepts that **only** on its own connections to
  the KVMs you add, and pins each KVM's certificate. Reports about the legacy protocol
  itself are out of scope unless KXGate makes them worse.
- Run KXGate behind HTTPS (built-in `TLS_CERT`/`TLS_KEY`, or a reverse proxy) whenever it
  is reachable from anything but `localhost`.
- Keep the data directory private: it holds the key that decrypts stored KVM passwords.
