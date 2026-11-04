import type { CV } from './opencvLoader'

/** Quale informazione dell'immagine usa il tracker. "sat" (saturazione) fa risaltare oggetti
 * colorati su sfondi grigi/bianchi/neri; i singoli canali aiutano con oggetti di un colore netto. */
export type TrackChannel = 'gray' | 'r' | 'g' | 'b' | 'sat'

export const TRACK_CHANNELS: { value: TrackChannel; label: string }[] = [
  { value: 'gray', label: 'Luminosità (standard)' },
  { value: 'sat', label: 'Saturazione (oggetti colorati)' },
  { value: 'r', label: 'Canale rosso' },
  { value: 'g', label: 'Canale verde' },
  { value: 'b', label: 'Canale blu' },
]

export interface PreprocessOptions {
  channel: TrackChannel
  equalize: boolean
  denoise: boolean
}

/** Copia un singolo canale di un Mat multicanale. (cv.extractChannel non esiste in questa build
 * di OpenCV.js: si usa split, che invece è disponibile.) */
function channelOf(cv: CV, src: CV, index: number): CV {
  const planes = new cv.MatVector()
  try {
    cv.split(src, planes)
    const plane = planes.get(index)
    const copy = plane.clone()
    plane.delete()
    return copy
  } finally {
    planes.delete()
  }
}

/** Converte il frame RGBA nell'immagine a un canale su cui lavora il tracker. Il chiamante
 * deve fare delete() del Mat restituito. */
export function toTrackingImage(cv: CV, rgba: CV, opts: PreprocessOptions): CV {
  let out: CV
  if (opts.channel === 'sat') {
    const rgb = new cv.Mat()
    const hsv = new cv.Mat()
    cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB)
    cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV)
    out = channelOf(cv, hsv, 1)
    rgb.delete()
    hsv.delete()
  } else if (opts.channel === 'r' || opts.channel === 'g' || opts.channel === 'b') {
    out = channelOf(cv, rgba, { r: 0, g: 1, b: 2 }[opts.channel])
  } else {
    out = new cv.Mat()
    cv.cvtColor(rgba, out, cv.COLOR_RGBA2GRAY)
  }
  if (opts.denoise) cv.GaussianBlur(out, out, new cv.Size(5, 5), 0)
  if (opts.equalize) cv.equalizeHist(out, out)
  return out
}

/** Filtro canvas per luminosità/contrasto/saturazione ('none' se neutro). */
export function frameFilter(brightness: number, contrast: number, saturation: number): string {
  if (brightness === 1 && contrast === 1 && saturation === 1) return 'none'
  return `brightness(${brightness}) contrast(${contrast}) saturate(${saturation})`
}
