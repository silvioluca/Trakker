import type { DataRow, Point, TrackedFrame } from '../types'

const GRAVITY = 9.81 // m/s², usata per l'energia potenziale assumendo y verticale verso l'alto

export interface CustomAxes {
  origin: Point
  angleRef: Point
}

/** Angolo (radianti, convenzione matematica: positivo antiorario, y verso l'alto) dell'asse x
 * personalizzato rispetto all'asse x dei pixel. */
function computeAxesAngle(origin: Point, angleRef: Point): number {
  const dx = angleRef.x - origin.x
  const dy = -(angleRef.y - origin.y)
  return Math.atan2(dy, dx)
}

/** Converte i frame tracciati (in pixel) in una serie di dati fisici (metri, m/s, m/s², rad,
 * rad/s, rad/s²). Senza assi personalizzati: origine = primo punto tracciato, asse y invertito
 * (positivo verso l'alto), nessuna rotazione. Con assi personalizzati: origine e rotazione scelte
 * dall'utente puntando il centro e un punto sull'asse x. */
export function buildDataRows(frames: TrackedFrame[], scale: number, axes?: CustomAxes | null, mass = 1): DataRow[] {
  if (frames.length === 0) return []

  const origin = axes?.origin ?? { x: frames[0].xPx, y: frames[0].yPx }
  const angle = axes ? computeAxesAngle(axes.origin, axes.angleRef) : 0
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)

  const xs: number[] = []
  const ys: number[] = []
  for (const f of frames) {
    const dx = (f.xPx - origin.x) * scale
    const dy = -(f.yPx - origin.y) * scale
    xs.push(dx * cos + dy * sin)
    ys.push(-dx * sin + dy * cos)
  }
  const ts = frames.map((f) => f.t)

  const rs = xs.map((x, i) => Math.hypot(x, ys[i]))
  const thetas = xs.map((x, i) => Math.atan2(ys[i], x))
  const thetasUnwrapped = unwrapAngles(thetas)

  const vx = centralDifference(xs, ts)
  const vy = centralDifference(ys, ts)
  const ax = centralDifference(vx, ts, true)
  const ay = centralDifference(vy, ts, true)
  const omega = centralDifference(thetasUnwrapped, ts)
  const alpha = centralDifference(omega, ts, true)

  return frames.map((f, i) => {
    const vxi = vx[i]
    const vyi = vy[i]
    const axi = ax[i]
    const ayi = ay[i]
    const speed = vxi !== null && vyi !== null ? Math.hypot(vxi, vyi) : null
    const ke = speed !== null ? 0.5 * mass * speed ** 2 : null
    const pe = mass * GRAVITY * ys[i]
    return {
      ...f,
      x: xs[i],
      y: ys[i],
      r: rs[i],
      theta: thetas[i],
      vx: vxi,
      vy: vyi,
      speed,
      omega: omega[i],
      ax: axi,
      ay: ayi,
      accel: axi !== null && ayi !== null ? Math.hypot(axi, ayi) : null,
      alpha: alpha[i],
      ke,
      pe,
      etotal: ke !== null ? ke + pe : null,
    }
  })
}

/** "Srotola" una serie di angoli (radianti, in -π..π) sommando/sottraendo 2π ai salti tra un
 * campione e il successivo, così le differenze finite restano continue anche quando l'angolo
 * grezzo attraversa il taglio di atan2 (es. da +π a -π). */
function unwrapAngles(thetas: number[]): number[] {
  if (thetas.length === 0) return []
  const result = [thetas[0]]
  for (let i = 1; i < thetas.length; i++) {
    let delta = thetas[i] - thetas[i - 1]
    while (delta > Math.PI) delta -= 2 * Math.PI
    while (delta < -Math.PI) delta += 2 * Math.PI
    result.push(result[i - 1] + delta)
  }
  return result
}

/** Derivata numerica: differenze centrali all'interno, avanti/indietro ai bordi. */
function centralDifference(values: number[], t: number[], allowNull?: false): number[]
function centralDifference(values: number[], t: number[], allowNull: true): (number | null)[]
function centralDifference(values: number[], t: number[], allowNull = false): (number | null)[] {
  const n = values.length
  const result: (number | null)[] = new Array(n).fill(null)
  if (n < 2) return result

  for (let i = 0; i < n; i++) {
    if (i === 0) {
      const dt = t[1] - t[0]
      result[i] = dt > 0 ? (values[1] - values[0]) / dt : allowNull ? null : 0
    } else if (i === n - 1) {
      const dt = t[i] - t[i - 1]
      result[i] = dt > 0 ? (values[i] - values[i - 1]) / dt : allowNull ? null : 0
    } else {
      const dt = t[i + 1] - t[i - 1]
      result[i] = dt > 0 ? (values[i + 1] - values[i - 1]) / dt : allowNull ? null : 0
    }
  }
  return result
}
