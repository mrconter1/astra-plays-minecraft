import { config } from '../config.js'

/**
 * The maths that ties the picture to the world.
 *
 * prismarine-viewer renders through a three.js PerspectiveCamera whose first
 * argument is the VERTICAL field of view, fixed at 75 degrees. The horizontal
 * field follows from the aspect ratio of whatever size we render at, so both are
 * derived here rather than guessed.
 *
 * This is what makes the screenshot load-bearing: Astra says where something is
 * in the picture, and that converts to a real camera rotation. It cannot use the
 * picture without actually looking at it.
 */

export const VERTICAL_FOV_DEG = 75

/**
 * How far a survival player can touch a block, in blocks.
 *
 * Lives here as one constant because it was previously written three times with
 * two different values, so the crosshair readout could say "TOO FAR" about a
 * block the mine action was perfectly happy to break.
 */
export const REACH = 4.5

export interface Basis {
  forward: [number, number, number]
  right: [number, number, number]
  up: [number, number, number]
}

export function verticalFov(): number {
  return (VERTICAL_FOV_DEG * Math.PI) / 180
}

export function aspect(): number {
  return config.harness.shotWidth / config.harness.shotHeight
}

export function horizontalFov(): number {
  return 2 * Math.atan(Math.tan(verticalFov() / 2) * aspect())
}

/**
 * Camera axes for a given orientation, in mineflayer's convention where forward
 * is (-sin yaw, sin pitch, -cos yaw) and yaw grows counter-clockwise.
 *
 * Sanity check on `right`: at yaw 0 the player faces north (-Z) and right comes
 * out as +X, which is east. That is the correct hand.
 */
export function basis(yaw: number, pitch: number): Basis {
  const cp = Math.cos(pitch)
  const forward: [number, number, number] = [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp]
  const right: [number, number, number] = [Math.cos(yaw), 0, -Math.sin(yaw)]
  const up: [number, number, number] = cross(right, forward)
  return { forward, right, up }
}

/**
 * Converts a point in the rendered image into the yaw and pitch that would put
 * the crosshair on it.
 *
 * `xPercent` and `yPercent` are 0-100 from the left and top edges, matching how
 * a person describes a position in a picture. The centre, 50/50, is where the
 * crosshair already points.
 *
 * The ray is built in camera space and rotated into the world, rather than
 * treating the two angles as independent offsets. That difference matters as
 * soon as the camera is pitched: adding a yaw offset while looking steeply up or
 * down does not move the crosshair the way the flat approximation predicts.
 */
export function aimFromScreen(
  yaw: number,
  pitch: number,
  xPercent: number,
  yPercent: number,
): { yaw: number; pitch: number } {
  // Normalised device coordinates: -1..1, x right, y up.
  const ndcX = (clamp(xPercent, 0, 100) / 100) * 2 - 1
  const ndcY = 1 - (clamp(yPercent, 0, 100) / 100) * 2

  const tanV = Math.tan(verticalFov() / 2)
  const { forward, right, up } = basis(yaw, pitch)

  const dir = normalise(
    add(add(forward, scale(right, ndcX * tanV * aspect())), scale(up, ndcY * tanV)),
  )

  return {
    yaw: Math.atan2(-dir[0], -dir[2]),
    pitch: Math.asin(clamp(dir[1], -1, 1)),
  }
}

/**
 * Where a world position falls in the picture, or null when it is off screen.
 * Used to describe what is visible without handing over coordinates.
 */
export function projectToScreen(
  eye: { x: number; y: number; z: number },
  yaw: number,
  pitch: number,
  target: { x: number; y: number; z: number },
): { x: number; y: number } | null {
  const v: [number, number, number] = [target.x - eye.x, target.y - eye.y, target.z - eye.z]
  const { forward, right, up } = basis(yaw, pitch)

  const depth = dot(v, forward)
  if (depth <= 0.05) return null // behind the camera, or on top of it

  const tanV = Math.tan(verticalFov() / 2)
  const ndcX = dot(v, right) / (depth * tanV * aspect())
  const ndcY = dot(v, up) / (depth * tanV)
  if (Math.abs(ndcX) > 1 || Math.abs(ndcY) > 1) return null // outside the frame

  return {
    x: Math.round(((ndcX + 1) / 2) * 100),
    y: Math.round(((1 - ndcY) / 2) * 100),
  }
}

// ------------------------------------------------------------------- vectors

type V3 = [number, number, number]

function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function dot(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
function add(a: V3, b: V3): V3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
function scale(a: V3, k: number): V3 {
  return [a[0] * k, a[1] * k, a[2] * k]
}
function normalise(a: V3): V3 {
  const n = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / n, a[1] / n, a[2] / n]
}
function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n))
}
