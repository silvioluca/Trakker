import type { CV } from './opencvLoader'
import type { Point, Rect } from '../types'

/*
 * Tracker per oggetti in moto (pensato in particolare per palline: tinta unita, veloci, mosse).
 *
 * Per ogni frame:
 *  1. PREDIZIONE: dalla traiettoria recente (velocità e accelerazione, quindi anche la gravità)
 *     stima dove sarà l'oggetto.
 *  2. RICERCA LOCALE: template matching (correlazione normalizzata) in un'area attorno alla
 *     predizione, che si allarga con la velocità. Si confrontano due modelli: il template
 *     originale (scelto dall'utente, non deriva mai) e quello dell'ultimo frame affidabile
 *     (segue i cambi di aspetto: mosso, luce, rotazione).
 *  3. OPTICAL FLOW come candidato in più (utile per oggetti con texture): vince il candidato
 *     che somiglia di più all'oggetto.
 *  4. RICERCA GLOBALE a bassa risoluzione se l'oggetto è perso (es. movimento più veloce del
 *     previsto), accettata solo se nettamente convincente.
 * La posizione è raffinata al sotto-pixel. La confidenza (0..1) è la somiglianza del migliore.
 */

const DEFAULT_SEARCH_MARGIN = 40 // px extra attorno alla predizione
const GRID = 5
const MIN_SURVIVING_POINTS = 4
const MIN_TEMPLATE_STDDEV = 8 // sotto questa variazione di grigio il template è "piatto": lo si allarga
const LOST_SCORE = 0.5 // sotto questo punteggio locale si tenta la ricerca globale
const GLOBAL_MIN_SCORE = 0.65 // la ricerca globale deve essere molto convincente
const RECENT_UPDATE_SCORE = 0.6 // il template recente si aggiorna solo su posizioni affidabili
// Riconoscimento dell'oggetto perso (vedi verify e searchAround)
const STATIC_PENALTY = 0.4 // peso di un punto lontano dall'ultima posizione dove nulla è cambiato
const MAX_STATIC_NOISE = 8 // oltre questa variazione media si muove tutta l'immagine: criterio non valido
const SCORE_DROP = 0.25 // calo improvviso di somiglianza che fa sospettare la perdita
const CORE_TOLERANCE = 20 // differenza di colore al centro (0-255) oltre cui un punto perde peso in fretta
const CONFIRMED_CONFIDENCE = 0.6 // confidenza minima se il colore conferma l'oggetto
const LOST_CONFIDENCE = 0.3 // confidenza massima di una posizione sospetta

export interface TrackState {
  box: Rect // riquadro dell'oggetto (dimensione scelta dall'utente)
  template: CV // cv.Mat originale, centrato sull'oggetto
  recent: CV | null // cv.Mat dell'ultimo frame affidabile
  // I ritagli partono da pixel interi: scarto tra il centro vero e quello del ritaglio. Ignorarlo
  // faceva scivolare il template recente di una frazione di pixel a ogni frame.
  templateOff: Point
  recentOff: Point
  core: number[] // colore medio al centro dell'oggetto, quando è stato scelto
  recentCore: number[] // ...e negli ultimi frame affidabili (segue i cambi di luce)
  avgScore: number | null // somiglianza tipica degli ultimi frame
  tw: number // dimensioni del template (possono essere più grandi del riquadro, vedi sotto)
  th: number
  points: Point[] // punti per l'optical flow
  /** Area (px²) dell'oggetto staccato dallo sfondo: undefined = da misurare, null = non
   * distinguibile dallo sfondo (si usa solo il template). */
  objArea?: number | null
}

export interface StepResult {
  center: Point
  box: Rect
  state: TrackState
  confidence: number
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max)
}

