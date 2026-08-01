import { createContext, useContext, useMemo, useReducer, type Dispatch, type ReactNode } from 'react'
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

const OBJECT_COLORS = ['#3b82f6', '#22c55e', '#f97316', '#a855f7', '#eab308', '#06b6d4', '#ec4899', '#14b8a6']

function createObject(index: number): TrackedObject {
  return {
    id: crypto.randomUUID(),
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
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'SET_VIDEO':
      return { ...initialState, videoUrl: action.url, videoMeta: action.meta, mode: 'calibrate' }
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
      const obj = createObject(state.objects.length)
      return { ...state, objects: [...state.objects, obj], activeObjectId: obj.id, viewObjectId: obj.id, mode: 'select-roi' }
    }
    case 'SET_ACTIVE_OBJECT':
      return { ...state, activeObjectId: action.id }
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

export function TrackerProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState)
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
  return <TrackerCtx.Provider value={value}>{children}</TrackerCtx.Provider>
}

export function useTracker() {
  const ctx = useContext(TrackerCtx)
  if (!ctx) throw new Error('useTracker deve essere usato dentro TrackerProvider')
  return ctx
}
