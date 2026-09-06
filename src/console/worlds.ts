import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { serverDir } from '../util/paths.js'
import { log } from '../util/log.js'

const PROPS = join(serverDir, 'server.properties')
const WORLD = join(serverDir, 'world')

export interface WorldInfo {
  exists: boolean
  seed: string
  levelName: string
  /** Worlds retired by "new world", newest first. */
  archived: string[]
}

function readProps(): Map<string, string> {
  const map = new Map<string, string>()
  if (!existsSync(PROPS)) return map
  for (const line of readFileSync(PROPS, 'utf8').split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue
    const i = line.indexOf('=')
    if (i === -1) continue
    map.set(line.slice(0, i), line.slice(i + 1))
  }
  return map
}

function writeProps(map: Map<string, string>): void {
  const body = [...map].map(([k, v]) => `${k}=${v}`).join('\n')
  // Java reads .properties as ISO-8859-1, so a BOM would corrupt the first key.
  writeFileSync(PROPS, `${body}\n`, { encoding: 'utf8' })
}

export function worldInfo(): WorldInfo {
  const props = readProps()
  const levelName = props.get('level-name') ?? 'world'
  return {
    exists: existsSync(join(serverDir, levelName)),
    seed: props.get('level-seed') ?? '',
    levelName,
    archived: listArchived(),
  }
}

function listArchived(): string[] {
  try {
    return readdirSync(serverDir)
      .filter((n) => n.startsWith('world.retired-'))
      .sort()
      .reverse()
  } catch {
    return []
  }
}

/**
 * Retires the current world and sets the seed for the next one.
 *
 * The old world is renamed rather than deleted. A world is the only part of a
 * run that cannot be regenerated, and "new world" is one click away from
 * destroying a session someone cared about.
 *
 * The server must be stopped first: it holds the region files open, and a rename
 * under a live server produces a half-copied world that will not load.
 */
export async function newWorld(seed: string, serverRunning: boolean): Promise<{ archived: string | null }> {
  if (serverRunning) {
    throw new Error('Stop the Minecraft server before creating a new world.')
  }

  const props = readProps()
  const levelName = props.get('level-name') ?? 'world'
  const current = join(serverDir, levelName)

  let archived: string | null = null
  if (existsSync(current)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const target = join(serverDir, `world.retired-${stamp}`)
    renameSync(current, target)
    archived = `world.retired-${stamp}`
    log.info(`retired the old world to ${archived}`)
  }

  // An empty seed means "let Minecraft pick one", which is the usual case.
  if (seed.trim()) props.set('level-seed', seed.trim())
  else props.delete('level-seed')
  writeProps(props)

  log.info(seed.trim() ? `next world will use seed ${seed.trim()}` : 'next world will use a random seed')
  return { archived }
}

/** Permanently removes one retired world. */
export async function deleteArchived(name: string): Promise<void> {
  if (!/^world\.retired-[0-9T-]+$/.test(name)) {
    throw new Error(`Refusing to delete "${name}": not a retired world.`)
  }
  await rm(join(serverDir, name), { recursive: true, force: true })
  log.info(`deleted ${name}`)
}

export function serverInstalled(): boolean {
  return existsSync(join(serverDir, 'jar-path.txt')) && existsSync(join(serverDir, 'eula.txt'))
}
