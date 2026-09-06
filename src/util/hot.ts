import { existsSync, statSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { log } from './log.js'

/**
 * Re-imports a module when its file changes on disk.
 *
 * The panel and the cockpit are servers that own child processes: the Minecraft
 * server, a run in progress, replay servers. Restarting the panel to see a CSS
 * change takes all of those down with it, which makes editing the UI far more
 * expensive than it should be.
 *
 * ESM caches by URL, so a fresh query string is a fresh module. That leaks the
 * old instance, which would be a real problem in a long-lived server and is not
 * one here: it happens only when a source file actually changed, on a local tool,
 * and the module in question is a single function returning a string.
 */
export function hotModule<T>(moduleUrl: string, pick: (mod: any) => T): () => Promise<T> {
  // Under tsx the specifier is ./page.js while the file on disk is ./page.ts, so
  // stat-ing the specifier finds nothing and the module silently never reloads.
  // Resolve to whichever actually exists before watching it.
  const path = resolveSource(fileURLToPath(moduleUrl))
  let cached: T | null = null
  let seenMtime = -1

  return async () => {
    let mtime = seenMtime
    try {
      mtime = statSync(path).mtimeMs
    } catch {
      // File went away mid-edit; keep serving what we already have.
    }

    if (cached !== null && mtime === seenMtime) return cached

    const url = `${pathToFileURL(path).href}?v=${mtime}`
    const mod = await import(url)
    if (cached !== null) log.info(`reloaded ${path.split(/[\\/]/).pop()}`)

    cached = pick(mod)
    seenMtime = mtime
    return cached
  }
}

/** The .ts a .js specifier stands for when running under tsx, if it exists. */
function resolveSource(path: string): string {
  if (existsSync(path)) return path
  const ts = path.replace(/\.js$/, '.ts')
  return existsSync(ts) ? ts : path
}
