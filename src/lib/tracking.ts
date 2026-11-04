import type { CV } from './opencvLoader'
import type { Point, Rect } from '../types'

const MIN_SURVIVING_POINTS = 3
const DEFAULT_REACQUIRE_MARGIN = 40 // px extra attorno all'ultima posizione nota per la ricerca template
const GRID_COLS = 5
const GRID_ROWS = 5

export interface TrackState {
  points: Point[] // punti buoni correnti (coordinate immagine intera)
  template: CV // cv.Mat, ritaglio dell'oggetto al momento dell'inizializzazione/reacquire
  templateSize: { width: number; height: number }
  box: Rect
}

/** Inizializza il tracking da un riquadro selezionato dall'utente sul frame corrente. */
export function initTracking(cv: CV, gray: CV, box: Rect): TrackState {
  const points = seedGridPoints(box)
  const template = extractTemplate(cv, gray, box)
  return { points, template, templateSize: { width: box.width, height: box.height }, box }
}

/** Punti equidistanti nel riquadro come base per l'optical flow (goodFeaturesToTrack non è
 * disponibile in questa build di OpenCV.js: vedi TechStark/opencv-js#bindings). Una griglia
 * regolare è comunque robusta per oggetti a tinta unita che avrebbero pochi angoli rilevabili. */
function seedGridPoints(box: Rect): Point[] {
  const points: Point[] = []
  for (let r = 1; r < GRID_ROWS; r++) {
    for (let c = 1; c < GRID_COLS; c++) {
      points.push({ x: box.x + (box.width * c) / GRID_COLS, y: box.y + (box.height * r) / GRID_ROWS })
    }
  }
  return points
}

function extractTemplate(cv: CV, gray: CV, box: Rect): CV {
  const roi = gray.roi(new cv.Rect(Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)))
  const clone = roi.clone()
  roi.delete()
  return clone
}

export interface StepResult {
  center: Point
  box: Rect
  state: TrackState
  /** 0..1: quanto è affidabile la posizione di questo frame. Frazione di punti optical-flow
   * sopravvissuti, oppure punteggio di correlazione del template matching se si è dovuto
   * ri-agganciare l'oggetto dopo averlo perso. */
  confidence: number
}

/** Avanza il tracking di un frame usando optical flow (Lucas-Kanade), con fallback a template
 * matching in un'area allargata attorno all'ultima posizione nota quando l'oggetto viene perso. */
export function stepTracking(cv: CV, prevGray: CV, currGray: CV, state: TrackState, searchMargin = DEFAULT_REACQUIRE_MARGIN): StepResult {
  const prevPts = cv.matFromArray(state.points.length, 1, cv.CV_32FC2, state.points.flatMap((p) => [p.x, p.y]))
  const nextPts = new cv.Mat()
  const status = new cv.Mat()
  const err = new cv.Mat()
  const winSize = new cv.Size(15, 15)

  let survivors: Point[] = []
  try {
    cv.calcOpticalFlowPyrLK(prevGray, currGray, prevPts, nextPts, status, err, winSize, 2)
    for (let i = 0; i < state.points.length; i++) {
      if (status.data[i] === 1) {
        survivors.push({ x: nextPts.data32F[i * 2], y: nextPts.data32F[i * 2 + 1] })
      }
    }
  } finally {
    prevPts.delete()
    nextPts.delete()
    status.delete()
    err.delete()
  }

  let box = state.box
  let template = state.template
  let points = survivors
  let confidence: number

  if (survivors.length < MIN_SURVIVING_POINTS) {
    const reacq = reacquireByTemplate(cv, currGray, state, searchMargin)
    if (reacq) {
      box = reacq.box
      points = seedGridPoints(box)
      template.delete()
      template = extractTemplate(cv, currGray, box)
      confidence = reacq.score
    } else {
      // Nessuna corrispondenza plausibile nell'area di ricerca: resta fermo all'ultima
      // posizione nota, confidenza a zero. Il chiamante chiederà una correzione manuale.
      points = state.points
      confidence = 0
    }
  } else {
    const center = centroid(survivors)
    box = { x: center.x - state.box.width / 2, y: center.y - state.box.height / 2, width: state.box.width, height: state.box.height }
    // L'optical flow segna "sopravvissuti" anche punti su aree piatte/senza texture che in realtà
    // non stanno seguendo nulla di reale (es. l'oggetto è sparito dal frame): un confronto di
    // corrispondenza con il template originale intercetta questo caso, che la sola frazione di
    // punti sopravvissuti non riesce a vedere.
    const appearance = appearanceScore(cv, currGray, box, state.template)
    confidence = Math.min(survivors.length / state.points.length, appearance)
  }

  const center = points.length > 0 ? centroid(points) : { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const newState: TrackState = { points, template, templateSize: state.templateSize, box }
  return { center, box, state: newState, confidence }
}

/** Correlazione (0..1) tra il contenuto attuale del riquadro e il template originale
 * dell'oggetto. Basso quando l'aspetto è cambiato drasticamente (oggetto sparito, occluso,
 * sostituito da altro), anche se l'optical flow crede ancora di avere punti validi. */
function appearanceScore(cv: CV, currGray: CV, box: Rect, template: CV): number {
  const x = Math.round(clamp(box.x, 0, currGray.cols - template.cols))
  const y = Math.round(clamp(box.y, 0, currGray.rows - template.rows))
  if (currGray.cols < template.cols || currGray.rows < template.rows) return 0

  const region = currGray.roi(new cv.Rect(x, y, template.cols, template.rows))
  const result = new cv.Mat()
  try {
    cv.matchTemplate(region, template, result, cv.TM_CCOEFF_NORMED)
    const val = result.data32F[0]
    return Number.isFinite(val) ? Math.max(0, val) : 0
  } finally {
    region.delete()
    result.delete()
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max)
}

function reacquireByTemplate(cv: CV, currGray: CV, state: TrackState, margin: number): { box: Rect; score: number } | null {
  const imgWidth = currGray.cols
  const imgHeight = currGray.rows
  const searchX = Math.max(0, state.box.x - margin)
  const searchY = Math.max(0, state.box.y - margin)
  const searchW = Math.min(imgWidth - searchX, state.box.width + margin * 2)
  const searchH = Math.min(imgHeight - searchY, state.box.height + margin * 2)
  if (searchW < state.templateSize.width || searchH < state.templateSize.height) return null

  const searchRoi = currGray.roi(new cv.Rect(Math.round(searchX), Math.round(searchY), Math.round(searchW), Math.round(searchH)))
  const result = new cv.Mat()
  try {
    cv.matchTemplate(searchRoi, state.template, result, cv.TM_CCOEFF_NORMED)
    const minMax = cv.minMaxLoc(result)
    const x = searchX + minMax.maxLoc.x
    const y = searchY + minMax.maxLoc.y
    // Su patch prive di texture (aree uniformi) la correlazione normalizzata può degenerare in
    // NaN (divisione per varianza zero): trattarla come confidenza nulla invece di propagarla,
    // altrimenti "NaN < soglia" risulta falso in JS e il controllo di bassa confidenza non scatta mai.
    const score = Number.isFinite(minMax.maxVal) ? Math.max(0, minMax.maxVal) : 0
    return { box: { x, y, width: state.templateSize.width, height: state.templateSize.height }, score }
  } finally {
    searchRoi.delete()
    result.delete()
  }
}

function centroid(points: Point[]): Point {
  const sum = points.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 })
  return { x: sum.x / points.length, y: sum.y / points.length }
}

export function disposeTrackState(state: TrackState) {
  state.template?.delete()
}