function centerOf(r: Rect): Point {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

function boxAt(c: Point, ref: Rect): Rect {
  return { x: c.x - ref.width / 2, y: c.y - ref.height / 2, width: ref.width, height: ref.height }
}

function seedGridPoints(box: Rect): Point[] {
  const pts: Point[] = []
  for (let r = 1; r < GRID; r++) for (let c = 1; c < GRID; c++) pts.push({ x: box.x + (box.width * c) / GRID, y: box.y + (box.height * r) / GRID })
  return pts
}

/** Ritaglio tw×th centrato in c (clampato dentro l'immagine). */
function patchAt(cv: CV, img: CV, c: Point, tw: number, th: number): CV | null {
  if (img.cols < tw || img.rows < th) return null
  const x = Math.round(clamp(c.x - tw / 2, 0, img.cols - tw))
  const y = Math.round(clamp(c.y - th / 2, 0, img.rows - th))
  const roi = img.roi(new cv.Rect(x, y, tw, th))
  const copy = roi.clone()
  roi.delete()
  return copy
}

/** Scarto tra c e il centro del ritaglio che patchAt prende attorno a c. */
function patchOffset(img: CV, c: Point, tw: number, th: number): Point {
  return {
    x: c.x - tw / 2 - Math.round(clamp(c.x - tw / 2, 0, img.cols - tw)),
    y: c.y - th / 2 - Math.round(clamp(c.y - th / 2, 0, img.rows - th)),
  }
}

/** Canali di colore da confrontare: RGB, oppure il solo canale disponibile. */
function colorChannels(img: CV): number {
  return Math.min(3, img.channels())
}

/** Colore medio della parte centrale del riquadro centrato in c. */
function coreMean(cv: CV, img: CV, c: Point, box: Rect): number[] {
  const { w, h } = coreSize(box)
  const p = patchAt(cv, img, c, w, h)
  if (!p) return new Array(colorChannels(img)).fill(0)
  const m = (cv.mean(p) as number[]).slice(0, colorChannels(img))
  p.delete()
  return m
}

/** Differenza tra due colori: quella del canale più diverso. */
function colorDistance(a: number[], b: number[]): number {
  return Math.max(...a.map((v, i) => Math.abs(v - b[i])))
}

function stdDev(cv: CV, m: CV): number {
  const mean = new cv.Mat()
  const sd = new cv.Mat()
  try {
    cv.meanStdDev(m, mean, sd)
    return sd.doubleAt(0, 0)
  } finally {
    mean.delete()
    sd.delete()
  }
}

/** Inizializza il tracking dal riquadro disegnato dall'utente. Se l'interno è uniforme (pallina
 * a tinta unita con riquadro stretto) il template viene allargato finché include abbastanza
 * bordo/sfondo da essere riconoscibile: un template piatto non si può localizzare.
 * `color` è lo stesso fotogramma a colori (vedi stepTracking). */
export function initTracking(cv: CV, gray: CV, box: Rect, color: CV = gray): TrackState {
  const c = centerOf(box)
  let tw = Math.max(8, Math.round(box.width))
  let th = Math.max(8, Math.round(box.height))
  let template = patchAt(cv, gray, c, tw, th)
  for (let i = 0; i < 3 && template && stdDev(cv, template) < MIN_TEMPLATE_STDDEV; i++) {
    const nw = Math.min(gray.cols, Math.round(tw * 1.4))
    const nh = Math.min(gray.rows, Math.round(th * 1.4))
    const bigger = patchAt(cv, gray, c, nw, nh)
    if (!bigger) break
    template.delete()
    template = bigger
    tw = nw
    th = nh
  }
  if (!template) throw new Error('Riquadro più grande del video')
  const core = coreMean(cv, color, c, box)
  return {
    box, template, recent: null, tw, th, points: seedGridPoints(box),
    templateOff: patchOffset(gray, c, tw, th), recentOff: { x: 0, y: 0 }, core, recentCore: core, avgScore: null,
  }
}

/** Posizione prevista nel prossimo frame dagli ultimi centri (dal più vecchio al più recente):
 * accelerazione costante con 3 punti, velocità costante con 2. */
export function predictNext(history: Point[]): { at: Point; speed: number } | null {
  const n = history.length
  if (n === 0) return null
  const c1 = history[n - 1]
  if (n === 1) return { at: c1, speed: 0 }
  const c2 = history[n - 2]
  const v = { x: c1.x - c2.x, y: c1.y - c2.y }
  const speed = Math.hypot(v.x, v.y)
  if (n === 2) return { at: { x: c1.x + v.x, y: c1.y + v.y }, speed }
  const c3 = history[n - 3]
  // accelerazione limitata: un errore su un punto non deve far "esplodere" la predizione
  const lim = Math.max(4, speed * 0.5)
  const ax = clamp(c1.x - 2 * c2.x + c3.x, -lim, lim)
  const ay = clamp(c1.y - 2 * c2.y + c3.y, -lim, lim)
  return { at: { x: c1.x + v.x + ax, y: c1.y + v.y + ay }, speed }
}

interface Match {
  center: Point
  score: number
}

/** Fotogramma precedente e posizione che l'oggetto aveva lì. */
interface Before {
  img: CV
  at: Point
  radius: number // entro questa distanza l'oggetto può essersi spostato poco o essere fermo
}

/** Per ogni posizione del template nella regione: true se lì nulla è cambiato rispetto al
 * fotogramma precedente. null se il criterio non è applicabile (si muove tutta l'immagine). */
function staticMap(cv: CV, region: CV, prev: CV, rect: CV, tw: number, th: number): { data: Float32Array; limit: number; cols: number; free: () => void } | null {
  const before = prev.roi(rect)
  const diff = new cv.Mat()
  const avg = new cv.Mat()
  try {
    cv.absdiff(region, before, diff)
    diff.convertTo(diff, cv.CV_32F)
    cv.blur(diff, avg, new cv.Size(tw, th))
    const data = avg.data32F as Float32Array
    // rumore di fondo: la variazione delle zone ferme, che sono la maggior parte
    const sample: number[] = []
    const step = Math.max(1, Math.floor(data.length / 400))
    for (let i = 0; i < data.length; i += step) sample.push(data[i])
    const noise = sample.sort((a, b) => a - b)[Math.floor(sample.length * 0.25)]
    if (noise > MAX_STATIC_NOISE) {
      avg.delete()
      return null
    }
    return { data, limit: noise * 1.35 + 0.5, cols: avg.cols, free: () => avg.delete() }
  } finally {
    before.delete()
    diff.delete()
  }
}

/** Colore del centro dell'oggetto: lì, a differenza del resto del riquadro, non c'è sfondo. */
interface Core {
  color: CV // fotogramma corrente a colori
  values: number[][] // colori attesi
  w: number // lati dell'area centrale
  h: number
}

function coreSize(box: Rect): { w: number; h: number } {
  return { w: Math.max(3, Math.round(box.width * 0.4)), h: Math.max(3, Math.round(box.height * 0.4)) }
}

function coreOf(state: TrackState, color: CV): Core {
  return { color, values: [state.core, state.recentCore], ...coreSize(state.box) }
}

/** Cerca il template in un'area (centro c, semi-ampiezza margin oltre il template) e ritorna il
 * centro del miglior punto, raffinato al sotto-pixel con un'interpolazione parabolica.
 * Se l'oggetto si è spostato, dove è arrivato l'immagine è cambiata: un punto lontano dall'ultima
 * posizione e identico a prima è sfondo che gli somiglia, e viene penalizzato. Conta anche il
 * colore al centro: il template contiene pure lo sfondo attorno, che altrimenti lo trattiene. */
function searchAround(cv: CV, img: CV, tpl: CV, off: Point, c: Point, margin: number, before: Before | null, core: Core): Match | null {
  const tw = tpl.cols
  const th = tpl.rows
  const x0 = Math.round(clamp(c.x - tw / 2 - margin, 0, img.cols - 1))
  const y0 = Math.round(clamp(c.y - th / 2 - margin, 0, img.rows - 1))
  const x1 = Math.round(clamp(c.x + tw / 2 + margin, 0, img.cols))
  const y1 = Math.round(clamp(c.y + th / 2 + margin, 0, img.rows))
  if (x1 - x0 < tw || y1 - y0 < th) return null
  const rect = new cv.Rect(x0, y0, x1 - x0, y1 - y0)
  const region = img.roi(rect)
  const res = new cv.Mat()
  const still = before && before.img.cols === img.cols && before.img.rows === img.rows ? staticMap(cv, region, before.img, rect, tw, th) : null
  const halfW = tw >> 1
  const halfH = th >> 1
  const penalty = (yy: number, xx: number) =>
    still && before &&
    Math.hypot(x0 + xx + tw / 2 - before.at.x, y0 + yy + th / 2 - before.at.y) > before.radius &&
    still.data[(yy + halfH) * still.cols + xx + halfW] < still.limit
      ? STATIC_PENALTY
      : 1
  const centers = new cv.Mat()
  try {
    cv.matchTemplate(region, tpl, res, cv.TM_CCOEFF_NORMED)
    const colorRegion = core.color.roi(rect)
    cv.blur(colorRegion, centers, new cv.Size(core.w, core.h))
    colorRegion.delete()
    const centerData = centers.data as Uint8Array
    const channels = centers.channels()
    const compared = colorChannels(centers)
    const coreWeight = (yy: number, xx: number) => {
      const at = ((yy + halfH) * centers.cols + xx + halfW) * channels
      let nearest = Infinity
      for (const value of core.values) {
        let d = 0
        for (let i = 0; i < compared; i++) d = Math.max(d, Math.abs(centerData[at + i] - value[i]))
        nearest = Math.min(nearest, d)
      }
      return Math.exp(-0.5 * (nearest / CORE_TOLERANCE) ** 2)
    }
    // Scelta del massimo pesata con la vicinanza a c (la predizione): a parità di somiglianza
    // vince la posizione coerente con la traiettoria. Evita che il template "resti agganciato"
    // allo sfondo dove l'oggetto si trovava un fotogramma prima. Il punteggio restituito è
    // quello vero (non pesato).
    const data = res.data32F as Float32Array
    const sigma = Math.max(8, margin)
    let x = 0
    let y = 0
    let bestW = -Infinity
    for (let yy = 0; yy < res.rows; yy++) {
      const dy = y0 + yy + th / 2 - c.y
      for (let xx = 0; xx < res.cols; xx++) {
        const v = data[yy * res.cols + xx]
        if (!Number.isFinite(v)) continue
        const dx = x0 + xx + tw / 2 - c.x
        const w = v * coreWeight(yy, xx) * penalty(yy, xx) * Math.exp(-0.5 * (dx * dx + dy * dy) / (sigma * sigma))
        if (w > bestW) {
          bestW = w
          x = xx
          y = yy
        }
      }
    }
    if (bestW === -Infinity) return null
    const score = Math.max(0, data[y * res.cols + x]) * penalty(y, x)
    const at = (yy: number, xx: number) => res.floatAt(yy, xx)
    const sub = (l: number, m: number, r: number) => {
      const d = l - 2 * m + r
      return d < 0 ? clamp((l - r) / (2 * d), -0.5, 0.5) : 0
    }
    const dx = x > 0 && x < res.cols - 1 ? sub(at(y, x - 1), at(y, x), at(y, x + 1)) : 0
    const dy = y > 0 && y < res.rows - 1 ? sub(at(y - 1, x), at(y, x), at(y + 1, x)) : 0
    return { center: { x: x0 + x + dx + tw / 2 + off.x, y: y0 + y + dy + th / 2 + off.y }, score }
  } finally {
    region.delete()
    res.delete()
    centers.delete()
    still?.free()
  }
}

/** Miglior corrispondenza tra template originale e recente attorno a c. */
function bestAround(cv: CV, img: CV, state: TrackState, c: Point, margin: number, before: Before | null, color: CV): Match | null {
  let best: Match | null = null
  for (const [tpl, off] of [[state.template, state.templateOff], [state.recent, state.recentOff]]) {
    if (!tpl) continue
    const m = searchAround(cv, img, tpl, off, c, margin, before, coreOf(state, color))
    if (m && (!best || m.score > best.score)) best = m
  }
  return best
}

/** Ricerca su tutto il frame a 1/4 di risoluzione, poi raffinata a piena risoluzione. */
function globalSearch(cv: CV, img: CV, state: TrackState, before: Before, color: CV): Match | null {
  if (state.tw < 16 || state.th < 16) return null // template troppo piccolo da rimpicciolire
  const small = new cv.Mat()
  const smallTpl = new cv.Mat()
  const tmp = new cv.Mat()
  const res = new cv.Mat()
  try {
    cv.pyrDown(img, tmp)
    cv.pyrDown(tmp, small)
    cv.pyrDown(state.template, tmp)
    cv.pyrDown(tmp, smallTpl)
    if (small.cols < smallTpl.cols || small.rows < smallTpl.rows) return null
    cv.matchTemplate(small, smallTpl, res, cv.TM_CCOEFF_NORMED)
    const mm = cv.minMaxLoc(res)
    if (!Number.isFinite(mm.maxVal)) return null
    const coarse = { x: (mm.maxLoc.x + smallTpl.cols / 2) * 4, y: (mm.maxLoc.y + smallTpl.rows / 2) * 4 }
    return bestAround(cv, img, state, coarse, 8, before, color)
  } finally {
    small.delete()
    smallTpl.delete()
    tmp.delete()
    res.delete()
  }
}

/** Candidato da optical flow (Lucas-Kanade) sui punti del riquadro: utile per oggetti con texture. */
function flowCandidate(cv: CV, prevGray: CV, currGray: CV, state: TrackState): Point | null {
  const n = state.points.length
  if (n === 0) return null
  const prevPts = cv.matFromArray(n, 1, cv.CV_32FC2, state.points.flatMap((p) => [p.x, p.y]))
  const nextPts = new cv.Mat()
  const status = new cv.Mat()
  const err = new cv.Mat()
  try {
    cv.calcOpticalFlowPyrLK(prevGray, currGray, prevPts, nextPts, status, err, new cv.Size(21, 21), 3)
    const old = centerOf(state.box)
    const moves: Point[] = []
    for (let i = 0; i < n; i++) {
      if (status.data[i] !== 1) continue
      moves.push({ x: nextPts.data32F[i * 2] - state.points[i].x, y: nextPts.data32F[i * 2 + 1] - state.points[i].y })
    }
    if (moves.length < MIN_SURVIVING_POINTS) return null
    // mediana degli spostamenti: robusta ai punti finiti sullo sfondo
    const med = (a: number[]) => a.sort((p, q) => p - q)[Math.floor(a.length / 2)]
    return { x: old.x + med(moves.map((m) => m.x)), y: old.y + med(moves.map((m) => m.y)) }
  } finally {
    prevPts.delete()
    nextPts.delete()
    status.delete()
    err.delete()
  }
}

const FG_THRESHOLD = 30 // differenza (sul canale di colore più diverso) oltre cui un pixel è "in primo piano"
const MIN_BLOB_SCORE = 0.35
const NO_BLOB_MAX_CONFIDENCE = 0.4 // senza conferma dallo sfondo il solo template è poco affidabile

/** Dati per la sottrazione dello sfondo: immagini RGB rimpicciolite di `scale`. */
export interface ForegroundInput {
  background: CV // sfondo (mediana)
  prev: CV // fotogramma precedente
  curr: CV // fotogramma corrente
  scale: number
}

interface Blob {
  center: Point // px a piena risoluzione
  area: number // px² a piena risoluzione
}

/** Regioni in primo piano (diverse dallo sfondo) dentro rect (piena risoluzione), con area e
 * baricentro. La differenza è il massimo tra i tre canali di colore. */
function foregroundBlobs(cv: CV, img: CV, bg: CV, scale: number, rect: Rect): Blob[] {
  const x0 = Math.round(clamp(rect.x * scale, 0, img.cols - 1))
  const y0 = Math.round(clamp(rect.y * scale, 0, img.rows - 1))
  const w = Math.round(clamp((rect.x + rect.width) * scale, 0, img.cols)) - x0
  const h = Math.round(clamp((rect.y + rect.height) * scale, 0, img.rows)) - y0
  if (w < 3 || h < 3) return []
  const r = new cv.Rect(x0, y0, w, h)
  const a = img.roi(r)
  const b = bg.roi(r)
  const diff = new cv.Mat()
  const planes = new cv.MatVector()
  const fg = new cv.Mat()
  const labels = new cv.Mat()
  const stats = new cv.Mat()
  const cents = new cv.Mat()
  const k3 = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3))
  try {
    cv.absdiff(a, b, diff)
    cv.split(diff, planes)
    const c0 = planes.get(0)
    const c1 = planes.get(1)
    const c2 = planes.get(2)
    cv.max(c0, c1, fg)
    cv.max(fg, c2, fg)
    c0.delete()
    c1.delete()
    c2.delete()
    cv.threshold(fg, fg, FG_THRESHOLD, 255, cv.THRESH_BINARY)
    cv.morphologyEx(fg, fg, cv.MORPH_OPEN, k3) // toglie il rumore puntiforme
    cv.dilate(fg, fg, k3) // riunisce i pezzi di un oggetto mosso
    const n = cv.connectedComponentsWithStats(fg, labels, stats, cents, 8, cv.CV_32S)
    const out: Blob[] = []
    for (let i = 1; i < n; i++) {
      out.push({
        area: stats.intAt(i, cv.CC_STAT_AREA) / (scale * scale),
        center: { x: (x0 + cents.doubleAt(i, 0) + 0.5) / scale - 0.5, y: (y0 + cents.doubleAt(i, 1) + 0.5) / scale - 0.5 },
      })
    }
    return out
  } finally {
    a.delete()
    b.delete()
    diff.delete()
    planes.delete()
    fg.delete()
    labels.delete()
    stats.delete()
    cents.delete()
    k3.delete()
  }
}

