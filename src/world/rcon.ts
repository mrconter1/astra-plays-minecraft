import { Rcon } from 'rcon-client'
import { config } from '../config.js'
import { log } from '../util/log.js'

/**
 * Thin RCON wrapper with one reconnect. The server console is permission level 4,
 * so anything typed here runs as an operator regardless of the bot's own rights.
 */
export class ServerConsole {
  private rcon: Rcon | null = null

  async connect(): Promise<void> {
    if (this.rcon) return
    this.rcon = await Rcon.connect({
      host: config.rcon.host,
      port: config.rcon.port,
      password: config.rcon.password,
    })
    this.rcon.on('error', (e) => log.warn('rcon error:', e?.message ?? e))
    log.info(`rcon connected to ${config.rcon.host}:${config.rcon.port}`)
  }

  /** Sends a command without the leading slash. Returns the console reply. */
  async send(command: string): Promise<string> {
    const cmd = command.replace(/^\//, '')
    try {
      await this.connect()
      return await this.rcon!.send(cmd)
    } catch (e) {
      // One transparent retry: the server drops idle RCON sessions.
      log.warn(`rcon send failed (${(e as Error).message}), reconnecting`)
      this.rcon = null
      await this.connect()
      return await this.rcon!.send(cmd)
    }
  }

  async end(): Promise<void> {
    try {
      await this.rcon?.end()
    } catch {
      // The socket is already gone; nothing to clean up.
    }
    this.rcon = null
  }
}
