import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const repoRoot = resolve(here, '..', '..')
export const runsDir = join(repoRoot, 'runs')
export const serverDir = join(repoRoot, 'server')

/** A run is one uninterrupted session of Astra playing: shots, journal, transcript. */
export function newRunDir(): string {
  const id = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const dir = join(runsDir, id)
  mkdirSync(join(dir, 'shots'), { recursive: true })
  return dir
}

export function ensureDir(p: string): string {
  mkdirSync(p, { recursive: true })
  return p
}