/** Area dell'oggetto nel riquadro: la regione in primo piano più grande vicino al centro. */
function measureObjectArea(cv: CV, fgIn: ForegroundInput, box: Rect): number | null {
  const blobs = foregroundBlobs(cv, fgIn.prev, fgIn.background, fgIn.scale, box)
  const c = centerOf(box)
  const near = blobs.filter((b) => Math.abs(b.center.x - c.x) < box.width / 2 && Math.abs(b.center.y - c.y) < box.height / 2)
  const area = near.reduce((m, b) => Math.max(m, b.area), 0)
  return area * fgIn.scale * fgIn.scale >= 6 ? area : null
}

/** Candidato "oggetto in movimento": tra le regioni diverse dallo sfondo vicino alla predizione,
 * quella con area simile all'oggetto e più vicina alla traiettoria prevista. Il mosso allunga
 * l'oggetto: fino a 3 volte l'area originale non viene penalizzato. */
function blobCandidate(cv: CV, fgIn: ForegroundInput, state: TrackState, pred: Point, margin: number): Match | null {
  const objArea = state.objArea
  if (!objArea) return null
  const half = margin + Math.max(state.box.width, state.box.height)
  const blobs = foregroundBlobs(cv, fgIn.curr, fgIn.background, fgIn.scale, { x: pred.x - half, y: pred.y - half, width: half * 2, height: half * 2 })
  let best: Match | null = null
  for (const b of blobs) {
    const ratio = b.area / objArea
    if (ratio < 0.2) continue
    const areaScore = ratio < 1 ? ratio : ratio <= 3 ? 1 : 3 / ratio
    const d = Math.hypot(b.center.x - pred.x, b.center.y - pred.y)
    const distScore = Math.exp(-((d / margin) ** 2))
    const score = Math.sqrt(areaScore) * distScore
    if (!best || score > best.score) best = { center: b.center, score }
  }
  return best
}

