#!/bin/sh
# Create a self-signed certificate for serving the console over HTTPS.
# Usage: tools/make-cert.sh [extra-hostname-or-ip ...]
set -eu
dir="$(dirname "$0")/../certs"
mkdir -p "$dir"
san="DNS:localhost,IP:127.0.0.1"
for h in "$@"; do
  case "$h" in
    *[!0-9.]*) san="$san,DNS:$h" ;;
    *) san="$san,IP:$h" ;;
  esac
done
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 825 \
  -subj "/CN=kxgate" -addext "subjectAltName=$san" \
  -keyout "$dir/key.pem" -out "$dir/cert.pem"
chmod 600 "$dir/key.pem"
echo "Wrote $dir/cert.pem and $dir/key.pem ($san)"
echo 'Set TLS_CERT=certs/cert.pem and TLS_KEY=certs/key.pem in config.json.'
