import { createContext, useContext, useEffect, useMemo, useReducer, type Dispatch, type ReactNode } from 'react'
import type {
  AxesState,
  CalibrationState,
  Mode,
  ObjectSeries,
  Point,
  Rect,
  RelativePair,
  TrackedFrame,
  TrackedObject,
  TrackMode,
  VideoMeta,
} from '../types'
import { computeScale } from '../lib/calibration'
import { buildDataRows } from '../lib/physics'
import type { TrackChannel } from '../lib/preprocess'

const OBJECT_COLORS = ['#3b82f6', '#22c55e', '#f97316', '#a855f7', '#eab308', '#06b6d4', '#ec4899', '#14b8a6']

/** crypto.randomUUID manca nei browser meno recenti e sulle pagine http (es. il server di sviluppo
 * aperto dal telefono): lì creare il primo oggetto, a fine calibrazione, mandava in crash l'app. */
function newId(): string {
  return crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function createObject(index: number): TrackedObject {
  return {
    id: newId(),
    label: `Oggetto ${index + 1}`,
    color: OBJECT_COLORS[index % OBJECT_COLORS.length],
    mass: 1,
    roiBox: null,
    trajectory: [],
  }
}

/** Distanza e velocità relativa tra ogni coppia di oggetti, campione per campione allineando i
 * frame in comune (assume che gli oggetti condividano lo stesso video, quindi lo stesso asse frame). */
function computeRelativeSeries(objectSeries: ObjectSeries[]): RelativePair[] {
  const pairs: RelativePair[] = []
  for (let i = 0; i < objectSeries.length; i++) {
    for (let j = i + 1; j < objectSeries.length; j++) {
      const a = objectSeries[i]
      const b = objectSeries[j]
      const bByFrame = new Map(b.rows.map((r) => [r.frame, r]))
      const rows = []
      for (const ra of a.rows) {
        const rb = bByFrame.get(ra.frame)
        if (!rb) continue
        const distance = Math.hypot(ra.x - rb.x, ra.y - rb.y)
        const relSpeed = ra.vx !== null && ra.vy !== null && rb.vx !== null && rb.vy !== null ? Math.hypot(ra.vx - rb.vx, ra.vy - rb.vy) : null
        rows.push({ frame: ra.frame, t: ra.t, distance, relSpeed })
      }
      if (rows.length > 0) pairs.push({ id: `${a.id}-${b.id}`, label: `${a.label}-${b.label}`, rows })
    }
  }
  return pairs
}

interface State {
  videoUrl: string | null
  videoMeta: VideoMeta | null
  mode: Mode
  trackMode: TrackMode
  calibration: CalibrationState
  axes: AxesState
  placingAxes: boolean
  objects: TrackedObject[]
  activeObjectId: string | null
  viewObjectId: string | 'all'
  lowConfidenceObjectId: string | null
  confidenceThreshold: number
  autoRunning: boolean
  currentTime: number
  stepDelayMs: number
  haloMode: boolean
  trailLength: number // punti precedenti visibili nella scia
  showFrameNumbers: boolean
  markerScale: number // moltiplicatore della dimensione di croci e punti
  searchMargin: number // px extra attorno all'ultima posizione per ri-agganciare un oggetto perso
  // "Evidenzia oggetto": regolazioni dell'immagine (valgono anche per il tracker) e aiuti visivi
  brightness: number
  contrast: number
  saturation: number
  dimBackground: number // 0..1, oscura tutto tranne i riquadri degli oggetti
  trackChannel: TrackChannel
  equalize: boolean
  denoise: boolean
  trackerPreview: boolean // mostra l'immagine elaborata che usa il tracker
  playbackRate: number // velocità di riproduzione (rallentatore)
  useBackground: boolean // sottrazione dello sfondo nel tracking (videocamera ferma)
  nextObjectIndex: number
}

const ADVANCED_KEYS = [
  'stepDelayMs',
  'confidenceThreshold',
  'haloMode',
  'trailLength',
  'showFrameNumbers',
  'markerScale',
  'searchMargin',
  'brightness',
  'contrast',
  'saturation',
  'dimBackground',
  'trackChannel',
  'equalize',
  'denoise',
  'trackerPreview',
  'playbackRate',
  'useBackground',
] as const

export type DisplaySettings = Pick<State, (typeof ADVANCED_KEYS)[number]>

function pickAdvanced(s: State): DisplaySettings {
  return Object.fromEntries(ADVANCED_KEYS.map((k) => [k, s[k]])) as DisplaySettings
}

type Action =
  | { type: 'SET_VIDEO'; url: string; meta: VideoMeta }
  | { type: 'SET_FPS'; fps: number }
  | { type: 'SET_MODE'; mode: Mode }
  | { type: 'SET_TRACK_MODE'; trackMode: TrackMode }
  | { type: 'SET_CALIBRATION_POINT'; which: 1 | 2; point: Point }
  | { type: 'SET_CALIBRATION_LENGTH'; meters: number }
  | { type: 'RESET_CALIBRATION' }
  | { type: 'SET_PLACING_AXES'; value: boolean }
  | { type: 'SET_AXES_POINT'; which: 'origin' | 'angleRef'; point: Point }
  | { type: 'ADD_OBJECT' }
  | { type: 'SET_ACTIVE_OBJECT'; id: string }
  | { type: 'REMOVE_OBJECT'; id: string }
  | { type: 'SET_HALO_MODE'; value: boolean }
  | { type: 'SET_SETTINGS'; settings: Partial<DisplaySettings> }
  | { type: 'RESET_ADVANCED' }
  | { type: 'SET_VIEW_OBJECT'; id: string | 'all' }
  | { type: 'SET_ROI_BOX'; objectId: string; box: Rect | null }
  | { type: 'SET_OBJECT_MASS'; objectId: string; mass: number }
  | { type: 'ADD_OR_UPDATE_FRAME'; objectId: string; frame: TrackedFrame }
  | { type: 'REMOVE_FRAME'; objectId: string; frame: number }
  | { type: 'RESTART_ACTIVE_OBJECT' }
  | { type: 'SET_AUTO_RUNNING'; running: boolean }
  | { type: 'SET_LOW_CONFIDENCE'; id: string | null }
  | { type: 'SET_CONFIDENCE_THRESHOLD'; value: number }
  | { type: 'SET_CURRENT_TIME'; time: number }
  | { type: 'SET_STEP_DELAY'; ms: number }
  | { type: 'RESET_FOR_ROTATION' }
  | { type: 'RESET_ALL' }

const initialState: State = {
  videoUrl: null,
  videoMeta: null,
  mode: 'idle',
  trackMode: 'auto',
  calibration: { p1: null, p2: null, realLength: 1, scale: null },
  axes: { origin: null, angleRef: null },
  placingAxes: false,
  objects: [],
  activeObjectId: null,
  viewObjectId: 'all',
  lowConfidenceObjectId: null,
  confidenceThreshold: 0.5,
  autoRunning: false,
  currentTime: 0,
  stepDelayMs: 150,
  haloMode: false,
  trailLength: 20,
  showFrameNumbers: true,
  markerScale: 1,
  searchMargin: 40,
  brightness: 1,
  contrast: 1,
  saturation: 1,
  dimBackground: 0,
  trackChannel: 'gray',
  equalize: false,
  denoise: false,
  trackerPreview: false,
  playbackRate: 1,
  useBackground: false,
  nextObjectIndex: 0,
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'SET_VIDEO':
      return {
        ...initialState,
        videoUrl: action.url,
        videoMeta: action.meta,
        mode: 'calibrate',
        // preferenze dell'utente: sopravvivono al cambio video
        ...pickAdvanced(state),
      }
    case 'SET_FPS':
      return state.videoMeta ? { ...state, videoMeta: { ...state.videoMeta, fps: action.fps } } : state
    case 'SET_MODE':
      return { ...state, mode: action.mode }
    case 'SET_TRACK_MODE':
      return { ...state, trackMode: action.trackMode }
    case 'SET_CALIBRATION_POINT': {
      const point = action.which === 1 ? { p1: action.point } : { p2: action.point }
      const calibration = { ...state.calibration, ...point }
      const scale =
        calibration.p1 && calibration.p2 && calibration.realLength != null
          ? computeScale(calibration.p1, calibration.p2, calibration.realLength)
          : null
      const bothJustCompleted = scale !== null && state.calibration.scale === null
      if (bothJustCompleted && state.mode === 'calibrate') {
        const firstObject = createObject(0)
        return {
          ...state,
          calibration: { ...calibration, scale },
          objects: [firstObject],
          activeObjectId: firstObject.id,
          viewObjectId: firstObject.id,
          nextObjectIndex: 1,
          mode: 'select-roi',
        }
      }
      return { ...state, calibration: { ...calibration, scale } }
    }
    case 'SET_CALIBRATION_LENGTH': {
      const { p1, p2 } = state.calibration
      const scale = p1 && p2 ? computeScale(p1, p2, action.meters) : null
      return { ...state, calibration: { ...state.calibration, realLength: action.meters, scale } }
    }
    case 'RESET_CALIBRATION':
      return { ...state, calibration: initialState.calibration, mode: 'calibrate' }
    case 'SET_PLACING_AXES':
      return { ...state, placingAxes: action.value, axes: action.value ? { origin: null, angleRef: null } : state.axes }
    case 'SET_AXES_POINT': {
      const axes = { ...state.axes, [action.which]: action.point }
      const bothSet = axes.origin !== null && axes.angleRef !== null
      return { ...state, axes, placingAxes: bothSet ? false : state.placingAxes }
    }
    case 'ADD_OBJECT': {
      const obj = createObject(state.nextObjectIndex)
      return {
        ...state,
        objects: [...state.objects, obj],
        activeObjectId: obj.id,
        viewObjectId: obj.id,
        nextObjectIndex: state.nextObjectIndex + 1,
        mode: 'select-roi',
      }
    }
    case 'SET_ACTIVE_OBJECT': {
      const obj = state.objects.find((o) => o.id === action.id)
      if (!obj) return state
      const inTracking = state.mode === 'tracking' || state.mode === 'select-roi'
      return {
        ...state,
        activeObjectId: obj.id,
        viewObjectId: state.viewObjectId === 'all' ? 'all' : obj.id,
        mode: inTracking ? (obj.roiBox ? 'tracking' : 'select-roi') : state.mode,
      }
    }
    case 'REMOVE_OBJECT': {
      const remaining = state.objects.filter((o) => o.id !== action.id)
      if (remaining.length === state.objects.length) return state
      const lowConfidenceObjectId = state.lowConfidenceObjectId === action.id ? null : state.lowConfidenceObjectId
      if (remaining.length === 0) {
        // senza oggetti non si può tracciare: ne prepara subito uno nuovo da selezionare
        const obj = createObject(state.nextObjectIndex)
        return {
          ...state,
          objects: [obj],
          activeObjectId: obj.id,
          viewObjectId: obj.id,
          nextObjectIndex: state.nextObjectIndex + 1,
          lowConfidenceObjectId,
          mode: 'select-roi',
        }
      }
      const active = state.activeObjectId === action.id ? remaining[remaining.length - 1] : remaining.find((o) => o.id === state.activeObjectId)!
      const viewObjectId = state.viewObjectId === action.id ? active.id : state.viewObjectId
      return {
        ...state,
        objects: remaining,
        activeObjectId: active.id,
        viewObjectId,
        lowConfidenceObjectId,
        mode: state.activeObjectId === action.id ? (active.roiBox ? 'tracking' : 'select-roi') : state.mode,
      }
    }
    case 'SET_HALO_MODE':
      return { ...state, haloMode: action.value }
    case 'SET_SETTINGS':
      return { ...state, ...action.settings }
    case 'RESET_ADVANCED':
      return { ...state, ...pickAdvanced(initialState) }
    case 'SET_VIEW_OBJECT':
      return { ...state, viewObjectId: action.id }
    case 'SET_ROI_BOX':
      return { ...state, objects: state.objects.map((o) => (o.id === action.objectId ? { ...o, roiBox: action.box } : o)) }
    case 'SET_OBJECT_MASS':
      return { ...state, objects: state.objects.map((o) => (o.id === action.objectId ? { ...o, mass: action.mass } : o)) }
    case 'ADD_OR_UPDATE_FRAME': {
      return {
        ...state,
        objects: state.objects.map((o) => {
          if (o.id !== action.objectId) return o
          const idx = o.trajectory.findIndex((f) => f.frame === action.frame.frame)
          const trajectory = [...o.trajectory]
          if (idx >= 0) trajectory[idx] = action.frame
          else trajectory.push(action.frame)
          trajectory.sort((a, b) => a.frame - b.frame)
          return { ...o, trajectory }
        }),
      }
    }
    case 'REMOVE_FRAME':
      return {
        ...state,
        objects: state.objects.map((o) =>
          o.id === action.objectId ? { ...o, trajectory: o.trajectory.filter((f) => f.frame !== action.frame) } : o,
        ),
      }
    case 'RESTART_ACTIVE_OBJECT':
      return {
        ...state,
        objects: state.objects.map((o) => (o.id === state.activeObjectId ? { ...o, roiBox: null, trajectory: [] } : o)),
        mode: 'select-roi',
        autoRunning: false,
        lowConfidenceObjectId: null,
      }
    case 'SET_AUTO_RUNNING':
      return { ...state, autoRunning: action.running }
    case 'SET_LOW_CONFIDENCE':
      return { ...state, lowConfidenceObjectId: action.id }
    case 'SET_CONFIDENCE_THRESHOLD':
      return { ...state, confidenceThreshold: action.value }
    case 'SET_CURRENT_TIME':
      return { ...state, currentTime: action.time }
    case 'SET_STEP_DELAY':
      return { ...state, stepDelayMs: action.ms }
    case 'RESET_FOR_ROTATION':
      return {
        ...state,
        calibration: initialState.calibration,
        axes: initialState.axes,
        placingAxes: false,
        objects: [],
        activeObjectId: null,
        viewObjectId: 'all',
        nextObjectIndex: 0,
        lowConfidenceObjectId: null,
        autoRunning: false,
        mode: state.videoMeta ? 'calibrate' : 'idle',
      }
    case 'RESET_ALL':
      return initialState
    default:
      return state
  }
}

