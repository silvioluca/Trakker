import type { Point } from '../types'

export function pixelDistance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

/** Metri per pixel, dati due punti in pixel e la lunghezza reale in metri. */
export function computeScale(p1: Point, p2: Point, realLengthMeters: number): number {
  const dist = pixelDistance(p1, p2)
  if (dist <= 0) return 0
  return realLengthMeters / dist
}
