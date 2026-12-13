/*
 * Fps letti direttamente dal file (MP4/MOV, cioè ciò che registrano i telefoni).
 *
 * Contare i fotogrammi durante la riproduzione sottostima gli fps quando il dispositivo è lento e
 * ne salta qualcuno (e non può superare la frequenza dello schermo, quindi sbaglia sempre gli
 * slow-motion). La tabella "stts" del file contiene invece la durata esatta di ogni fotogramma.
 */

const MAX_MOOV_BYTES = 64 * 1024 * 1024

interface Box {
  type: string
  start: number // inizio del contenuto (dopo l'intestazione)
  end: number
}

function readBoxHeader(view: DataView, at: number, limit: number): Box | null {
  if (at + 8 > view.byteLength) return null
  let size = view.getUint32(at)
  const type = String.fromCharCode(view.getUint8(at + 4), view.getUint8(at + 5), view.getUint8(at + 6), view.getUint8(at + 7))
  let header = 8
  if (size === 1) {
    if (at + 16 > view.byteLength) return null
    size = view.getUint32(at + 8) * 2 ** 32 + view.getUint32(at + 12)
    header = 16
  } else if (size === 0) {
    size = limit - at // fino alla fine del file
  }
  if (size < header) return null
  return { type, start: at + header, end: at + size }
}

function childBoxes(view: DataView, start: number, end: number): Box[] {
  const out: Box[] = []
  let at = start
  while (at + 8 <= end) {
    const box = readBoxHeader(view, at, end)
    if (!box || box.end > end) break
    out.push(box)
    at = box.end
  }
  return out
}

function findPath(view: DataView, parent: Box, path: string[]): Box | null {
  let current: Box | undefined = parent
  for (const type of path) {
    current = childBoxes(view, current.start, current.end).find((b) => b.type === type)
    if (!current) return null
  }
  return current
}

/** Fps medi della traccia video, o null se il file non è un MP4/MOV leggibile. */
export async function readMp4Fps(file: File): Promise<number | null> {
  try {
    let at = 0
    while (at + 8 <= file.size) {
      const head = new DataView(await file.slice(at, at + 16).arrayBuffer())
      const box = readBoxHeader(head, 0, file.size - at)
      if (!box) return null
      if (box.type !== 'moov') {
        at += box.end
        continue
      }
      if (box.end > MAX_MOOV_BYTES) return null
      const view = new DataView(await file.slice(at, at + box.end).arrayBuffer())
      const moov: Box = { ...box, end: Math.min(box.end, view.byteLength) }
      for (const trak of childBoxes(view, moov.start, moov.end)) {
        if (trak.type !== 'trak') continue
        const fps = trackFps(view, trak)
        if (fps !== null) return fps
      }
      return null
    }
  } catch {
    // file non leggibile o malformato: il chiamante stima gli fps riproducendo il video
  }
  return null
}

function trackFps(view: DataView, trak: Box): number | null {
  const hdlr = findPath(view, trak, ['mdia', 'hdlr'])
  const mdhd = findPath(view, trak, ['mdia', 'mdhd'])
  const stts = findPath(view, trak, ['mdia', 'minf', 'stbl', 'stts'])
  if (!hdlr || !mdhd || !stts) return null
  if (view.getUint32(hdlr.start + 8) !== 0x76696465) return null // 'vide'
  const timescale = view.getUint32(mdhd.start + (view.getUint8(mdhd.start) === 1 ? 20 : 12))
  const entries = view.getUint32(stts.start + 4)
  let frames = 0
  let ticks = 0
  for (let i = 0; i < entries; i++) {
    const count = view.getUint32(stts.start + 8 + i * 8)
    frames += count
    ticks += count * view.getUint32(stts.start + 12 + i * 8)
  }
  const fps = (frames * timescale) / ticks
  return frames > 1 && Number.isFinite(fps) && fps >= 1 && fps <= 1000 ? fps : null
}