/** Somiglianza (0..1) dell'immagine in c con il migliore dei due template, con un piccolo
 * margine per assorbire l'errore di posizione del candidato. */
function scoreAt(cv: CV, img: CV, state: TrackState, c: Point, before: Before, color: CV): Match | null {
  return bestAround(cv, img, state, c, 3, before, color)
}

/** Controlla che nel punto trovato ci sia davvero l'oggetto. Quando sparisce (coperto o fuori
 * campo) resta sempre un pezzo di sfondo che gli somiglia un po': lo tradiscono il calo improvviso
 * di somiglianza e il colore al centro diverso. In quel caso abbassa la confidenza, così viene
 * chiesto all'utente dov'è l'oggetto, e il template non "impara" lo sfondo. */
function verify(cv: CV, color: CV, state: TrackState, m: Match): Match {
  const core = coreMean(cv, color, m.center, state.box)
  const coreDiff = Math.min(colorDistance(core, state.core), colorDistance(core, state.recentCore))
  const dropped = state.avgScore !== null && m.score < state.avgScore - SCORE_DROP
  const suspicious = (dropped && coreDiff > 12) || (m.score < 0.75 && coreDiff > 30) || coreDiff > 60
  if (suspicious) return { ...m, score: Math.min(m.score, LOST_CONFIDENCE) }
  if (m.score < CONFIRMED_CONFIDENCE && coreDiff < 15) {
    // La somiglianza cala anche solo perché è cambiato lo sfondo attorno: se al centro c'è il
    // colore giusto e tutt'intorno no, l'oggetto è lì.
    const { width: w, height: h } = state.box
    const around = [{ x: w, y: 0 }, { x: -w, y: 0 }, { x: 0, y: h }, { x: 0, y: -h }]
    const isolated = around.every((o) => colorDistance(core, coreMean(cv, color, { x: m.center.x + o.x * 0.8, y: m.center.y + o.y * 0.8 }, state.box)) > 30)
    if (isolated) return { ...m, score: CONFIRMED_CONFIDENCE }
  }
  return m
}

