import 'dotenv/config'

function str(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback
  if (v === undefined) throw new Error(`Missing required env var ${name} (see .env.example)`)
  return v
}

function num(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) throw new Error(`Env var ${name} is not a number: ${raw}`)
  return n
}

export const config = {
  openrouter: {
    apiKey: str('OPENROUTER_API_KEY', ''),
    model: str('ASTRA_MODEL', 'anthropic/claude-sonnet-5'),
    compactModel: str('ASTRA_COMPACT_MODEL', 'anthropic/claude-haiku-4.5'),
    siteUrl: process.env.OPENROUTER_SITE_URL ?? '',
    siteName: process.env.OPENROUTER_SITE_NAME ?? 'astra-plays-minecraft',
  },
  mc: {
    host: str('MC_HOST', '127.0.0.1'),
    port: num('MC_PORT', 25565),
    version: str('MC_VERSION', '1.21.4'),
    username: str('MC_USERNAME', 'Astra'),
  },
  rcon: {
    host: str('RCON_HOST', '127.0.0.1'),
    port: num('RCON_PORT', 25575),
    password: str('RCON_PASSWORD', 'astra'),
  },
  harness: {
    tickMode: (['strict', 'live', 'think'].includes(str('TICK_MODE', 'think'))
      ? str('TICK_MODE', 'think')
      : 'think') as 'think' | 'strict' | 'live',
    // How long the head takes to sweep to a new angle. Real time, not game time:
    // turning happens under freeze, so this costs nothing in game.
    lookMs: num('LOOK_MS', 500),
    actionTimeoutMs: num('ACTION_TIMEOUT_S', 20) * 1000,
    ticksPerStep: num('TICKS_PER_STEP', 20),
    shotWidth: num('SHOT_WIDTH', 768),
    shotHeight: num('SHOT_HEIGHT', 512),
    viewerPort: num('VIEWER_PORT', 3007),
    contextTurns: num('CONTEXT_TURNS', 12),
    compactEvery: num('COMPACT_EVERY', 25),
    maxTurns: num('MAX_TURNS', 0),
    // Told to Astra verbatim in the prompt, so these must be the real numbers.
    // Embodied: Astra gets a picture and a crosshair, not a coordinate list.
    // It has to aim at what it wants, the way a person does. Set false to
    // restore the assisted mode (block coordinates, pathfinding, auto-aim).
    embodied: (process.env.EMBODIED ?? 'true').toLowerCase() !== 'false',
    notesCap: num('NOTES_CAP', 60),
    compactTargetWords: num('COMPACT_TARGET_WORDS', 300),
  },
}

export type Config = typeof config
