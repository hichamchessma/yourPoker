// Build stamp injected into the renderer via vite `define` (shared by the web and
// Electron configs): package version + short commit id. Vercel exposes the commit
// as an env var; locally we ask git; anything else falls back to "dev".
// ES imports only: Vite loads its config as CommonJS, electron-vite bundles its own as ESM,
// where a `require('child_process')` fails ("Dynamic require of … is not supported").
import { execSync } from 'node:child_process'
import { version } from '../package.json'

function buildId(): string {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA
  if (sha) return sha.slice(0, 7)
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return 'dev'
  }
}

export const buildStamp = {
  __APP_VERSION__: JSON.stringify(version),
  __BUILD_ID__: JSON.stringify(buildId())
}
