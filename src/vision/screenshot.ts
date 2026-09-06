import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright'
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
export interface EyesOptions {
  /**
   * Attach to a viewer someone else already started, rather than starting one.
   *
   * The cockpit runs its own viewer for the live view; a second one on the same
   * port would simply fail, and on a different port would render the same world
   * twice for no reason.
   */
  reuseViewer?: boolean
  port?: number
}

export class Eyes {
  private browser: Browser | null = null
  private page: Page | null = null
  private cdp: CDPSession | null = null
  private started = false

  constructor(
    private readonly bot: Astra,
    private readonly opts: EyesOptions = {},
  ) {}

  async open(): Promise<void> {
    if (this.started) return

    const { shotWidth, shotHeight } = config.harness
    const viewerPort = this.opts.port ?? config.harness.viewerPort

    if (this.opts.reuseViewer) {
      log.info(`reusing the viewer already running on ${viewerPort}`)
    } else {
      mineflayerViewer(this.bot, {
        port: viewerPort,
        firstPerson: true,
        viewDistance: 6,
      })
    }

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

    // page.screenshot() runs a stabilisation pass first, part of which waits on
    // document.fonts.ready. The viewer keeps its main thread busy building chunk
    // meshes, so that wait never completes and every capture times out after 30s.
    // A raw CDP capture skips the whole stabilisation step.
    this.cdp = await this.page.context().newCDPSession(this.page)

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

    if (this.cdp) {
      try {
        const { data } = (await this.cdp.send('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: false,
        })) as { data: string }
        return Buffer.from(data, 'base64')
      } catch (e) {
        log.warn(`CDP capture failed (${(e as Error).message}), falling back to page.screenshot`)
      }
    }

    return await this.page.screenshot({ type: 'png', timeout: 15_000 })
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
    if (!this.opts.reuseViewer) {
      try {
        ;(this.bot as unknown as { viewer?: { close?: () => void } }).viewer?.close?.()
      } catch {
        // Viewer server already stopped.
      }
    }
    this.browser = null
    this.page = null
    this.cdp = null
    this.started = false
  }
}

export function toDataUrl(png: Buffer): string {
  return `data:image/png;base64,${png.toString('base64')}`
}