/**
 * Avanza il tracking di un frame.
 * @param history ultimi centri noti dell'oggetto in frame consecutivi (dal più vecchio), fino al
 *   frame precedente incluso: servono a prevedere il moto. Se vuoto si usa il riquadro attuale.
 * @param color il frame corrente a colori (RGBA): in scala di grigi una pallina arancione su un
 *   muro verde quasi non si distingue. Va passato sempre o mai, anche a initTracking.
 */
export function stepTracking(
  cv: CV,
  prevGray: CV,
  currGray: CV,
  state: TrackState,
  searchMargin = DEFAULT_SEARCH_MARGIN,
  history: Point[] = [],
  fgIn: ForegroundInput | null = null,
  color: CV = currGray,
): StepResult {
  const hist = history.length > 0 ? history : [centerOf(state.box)]
  const pred = predictNext(hist)!
  // l'incertezza cresce con la velocità: a 40 px/frame anche un piccolo errore di accelerazione conta
  const margin = searchMargin + pred.speed * 0.5

  // 1) Con lo sfondo noto (videocamera ferma) l'oggetto è la regione che se ne differenzia:
  //    è il metodo più affidabile per palline a tinta unita, veloci e mosse.
  let objArea = state.objArea
  if (fgIn && objArea === undefined) objArea = measureObjectArea(cv, fgIn, state.box)
  const withArea: TrackState = { ...state, objArea }
  if (fgIn && objArea) {
    const blob = blobCandidate(cv, fgIn, withArea, pred.at, margin)
    if (blob && blob.score >= MIN_BLOB_SCORE) return finish(cv, currGray, color, withArea, blob)
  }

  // 2) Altrimenti template matching attorno alla predizione + optical flow
  const last = hist[hist.length - 1]
  const before: Before = { img: prevGray, at: last, radius: Math.min(state.tw, state.th) / 2 }
  const candidates: Match[] = []
  const local = bestAround(cv, currGray, state, pred.at, margin, before, color)
  if (local) candidates.push(local)
  const flow = flowCandidate(cv, prevGray, currGray, state)
  if (flow) {
    const s = scoreAt(cv, currGray, state, flow, before, color)
    if (s) candidates.push(s)
  }
  let best = candidates.reduce<Match | null>((b, m) => (!b || m.score > b.score ? m : b), null)

  if (!best || best.score < LOST_SCORE) {
    const g = globalSearch(cv, currGray, state, before, color)
    if (g && g.score >= GLOBAL_MIN_SCORE && (!best || g.score > best.score)) best = g
  }

  if (!best) {
    // nessun candidato valido: resta fermo all'ultima posizione, confidenza nulla
    return { center: centerOf(state.box), box: state.box, state: { ...withArea, points: seedGridPoints(state.box) }, confidence: 0 }
  }
  best = verify(cv, color, state, best)
  // Se lo sfondo è noto ma nessuna regione in movimento conferma la posizione, il template da
  // solo tende ad "agganciarsi" allo sfondo dove l'oggetto era: confidenza limitata, così
  // viene chiesta una conferma all'utente invece di proseguire su un punto sbagliato.
  if (fgIn && objArea) best = { ...best, score: Math.min(best.score, NO_BLOB_MAX_CONFIDENCE) }
  return finish(cv, currGray, color, withArea, best)
}

function finish(cv: CV, img: CV, color: CV, state: TrackState, best: Match): StepResult {
  const box = boxAt(best.center, state.box)
  let { recent, recentOff, recentCore, avgScore } = state
  if (best.score >= RECENT_UPDATE_SCORE) {
    const p = patchAt(cv, img, best.center, state.tw, state.th)
    if (p) {
      recent?.delete()
      recent = p
      recentOff = patchOffset(img, best.center, state.tw, state.th)
      const now = coreMean(cv, color, best.center, state.box)
      recentCore = recentCore.map((v, i) => v * 0.8 + now[i] * 0.2)
    }
  }
  avgScore = avgScore === null ? best.score : avgScore * 0.7 + best.score * 0.3
  return { center: best.center, box, state: { ...state, box, recent, recentOff, recentCore, avgScore, points: seedGridPoints(box) }, confidence: best.score }
}

export function disposeTrackState(state: TrackState) {
  state.template?.delete()
  state.recent?.delete()
}
