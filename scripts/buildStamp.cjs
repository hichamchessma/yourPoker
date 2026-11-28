// Build stamp injected into the renderer via vite `define` (shared by the web and
// Electron configs): package version + short commit id. Vercel exposes the commit
// as an env var; locally we ask git; anything else falls back to "dev".
const { execSync } = require('child_process')
const { version } = require('../package.json')

function buildId() {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA
  if (sha) return sha.slice(0, 7)
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return 'dev'
  }
}

module.exports = {
  __APP_VERSION__: JSON.stringify(version),
  __BUILD_ID__: JSON.stringify(buildId())
}
