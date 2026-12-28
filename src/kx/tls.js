// TLS settings for talking to legacy Raritan firmware.
//
// The KX II / Dominion LX web server and console endpoint only speak TLS 1.0
// with AES256-SHA. Modern OpenSSL refuses that by default, so we opt in here,
// for this one connection only. Nothing else in the process (and nothing in the
// browser) has to lower its security settings.

import crypto from 'node:crypto';
import tls from 'node:tls';

export function legacyTlsOptions(host, port) {
  return {
    host,
    port,
    servername: undefined, // device has no SNI support; avoid sending an IP as SNI
    minVersion: 'TLSv1',
    maxVersion: 'TLSv1.2',
    ciphers: 'ALL:@SECLEVEL=0',
    secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
    // The device ships a self-signed "Raritan KVM" certificate. We check it
    // against a pinned fingerprint when one is configured (see checkPin).
    rejectUnauthorized: false,
  };
}

/**
 * Verify the peer certificate against KX_CERT_SHA256 (if set).
 * Returns the observed fingerprint.
 */
export function checkPin(socket, pinned) {
  const cert = socket.getPeerCertificate();
  const fp = cert?.fingerprint256 ?? '';
  if (pinned) {
    const norm = (s) => s.replace(/[^0-9a-f]/gi, '').toLowerCase();
    if (norm(fp) !== norm(pinned)) {
      socket.destroy();
      throw new Error(`KVM certificate fingerprint mismatch (got ${fp})`);
    }
  }
  return fp;
}

export function connectLegacyTls(host, port, config = {}) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect(legacyTlsOptions(host, port));
    const onErr = (e) => reject(e);
    sock.once('error', onErr);
    sock.once('secureConnect', () => {
      sock.off('error', onErr);
      try {
        checkPin(sock, config.certSha256);
      } catch (e) {
        return reject(e);
      }
      sock.setNoDelay(true);
      resolve(sock);
    });
    sock.setTimeout(15000, () => sock.destroy(new Error('TLS connect timeout')));
    sock.once('secureConnect', () => sock.setTimeout(0));
  });
}
