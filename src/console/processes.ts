import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { repoRoot } from '../util/paths.js'
import { log } from '../util/log.js'

export type ProcId = 'server' | 'play' | 'manual' | 'panel' | 'replay-server' | 'replay-ghost' | 'replay-web'

export interface ProcState {
  id: ProcId
  running: boolean
  pid: number | null
  startedAt: string | null
  exitedAt: string | null
  exitCode: number | null
  command: string
  /** Free-form label, e.g. which run a process belongs to. */
  detail: string
}

interface Managed {
  child: ChildProcess | null
  state: ProcState
  lines: string[]
}

const MAX_LINES = 600

/**
 * Owns the long-running child processes the control panel can start and stop.
 *
 * Every process keeps a bounded ring buffer of its output, so a browser that
 * connects halfway through a run still sees recent history rather than an empty
 * pane. Output is emitted as it arrives for anyone already watching.
 *
 * Nothing here is a daemon: kill the panel and these children die with it. That
 * is deliberate. A control panel that leaves orphaned Minecraft servers behind
 * is worse than one you have to restart.
 */
export class ProcessManager extends EventEmitter {
  private procs = new Map<ProcId, Managed>()

  constructor() {
    super()
    // Node's default of 10 is too low once several browser tabs are watching.
    this.setMaxListeners(50)
  }

  private slot(id: ProcId): Managed {
    let m = this.procs.get(id)
    if (!m) {
      m = {
        child: null,
        lines: [],
        state: {
          id,
          running: false,
          pid: null,
          startedAt: null,
          exitedAt: null,
          exitCode: null,
          command: '',
          detail: '',
        },
      }
      this.procs.set(id, m)
    }
    return m
  }

  isRunning(id: ProcId): boolean {
    return this.slot(id).state.running
  }

  state(id: ProcId): ProcState {
    return { ...this.slot(id).state }
  }

  allStates(): ProcState[] {
    const ids: ProcId[] = ['server', 'play', 'manual', 'replay-server', 'replay-ghost', 'replay-web']
    return ids.map((id) => this.state(id))
  }

  logs(id: ProcId): string[] {
    return [...this.slot(id).lines]
  }

  /**
   * Starts a process under a name. Refuses if one with that name is already
   * running, rather than silently orphaning the old one.
   */
  start(id: ProcId, command: string, args: string[], detail = ''): ProcState {
    const m = this.slot(id)
    if (m.state.running) throw new Error(`${id} is already running`)

    m.lines = []
    const child = spawn(command, args, {
      cwd: repoRoot,
      shell: false,
      windowsHide: true,
      env: { ...process.env, FORCE_COLOR: '0' },
    })

    m.child = child
    m.state = {
      id,
      running: true,
      pid: child.pid ?? null,
      startedAt: new Date().toISOString(),
      exitedAt: null,
      exitCode: null,
      command: `${command} ${args.join(' ')}`,
      detail,
    }

    const onData = (buf: Buffer) => {
      for (const line of buf.toString().split(/\r?\n/)) {
        if (!line.trim()) continue
        m.lines.push(line)
        if (m.lines.length > MAX_LINES) m.lines.shift()
        this.emit('line', id, line)
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)

    child.on('exit', (code) => {
      m.state.running = false
      m.state.exitCode = code
      m.state.exitedAt = new Date().toISOString()
      m.child = null
      const note = `[process exited with code ${code}]`
      m.lines.push(note)
      this.emit('line', id, note)
      this.emit('state', this.allStates())
      log.info(`${id} exited (${code})`)
    })

    child.on('error', (e) => {
      const note = `[failed to start: ${e.message}]`
      m.lines.push(note)
      this.emit('line', id, note)
    })

    log.info(`${id} started: ${command} ${args.join(' ')}`)
    this.emit('state', this.allStates())
    return this.state(id)
  }

  /**
   * Asks a process to stop, then insists on the whole tree.
   *
   * The insisting matters more than it looks. The Minecraft server runs as
   * PowerShell -> java, and killing the PowerShell wrapper on Windows leaves java
   * running: it keeps holding the world's session.lock, and the next start fails
   * with "another process has locked part of the file" from a server that appears,
   * from the panel's point of view, to have stopped cleanly. taskkill /T is what
   * actually takes the children with it.
   *
   * A server given SIGTERM saves and closes properly, which is why there is a
   * grace period before the tree kill rather than instead of it.
   */
  async stop(id: ProcId, graceMs = 8000): Promise<void> {
    const m = this.slot(id)
    const child = m.child
    if (!child || !m.state.running) return

    const pid = child.pid
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
    child.kill('SIGTERM')

    const timer = setTimeout(() => {
      if (m.state.running) {
        log.warn(`${id} did not stop in ${graceMs}ms; killing the tree`)
        killTree(pid)
      }
    }, graceMs)

    await exited
    clearTimeout(timer)

    // Even a clean wrapper exit can leave grandchildren behind, so sweep once more.
    killTree(pid)
  }

  /** Stops everything, youngest first, so children outlive their servers briefly. */
  async stopAll(): Promise<void> {
    const order: ProcId[] = ['replay-ghost', 'replay-web', 'replay-server', 'manual', 'play', 'server', 'panel']
    for (const id of order) await this.stop(id, 4000)
  }
}

/**
 * Kills a process and everything it spawned.
 *
 * Node's kill() signals only the process itself. On Windows that leaves a
 * PowerShell script's java child running; taskkill /T walks the tree. Failure is
 * ignored on purpose: the usual cause is that the process had already exited.
 */
function killTree(pid: number | undefined): void {
  if (!pid) return
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => {})
  } else {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      // No such process group, or it is already gone.
    }
  }
}