interface ContextValue {
  state: State
  dispatch: Dispatch<Action>
  objectSeries: ObjectSeries[]
  relativeSeries: RelativePair[]
}

const TrackerCtx = createContext<ContextValue | null>(null)

const SETTINGS_KEY = 'trakker-settings'

/** Le impostazioni avanzate restano tra una visita e l'altra (solo in questo browser). */
function loadSavedSettings(base: State): State {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<DisplaySettings> | null
    if (!saved || typeof saved !== 'object') return base
    const merged = { ...base }
    for (const k of ADVANCED_KEYS) {
      // accetta solo valori dello stesso tipo del default, per non caricare dati corrotti
      if (k in saved && typeof saved[k] === typeof base[k]) (merged as Record<string, unknown>)[k] = saved[k]
    }
    return merged
  } catch {
    return base
  }
}

export function TrackerProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState, loadSavedSettings)
  const advanced = pickAdvanced(state)
  const advancedJson = JSON.stringify(advanced)
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, advancedJson)
    } catch {
      // archiviazione non disponibile (navigazione privata): le impostazioni valgono solo per questa sessione
    }
  }, [advancedJson])
  const axes = state.axes.origin && state.axes.angleRef ? { origin: state.axes.origin, angleRef: state.axes.angleRef } : null
  const objectSeries = useMemo<ObjectSeries[]>(() => {
    if (!state.calibration.scale) return []
    return state.objects.map((o) => ({
      id: o.id,
      label: o.label,
      color: o.color,
      mass: o.mass,
      rows: buildDataRows(o.trajectory, state.calibration.scale!, axes, o.mass),
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.objects, state.calibration.scale, state.axes.origin, state.axes.angleRef])
  const relativeSeries = useMemo(() => computeRelativeSeries(objectSeries), [objectSeries])
  const value = useMemo(() => ({ state, dispatch, objectSeries, relativeSeries }), [state, objectSeries, relativeSeries])
  // solo in sviluppo: espone lo stato ai test automatici (misura dell'errore del tracker)
  if (import.meta.env.DEV) (window as unknown as { __trakkerState?: unknown }).__trakkerState = state
  return <TrackerCtx.Provider value={value}>{children}</TrackerCtx.Provider>
}

export function useTracker() {
  const ctx = useContext(TrackerCtx)
  if (!ctx) throw new Error('useTracker deve essere usato dentro TrackerProvider')
  return ctx
}
