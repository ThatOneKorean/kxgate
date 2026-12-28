// Gateway settings: environment variables, optionally seeded from config.json
// next to package.json. Environment variables win.
//
// KVMs and web UI accounts are not configured here: they are managed on the
// Settings page and stored in the data directory (DATA_DIR).

import path from 'node:path';
import { root, configPath, readConfigFile } from './config-file.js';

export { configPath, readConfigFile };

const file = readConfigFile();
const env = (k, d) => process.env[k] ?? file[k] ?? d;

export const config = {
  root,
  dataDir: path.resolve(root, env('DATA_DIR', 'data')),
  listenHost: env('LISTEN_HOST', '0.0.0.0'),
  listenPort: Number(env('LISTEN_PORT', 8080)),
  tlsCert: env('TLS_CERT', ''),
  tlsKey: env('TLS_KEY', ''),
  sessionIdleMinutes: Number(env('SESSION_IDLE_MINUTES', 720)),
};
