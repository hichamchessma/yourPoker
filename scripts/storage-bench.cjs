// Builds and runs tools/storage-bench.ts. A script rather than the one-line esbuild command of the
// other benches because lib/supabase has to be swapped for the in-memory fake (tools/fakes).
const { build } = require('esbuild')
const { spawnSync } = require('child_process')
const path = require('path')

const root = path.join(__dirname, '..')
const out = path.join(root, 'node_modules/.cache/bench-s.mjs')

build({
  entryPoints: [path.join(root, 'tools/storage-bench.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error',
  define: { 'import.meta.env': '{}' },
  plugins: [{
    name: 'fake-supabase',
    setup(b) { b.onResolve({ filter: /\/supabase$/ }, a => a.path.startsWith('.') ? { path: path.join(root, 'tools/fakes/supabase.ts') } : undefined) },
  }],
}).then(() => process.exit(spawnSync(process.execPath, [out], { stdio: 'inherit', cwd: root }).status ?? 1), () => process.exit(1))
