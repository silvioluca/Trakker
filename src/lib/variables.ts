import type { DataRow } from '../types'

export type VarKey =
  | 't'
  | 'x'
  | 'y'
  | 'r'
  | 'theta'
  | 'vx'
  | 'vy'
  | 'speed'
  | 'omega'
  | 'ax'
  | 'ay'
  | 'accel'
  | 'alpha'
  | 'ke'
  | 'pe'
  | 'etotal'

export const VARIABLES: { key: VarKey; label: string }[] = [
  { key: 't', label: 't (s)' },
  { key: 'x', label: 'x (m)' },
  { key: 'y', label: 'y (m)' },
  { key: 'r', label: 'r (m)' },
  { key: 'theta', label: 'θ (rad)' },
  { key: 'vx', label: 'vx (m/s)' },
  { key: 'vy', label: 'vy (m/s)' },
  { key: 'speed', label: '|v| (m/s)' },
  { key: 'omega', label: 'ω (rad/s)' },
  { key: 'ax', label: 'ax (m/s²)' },
  { key: 'ay', label: 'ay (m/s²)' },
  { key: 'accel', label: '|a| (m/s²)' },
  { key: 'alpha', label: 'α (rad/s²)' },
  { key: 'ke', label: 'ec (J)' },
  { key: 'pe', label: 'ep (J)' },
  { key: 'etotal', label: 'etot (J)' },
]

export function varLabel(key: VarKey): string {
  return VARIABLES.find((v) => v.key === key)?.label ?? key
}

export function getVar(row: DataRow, key: VarKey): number | null {
  return row[key]
}

/** Coppie {x,y} per una serie, scartando i punti dove una delle due variabili non è ancora disponibile. */
export function toSeries(rows: DataRow[], xKey: VarKey, yKey: VarKey): { x: number; y: number }[] {
  const series: { x: number; y: number }[] = []
  for (const row of rows) {
    const x = getVar(row, xKey)
    const y = getVar(row, yKey)
    if (x !== null && y !== null) series.push({ x, y })
  }
  return series
}
