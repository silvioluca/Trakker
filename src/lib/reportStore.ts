import type { VarKey } from './variables'

/** Istantanea del grafico principale (assi scelti e fit attivo), letta quando si genera la
 * relazione: così il documento riporta lo stesso grafico che l'utente sta guardando. */
export interface MainGraphSnapshot {
  xVar: VarKey
  yVar: VarKey
  xLog: boolean
  yLog: boolean
  fit: {
    label: string
    equation: string
    r2: number
    rangeMin: number
    rangeMax: number
    curve: { x: number; y: number }[]
  } | null
}

let snapshot: MainGraphSnapshot = { xVar: 't', yVar: 'y', xLog: false, yLog: false, fit: null }

export function setMainGraphSnapshot(s: MainGraphSnapshot) {
  snapshot = s
}

export function getMainGraphSnapshot(): MainGraphSnapshot {
  return snapshot
}
