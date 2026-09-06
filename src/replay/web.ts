import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import express from 'express'
import { Server as SocketServer, type Socket } from 'socket.io'
import mcDataLoader from 'minecraft-data'
import { config } from '../config.js'
import { log } from '../util/log.js'
import { Timeline, type Clock } from './timeline.js'
import { replayPage } from './web-page.js'

const require_ = createRequire(import.meta.url)

const FRAME_MS = 50
const GHOST_ID = 424242

export interface WebReplayOptions {
  runDir: string
  port?: number
  clock?: Clock
  speed?: number
  /** Chunks loaded around the area the run actually covered. */
  padChunks?: number
}

/**
 * Replays a run in a browser, with a free orbit camera and no Minecraft client.
 *
 * The world comes straight out of the run's own snapshot via the Anvil region
 * files, so this needs no server running at all: point it at a run directory and
 * it renders. The ghost is pushed as an entity each frame and the camera follows
 * it, which is what makes orbiting work without any special support.
 *
 * The tradeoff against the in-game replay is fidelity of feel: this is a
 * lightweight three.js view, not the game. What it buys is that a run is
 * watchable from a URL by someone with no client and no server.
 */
export async function serveWebReplay(opts: WebReplayOptions): Promise<void> {
  const timeline = new Timeline(opts.runDir)
  if (timeline.isEmpty) {
    throw new Error(
      `${opts.runDir} has no track.jsonl, so there is nothing to replay. ` +
        `Runs recorded before the recorder existed cannot be replayed.`,
    )
  }

  const port = opts.port ?? 3010
  const version = config.mc.version
  const mcData = mcDataLoader(version)

  // The viewer package ships its own textures and bundle; we serve them as-is
  // and only replace the page around them.
  const viewerPublic = join(dirname(require_.resolve('prismarine-viewer')), 'public')

  const world = await openSnapshot(opts.runDir, version)

  const app = express()
  app.get('/', (_req, res) => {
    res.type('html').send(replayPage(timeline, opts.clock ?? 'game', opts.speed ?? 1))
  })
  app.use(express.static(viewerPublic))

  const http = createServer(app)
  const io = new SocketServer(http, { path: '/socket.io' })

  const state = {
    clock: opts.clock ?? ('game' as Clock),
    speed: opts.speed ?? 1,
    playing: true,
    playhead: 0,
    firstPerson: false,
    appliedThrough: -1,
  }

  const bounds = trackBounds(timeline)
  const pad = opts.padChunks ?? 4

  io.on('connection', (socket: Socket) => {
    log.info('viewer connected')
    socket.emit('version', version)

    void sendChunks(socket)

    socket.on('control', (msg: { type: string; value?: number | string }) => {
      applyControl(msg)
      broadcastState()
    })
  })

  async function sendChunks(socket: Socket): Promise<void> {
    let sent = 0
    for (let cx = bounds.minCx - pad; cx <= bounds.maxCx + pad; cx++) {
      for (let cz = bounds.minCz - pad; cz <= bounds.maxCz + pad; cz++) {
        try {
          const column = await world.load(cx, cz)
          if (!column) continue
          socket.emit('loadChunk', { x: cx * 16, z: cz * 16, chunk: column.toJson() })
          sent++
        } catch {
          // A missing or unreadable region file just means empty space here.
        }
      }
    }
    log.info(`sent ${sent} chunk column(s) to the viewer`)

    // Replay everything up to the current playhead so a late joiner sees the
    // world in the state the replay has already reached.
    state.appliedThrough = -1
    applyBlocks(timeline.toReal(state.playhead, state.clock))
  }

  function applyControl(msg: { type: string; value?: number | string }): void {
    switch (msg.type) {
      case 'play':
        state.playing = true
        break
      case 'pause':
        state.playing = false
        break
      case 'speed':
        state.speed = clamp(Number(msg.value) || 1, 0.1, 32)
        break
      case 'seek': {
        const target = clamp(Number(msg.value) || 0, 0, timeline.duration(state.clock))
        seek(target)
        break
      }
      case 'turn': {
        const turn = timeline.turns.find((t) => t.turn === Number(msg.value))
        if (turn) seek(realToClock(turn.tActStart))
        break
      }
      case 'clock': {
        const real = timeline.toReal(state.playhead, state.clock)
        state.clock = msg.value === 'real' ? 'real' : 'game'
        state.playhead = realToClock(real)
        break
      }
      case 'camera':
        state.firstPerson = msg.value === 'first'
        break
      case 'restart':
        seek(0)
        state.playing = true
        break
    }
  }

  function realToClock(real: number): number {
    if (state.clock === 'real') return real
    let cursor = 0
    for (const turn of timeline.turns) {
      const length = Math.max(0, turn.tActEnd - turn.tActStart)
      if (real < turn.tActStart) return cursor
      if (real <= turn.tActEnd) return cursor + (real - turn.tActStart)
      cursor += length
    }
    return cursor
  }

  /** Seeking backwards means rebuilding: re-apply every change from the start. */
  function seek(clockT: number): void {
    state.playhead = clockT
    const real = timeline.toReal(clockT, state.clock)
    if (real < state.appliedThrough) {
      for (const b of timeline.blocks.filter((x) => x.t > real)) {
        emitBlock(b.x, b.y, b.z, b.from)
      }
    }
    state.appliedThrough = -1
    applyBlocks(real)
  }

  function applyBlocks(real: number): void {
    if (real <= state.appliedThrough) return
    for (const b of timeline.blocksBetween(state.appliedThrough, real)) {
      emitBlock(b.x, b.y, b.z, b.to)
    }
    state.appliedThrough = real
  }

  function emitBlock(x: number, y: number, z: number, name: string): void {
    const def = mcData.blocksByName[name === 'unknown' ? 'air' : name]
    // The recorder stores names, not state ids, so orientation and variants are
    // lost here. For breaks and places, which is what a run produces, the default
    // state is indistinguishable.
    const stateId = def?.defaultState ?? 0
    io.emit('blockUpdate', { pos: { x, y, z }, stateId })
  }

  function broadcastState(): void {
    const real = timeline.toReal(state.playhead, state.clock)
    const turn = timeline.turnAt(real)
    io.emit('replayState', {
      playhead: state.playhead,
      duration: timeline.duration(state.clock),
      clock: state.clock,
      speed: state.speed,
      playing: state.playing,
      firstPerson: state.firstPerson,
      turn: turn
        ? { turn: turn.turn, thought: turn.thought, action: turn.action, args: turn.args, result: turn.result }
        : null,
    })
  }

  // ------------------------------------------------------------------ playback

  let lastTurnBroadcast = -1

  setInterval(() => {
    if (state.playing) {
      state.playhead += FRAME_MS * state.speed
      const end = timeline.duration(state.clock)
      if (state.playhead >= end) {
        state.playhead = end
        state.playing = false
        broadcastState()
      }
    }

    const real = timeline.toReal(state.playhead, state.clock)
    const pose = timeline.poseAt(real)
    if (!pose) return

    applyBlocks(real)

    // The ghost as an entity, so it is drawn; and the camera, which follows it.
    io.emit('entity', {
      id: GHOST_ID,
      name: 'player',
      username: 'Astra',
      pos: { x: pose.x, y: pose.y, z: pose.z },
      width: 0.6,
      height: 1.8,
      yaw: pose.yaw,
      pitch: pose.pitch,
    })

    io.emit('position', {
      pos: { x: pose.x, y: pose.y, z: pose.z },
      yaw: pose.yaw,
      // Sending pitch is what puts the viewer into first person; withholding it
      // leaves the orbit controls in charge, which is the default here.
      ...(state.firstPerson ? { pitch: pose.pitch } : {}),
      addMesh: false,
    })

    const turn = timeline.turnAt(real)
    if (turn && turn.turn !== lastTurnBroadcast) {
      lastTurnBroadcast = turn.turn
      broadcastState()
    }
  }, FRAME_MS)

  await new Promise<void>((resolve) => http.listen(port, resolve))
  log.info(timeline.summary())
  log.info(`web replay on http://127.0.0.1:${port}`)
}

async function openSnapshot(runDir: string, version: string) {
  const { Anvil } = require_('prismarine-provider-anvil') as {
    Anvil: (v: string) => new (regionPath: string) => { load: (x: number, z: number) => Promise<any> }
  }
  const regionPath = join(runDir, 'world-start', 'region')
  const AnvilClass = Anvil(version)
  return new AnvilClass(regionPath)
}

function trackBounds(timeline: Timeline) {
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const s of timeline.samples) {
    minX = Math.min(minX, s.x)
    maxX = Math.max(maxX, s.x)
    minZ = Math.min(minZ, s.z)
    maxZ = Math.max(maxZ, s.z)
  }
  return {
    minCx: Math.floor(minX / 16),
    maxCx: Math.floor(maxX / 16),
    minCz: Math.floor(minZ / 16),
    maxCz: Math.floor(maxZ / 16),
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n))
}
