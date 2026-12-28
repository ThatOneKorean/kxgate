// The running version of KXGate.
//
// The base version comes from package.json. Container images also carry the
// exact build in KXGATE_VERSION (e.g. "0.2.0" for a release, "0.2.0-dev.ab12cd3"
// for a development build) and the commit in KXGATE_REVISION. When running
// from a git checkout, the commit is read from git.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function gitRevision() {
  if (!fs.existsSync(path.join(root, '.git'))) return '';
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 })
      .toString()
      .trim();
  } catch {
    return '';
  }
}

export const version = process.env.KXGATE_VERSION || pkg.version;
export const revision = (process.env.KXGATE_REVISION || gitRevision()).slice(0, 7);
export const versionString = revision && !version.includes(revision) ? `${version} (${revision})` : version;
