import type { CV } from './opencvLoader'

/** Numero di fotogrammi campionati per stimare lo sfondo. */
export const BACKGROUND_SAMPLES = 15
/** Larghezza massima delle immagini usate per sfondo e primo piano (velocità). */
const MAX_WIDTH = 640

/** Fattore di riduzione per un video largo `width` px (1 = nessuna riduzione). */
export function foregroundScale(width: number): number {
  return Math.min(1, MAX_WIDTH / width)
}

/** Copia RGB (3 canali), rimpicciolita di `scale`, dell'immagine RGBA del canvas. Lo sfondo
 * si confronta a colori: una pallina arancione su fondo grigio ha quasi la stessa luminosità
 * dello sfondo (in scala di grigi "sparisce"), ma un colore nettamente diverso. */
export function toSmallRgb(cv: CV, rgba: CV, scale: number): CV {
  const rgb = new cv.Mat()
  cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB)
  if (scale >= 1) return rgb
  const small = new cv.Mat()
  cv.resize(rgb, small, new cv.Size(Math.round(rgba.cols * scale), Math.round(rgba.rows * scale)), 0, 0, cv.INTER_AREA)
  rgb.delete()
  return small
}

/**
 * Sfondo della scena come mediana, pixel per pixel (e canale per canale), di alcuni fotogrammi
 * presi lungo il video. Con la videocamera ferma, ciò che si muove compare solo in pochi campioni
 * e la mediana lo elimina: resta lo sfondo "pulito". Il chiamante deve fare delete() sia dei
 * frame passati sia del Mat restituito.
 */
export function medianBackground(cv: CV, frames: CV[]): CV | null {
  if (frames.length < 3) return null
  const { rows, cols } = frames[0]
  const type = frames[0].type()
  if (frames.some((f) => f.rows !== rows || f.cols !== cols || f.type() !== type)) return null
  const n = frames.length
  const data = frames.map((f) => f.data as Uint8Array)
  const out = new Uint8Array(data[0].length)
  const buf = new Uint8Array(n)
  const mid = n >> 1
  for (let i = 0; i < out.length; i++) {
    // insertion sort su pochi valori: molto più veloce di Array.sort per n ~ 15
    for (let k = 0; k < n; k++) {
      const v = data[k][i]
      let j = k - 1
      while (j >= 0 && buf[j] > v) {
        buf[j + 1] = buf[j]
        j--
      }
      buf[j + 1] = v
    }
    out[i] = buf[mid]
  }
  return cv.matFromArray(rows, cols, type, out)
}
