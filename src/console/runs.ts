import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { runsDir } from '../util/paths.js'

export interface RunSummary {
  id: string
  path: string
  startedAt: string
  turns: number
  goal: string
  notes: number
  cost: number
  model: string
  lastAction: string
  lastResult: string
  health: number | null
  /** Replayable in-game only if the world was snapshotted before play began. */
  replayable: boolean
  hasTrack: boolean
  shots: number
  /** Why the run stopped, once it has. Empty while it is still going. */
  endedBecause: string
}

export interface RunDetail extends RunSummary {
  summary: string
  noteList: string[]
  turnList: {
    turn: number
    thought: string
    action: string
    args: Record<string, unknown>
    result: string
    health: number
    food: number
    cost: number
  }[]
}

function readJson<T>(path: string, fallback: T): T {
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback
  } catch {
    return fallback
  }
}

function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return []
  try {
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as T)
  } catch {
    return []
  }
}

function countFiles(dir: string): number {
  try {
    return existsSync(dir) ? readdirSync(dir).length : 0
  } catch {
    return 0
  }
}

/** Every run on disk, newest first. Cheap enough to call on every page load. */
export function listRuns(): RunSummary[] {
  if (!existsSync(runsDir)) return []

  const out: RunSummary[] = []
  for (const name of readdirSync(runsDir)) {
    const path = join(runsDir, name)
    try {
      if (!statSync(path).isDirectory()) continue
    } catch {
      continue
    }
    // A directory only counts as a run once it has a journal to show.
    if (!existsSync(join(path, 'journal.jsonl'))) continue
    out.push(summarise(name, path))
  }

  return out.sort((a, b) => b.id.localeCompare(a.id))
}

function summarise(id: string, path: string): RunSummary {
  const state = readJson(join(path, 'state.json'), {
    goal: '',
    notes: [] as string[],
    lastTurn: 0,
  })
  const usage = readJson(join(path, 'usage.json'), { cost: 0, model: '', endedBecause: '' })
  const journal = readJsonl<{
    turn: number
    at: string
    action: string
    result: string
    health: number
    cost: number
  }>(join(path, 'journal.jsonl'))

  const last = journal[journal.length - 1]
  // usage.json is only written when a run ends, so a live run's cost has to be
  // summed from the journal instead.
  const cost = usage.cost || journal.reduce((n, t) => n + (t.cost || 0), 0)

  return {
    id,
    path,
    startedAt: journal[0]?.at ?? id,
    turns: journal.length,
    goal: state.goal ?? '',
    notes: state.notes?.length ?? 0,
    cost,
    model: usage.model ?? '',
    lastAction: last?.action ?? '',
    lastResult: last?.result ?? '',
    health: last?.health ?? null,
    replayable: existsSync(join(path, 'world-start')),
    hasTrack: existsSync(join(path, 'track.jsonl')),
    shots: countFiles(join(path, 'shots')),
    endedBecause: usage.endedBecause ?? '',
  }
}

export function runDetail(id: string): RunDetail | null {
  const path = join(runsDir, id)
  if (!existsSync(join(path, 'journal.jsonl'))) return null

  const state = readJson(join(path, 'state.json'), { notes: [] as string[], summary: '' })
  const turnList = readJsonl<RunDetail['turnList'][number]>(join(path, 'journal.jsonl'))

  return {
    ...summarise(id, path),
    summary: state.summary ?? '',
    noteList: state.notes ?? [],
    turnList,
  }
}

/** Guards against a crafted id escaping runs/ via .. or an absolute path. */
export function isSafeRunId(id: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(id) && !id.startsWith('.')
}
