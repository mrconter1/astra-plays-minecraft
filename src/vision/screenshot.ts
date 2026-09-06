import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import { mineflayer as mineflayerViewer } from 'prismarine-viewer'
import { config } from '../config.js'
import { log, sleep } from '../util/log.js'
import type { Astra } from '../bot/connect.js'

/**
 * Astra's eyes.
 *
 * prismarine-viewer renders the world the bot has actually been sent, in a
 * three.js page it serves on localhost. We point one headless Chromium at that
 * page and screenshot it. Rendering in a real browser rather than headless-gl is
 * the difference between "works on Windows" and a week of native build errors.
 *
 * `firstPerson: true` is what makes the camera follow the bot's yaw AND pitch,
 * so looking up and down actually changes the picture.
 */
export class Eyes {
  private browser: Browser | null = null
  private page: Page | null = null
  private started = false

  constructor(private readonly bot: Astra) {}

  async open(): Promise<void> {
    if (this.started) return

    const { viewerPort, shotWidth, shotHeight } = config.harness

    mineflayerViewer(this.bot, {
      port: viewerPort,
      firstPerson: true,
      viewDistance: 6,
    })

    this.browser = await chromium.launch({
      headless: true,
      // The default headless swiftshader setup renders WebGL fine, but these keep
      // it from falling back to a blank canvas on machines with odd GPU drivers.
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    })

    this.page = await this.browser.newPage({
      viewport: { width: shotWidth, height: shotHeight },
      deviceScaleFactor: 1,
    })

    this.page.on('pageerror', (e) => log.warn('viewer page error:', e.message))

    await this.page.goto(`http://127.0.0.1:${viewerPort}`, { waitUntil: 'load', timeout: 60_000 })

    // The page has to receive chunk data over its socket and build meshes before
    // it shows anything but sky. There is no ready event, so wait for the canvas
    // then give the first meshes time to land.
    await this.page.waitForSelector('canvas', { timeout: 60_000 })
    await sleep(4000)

    this.started = true
    log.info(`viewer rendering on http://127.0.0.1:${viewerPort} (${shotWidth}x${shotHeight})`)
  }

  /**
   * Grabs the current frame. `settleMs` lets meshes catch up after the bot has
   * moved or turned; the viewer streams changes asynchronously, so screenshotting
   * the instant after a move can capture the previous view.
   */
  async capture(settleMs = 600): Promise<Buffer> {
    if (!this.page) throw new Error('Eyes.open() has not been called')
    await sleep(settleMs)
    return await this.page.screenshot({ type: 'png' })
  }

  /** Captures and writes the frame into the run's shots folder. */
  async captureTo(runDir: string, turn: number, settleMs = 600): Promise<{ png: Buffer; path: string }> {
    const png = await this.capture(settleMs)
    const path = join(runDir, 'shots', `turn-${String(turn).padStart(4, '0')}.png`)
    await writeFile(path, png)
    return { png, path }
  }

  async close(): Promise<void> {
    try {
      await this.browser?.close()
    } catch {
      // Browser already gone.
    }
    try {
      ;(this.bot as unknown as { viewer?: { close?: () => void } }).viewer?.close?.()
    } catch {
      // Viewer server already stopped.
    }
    this.browser = null
    this.page = null
    this.started = false
  }
}

export function toDataUrl(png: Buffer): string {
  return `data:image/png;base64,${png.toString('base64')}`
}
