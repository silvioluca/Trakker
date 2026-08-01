// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CV = any

let readyPromise: Promise<CV> | null = null

/** Carica OpenCV.js (WASM, ~8MB) in un chunk separato al primo utilizzo e risolve quando è pronto.
 * Sicuro da chiamare più volte: le chiamate successive riusano la stessa promise. */
export function loadOpenCv(): Promise<CV> {
  if (readyPromise) return readyPromise

  readyPromise = (async () => {
    const { default: cvModule } = await import('@techstark/opencv-js')
    const mod = cvModule as unknown as CV
    if (mod instanceof Promise) {
      return await mod
    }
    if (mod.Mat) {
      return mod
    }
    await new Promise<void>((resolve) => {
      mod.onRuntimeInitialized = () => resolve()
    })
    return mod
  })()

  return readyPromise
}
