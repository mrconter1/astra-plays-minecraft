// Finishes an install that `npm install` alone cannot.
//
// npm blocks package install scripts by default in this setup, so node-canvas
// (a native dependency of prismarine-viewer) never fetches its prebuilt binary,
// and Playwright never downloads a browser. Both are needed before the harness
// can render a single frame.

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const require = createRequire(import.meta.url)

function run(cmd, args, cwd) {
  console.log(`> ${cmd} ${args.join(' ')}`)
  execFileSync(cmd, args, { cwd, stdio: 'inherit' })
}

// --- node-canvas -------------------------------------------------------------
try {
  require('canvas')
  console.log('canvas: already working')
} catch {
  const canvasDir = join(root, 'node_modules', 'canvas')
  const prebuild = join(root, 'node_modules', 'prebuild-install', 'bin.js')
  if (!existsSync(canvasDir)) throw new Error('canvas is not installed; run npm install first')
  console.log('canvas: fetching prebuilt binary')
  run(process.execPath, [prebuild, '-r', 'napi'], canvasDir)
  require('canvas')
  console.log('canvas: OK')
}

// --- playwright browser ------------------------------------------------------
console.log('playwright: ensuring chromium is present')
run(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['playwright', 'install', 'chromium'], root)

console.log('\nSetup complete. Next: npm run server:install -- -AcceptEula')
