// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CV = any

declare global {
  interface Window {
    cv?: CV
  }
}

// Caricato come <script> classico (non import ESM): il bundler (Rolldown) reincarta il default
// export di opencv-js — che è una Promise nativa — in un oggetto che ha il prototype di Promise
// ma non i suoi internal slot, e va in crash al primo .then(). Lo script tag bypassa del tutto
// l'interop CJS/ESM ed espone semplicemente window.cv, come previsto dal pacchetto stesso.
import cvScriptUrl from '@techstark/opencv-js/dist/opencv.js?url'

let readyPromise: Promise<CV> | null = null

/** Carica OpenCV.js (WASM, ~8MB) in un chunk separato al primo utilizzo e risolve quando è pronto.
 * Sicuro da chiamare più volte: le chiamate successive riusano la stessa promise. */
export function loadOpenCv(): Promise<CV> {
  if (readyPromise) return readyPromise

  readyPromise = new Promise<CV>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = cvScriptUrl
    script.async = true
    script.onerror = () => reject(new Error('Impossibile caricare OpenCV.js'))
    script.onload = () => {
      const mod = window.cv
      if (!mod) {
        reject(new Error('OpenCV.js caricato ma window.cv non è definito'))
        return
      }
      if (mod instanceof Promise) {
        mod.then(resolve, reject)
        return
      }
      if (mod.Mat) {
        resolve(mod)
        return
      }
      mod.onRuntimeInitialized = () => resolve(mod)
    }
    document.head.appendChild(script)
  })
  // rete assente o instabile: la prossima chiamata riprova invece di restituire lo stesso errore
  readyPromise.catch(() => {
    readyPromise = null
  })

  return readyPromise
}
