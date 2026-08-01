export type Mode = 'idle' | 'calibrate' | 'select-roi' | 'tracking'

export type TrackMode = 'auto' | 'manual'

export interface Point {
  x: number
  y: number
}

export interface CalibrationState {
  p1: Point | null
  p2: Point | null
  realLength: number | null // metri
  scale: number | null // metri per pixel
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface TrackedFrame {
  frame: number
  t: number // secondi
  xPx: number
  yPx: number
}

export interface DataRow extends TrackedFrame {
  x: number
  y: number
  r: number
  theta: number
  vx: number | null
  vy: number | null
  speed: number | null
  omega: number | null
  ax: number | null
  ay: number | null
  accel: number | null
  alpha: number | null
  ke: number | null
  pe: number
  etotal: number | null
}

export interface AxesState {
  origin: Point | null
  angleRef: Point | null
}

export interface VideoMeta {
  fps: number
  duration: number
  width: number
  height: number
}

export interface TrackedObject {
  id: string
  label: string
  color: string
  mass: number // kg, per il calcolo dell'energia
  roiBox: Rect | null
  trajectory: TrackedFrame[]
}

export interface ObjectSeries {
  id: string
  label: string
  color: string
  mass: number
  rows: DataRow[]
}

export interface RelativeRow {
  frame: number
  t: number
  distance: number
  relSpeed: number | null
}

export interface RelativePair {
  id: string
  label: string
  rows: RelativeRow[]
}
