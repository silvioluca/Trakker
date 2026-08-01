import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ChangeEvent, type PointerEvent } from 'react'
import { useTracker } from '../state/TrackerContext'
import { loadOpenCv, type CV } from '../lib/opencvLoader'
import { detectFps, frameIndexFromTime, seekAndWait, stepOneFrame } from '../lib/frameStepper'
import { disposeTrackState, initTracking, stepTracking, type TrackState } from '../lib/tracking'
import {
  IconFit,
  IconPath,
  IconPause,
  IconPlay,
  IconRotate,
  IconSkipStart,
  IconStepBack,
  IconStepForward,
  IconZoomIn,
  IconZoomOut,
} from './icons'
import type { Point, Rect, TrackedObject } from '../types'

export interface VideoStageHandle {
  play: () => void
  pause: () => void
  stepForward: () => Promise<void>
  stepBackward: () => Promise<void>
  startAuto: () => void
  stopAuto: () => void
}

interface Props {
  file: File | null
}

type Rotation = 0 | 90 | 180 | 270
interface PointRef {
  objectId: string
  frame: number
}

const MIN_ROI_SIZE = 10
const HIT_RADIUS = 10 // px nativi entro cui un click "afferra" un punto esistente
const DRAG_THRESHOLD = 4 // px nativi di movimento prima che un click su un punto diventi un trascinamento
const TRAIL_LENGTH = 20 // numero di punti precedenti visibili prima di sparire (effetto ghost)
const MIN_ZOOM = 1
const MAX_ZOOM = 4

function getNativePoint(e: { clientX: number; clientY: number }, canvas: HTMLCanvasElement): Point {
  const rect = canvas.getBoundingClientRect()
  const scaleX = canvas.width / rect.width
  const scaleY = canvas.height / rect.height
  return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY }
}

function normalizeRect(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  }
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function applyCanvasSize(canvas: HTMLCanvasElement, video: HTMLVideoElement, rotation: Rotation) {
  const swapped = rotation === 90 || rotation === 270
  canvas.width = swapped ? video.videoHeight : video.videoWidth
  canvas.height = swapped ? video.videoWidth : video.videoHeight
}

function paintFrame(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, canvas: HTMLCanvasElement, rotation: Rotation) {
  ctx.save()
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.translate(canvas.width / 2, canvas.height / 2)
  ctx.rotate((rotation * Math.PI) / 180)
  ctx.drawImage(video, -video.videoWidth / 2, -video.videoHeight / 2, video.videoWidth, video.videoHeight)
  ctx.restore()
}

/** Dimensiona il canvas (in px assoluti) perché stia dentro al contenitore a altezza fissa
 * mantenendo l'aspect ratio ("contain"), poi applica lo zoom sopra a quella misura base. Un
 * contenitore a altezza fissa è necessario perché lo zoom non deve mai far cambiare le
 * dimensioni del pannello: deve solo rendere il contenuto scorrevole al suo interno. */
function updateCanvasDisplaySize(canvas: HTMLCanvasElement, wrap: HTMLElement, zoom: number) {
  if (canvas.width === 0 || canvas.height === 0) return
  const containScale = Math.min(wrap.clientWidth / canvas.width, wrap.clientHeight / canvas.height)
  const scale = containScale * zoom
  canvas.style.width = `${canvas.width * scale}px`
  canvas.style.height = `${canvas.height * scale}px`
}

function fmtTime(t: number): string {
  if (!isFinite(t) || t < 0) t = 0
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  const cs = Math.floor((t % 1) * 100)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

function findNearbyPoint(point: Point, objects: TrackedObject[]): PointRef | null {
  let best: PointRef | null = null
  let bestDist = HIT_RADIUS
  for (const obj of objects) {
    for (const f of obj.trajectory) {
      const d = distance(point, { x: f.xPx, y: f.yPx })
      if (d <= bestDist) {
        bestDist = d
        best = { objectId: obj.id, frame: f.frame }
      }
    }
  }
  return best
}

export const VideoStage = forwardRef<VideoStageHandle, Props>(function VideoStage({ file }, ref) {
  const { state, dispatch } = useTracker()
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const cvRef = useRef<CV | null>(null)
  const trackStatesRef = useRef<Map<string, TrackState>>(new Map())
  const prevGrayRef = useRef<unknown>(null)
  const dragStartRef = useRef<Point | null>(null)
  const draggingCalibRef = useRef<1 | 2 | null>(null)
  const draggingAxesRef = useRef<'origin' | 'angleRef' | null>(null)
  const draggingPointRef = useRef<PointRef | null>(null)
  const pointerDownPosRef = useRef<Point | null>(null)
  const pendingHitRef = useRef<PointRef | null>(null)
  const stopRequestedRef = useRef(false)
  const correctionResolveRef = useRef<(() => void) | null>(null)
  const objectUrlRef = useRef<string | null>(null)
  const redrawRef = useRef<() => void>(() => {})

  const [cvReady, setCvReady] = useState(false)
  const [draftRect, setDraftRect] = useState<Rect | null>(null)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [selectedPoint, setSelectedPoint] = useState<PointRef | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [hoverPoint, setHoverPoint] = useState<Point | null>(null)
  const [rotation, setRotation] = useState<Rotation>(0)
  const [zoom, setZoom] = useState(1)
  const [showPath, setShowPath] = useState(false)

  const stateRef = useRef(state)
  stateRef.current = state

  useEffect(() => {
    loadOpenCv().then((cv) => {
      cvRef.current = cv
      setCvReady(true)
    })
  }, [])

  // Cancella il punto selezionato con Canc/Backspace (se non si sta scrivendo in un campo)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (selectedPoint === null) return
      if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.target instanceof HTMLInputElement) return
      dispatch({ type: 'REMOVE_FRAME', objectId: selectedPoint.objectId, frame: selectedPoint.frame })
      setSelectedPoint(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedPoint, dispatch])

  // Cablaggio permanente degli eventi video: play/pausa reali, redraw continuo durante la
  // riproduzione (il canvas visibile non si aggiorna da solo altrimenti) e sync della barra di
  // avanzamento. Usa redrawRef per non richiudere su una versione stantia di redraw().
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    let rafId: number | null = null

    function loop() {
      redrawRef.current()
      rafId = requestAnimationFrame(loop)
    }
    function onPlay() {
      setIsPlaying(true)
      if (rafId === null) rafId = requestAnimationFrame(loop)
    }
    function onPauseOrEnd() {
      setIsPlaying(false)
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      redrawRef.current()
    }
    function onSeeked() {
      redrawRef.current()
      if (videoRef.current) dispatch({ type: 'SET_CURRENT_TIME', time: videoRef.current.currentTime })
    }
    function onTimeUpdate() {
      if (videoRef.current) dispatch({ type: 'SET_CURRENT_TIME', time: videoRef.current.currentTime })
    }

    video.addEventListener('play', onPlay)
    video.addEventListener('pause', onPauseOrEnd)
    video.addEventListener('ended', onPauseOrEnd)
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('timeupdate', onTimeUpdate)
    return () => {
      video.removeEventListener('play', onPlay)
      video.removeEventListener('pause', onPauseOrEnd)
      video.removeEventListener('ended', onPauseOrEnd)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('timeupdate', onTimeUpdate)
      if (rafId !== null) cancelAnimationFrame(rafId)
    }
  }, [dispatch])

  // Carica il file video selezionato
  useEffect(() => {
    const video = videoRef.current
    if (!file || !video) return

    const url = URL.createObjectURL(file)
    objectUrlRef.current = url
    video.src = url
    setRotation(0)
    setZoom(1)

    const onLoadedMetadata = async () => {
      const canvas = canvasRef.current
      const wrap = wrapRef.current
      if (!canvas || !wrap) return
      applyCanvasSize(canvas, video, 0)
      updateCanvasDisplaySize(canvas, wrap, 1)
      setStatusMsg('Rilevamento fps...')
      const fps = await detectFps(video)
      dispatch({
        type: 'SET_VIDEO',
        url,
        meta: { fps, duration: video.duration, width: video.videoWidth, height: video.videoHeight },
      })
      setStatusMsg(null)
      redraw()
    }

    video.addEventListener('loadedmetadata', onLoadedMetadata)
    return () => {
      video.removeEventListener('loadedmetadata', onLoadedMetadata)
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file])

  // Quando si (ri)parte in select-roi per l'oggetto attivo, scarta il suo stato di tracking precedente
  useEffect(() => {
    const objectId = state.activeObjectId
    if (state.mode !== 'select-roi' || !objectId) return
    const ts = trackStatesRef.current.get(objectId)
    if (ts) {
      disposeTrackState(ts)
      trackStatesRef.current.delete(objectId)
    }
  }, [state.mode, state.activeObjectId])

  // Applica la rotazione al canvas e azzera calibrazione/tracking (le coordinate cambiano sistema)
  useEffect(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    if (!video || !canvas || !wrap || !stateRef.current.videoMeta) return
    applyCanvasSize(canvas, video, rotation)
    updateCanvasDisplaySize(canvas, wrap, zoom)
    redraw()
    trackStatesRef.current.forEach((ts) => disposeTrackState(ts))
    trackStatesRef.current.clear()
    dispatch({ type: 'RESET_FOR_ROTATION' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rotation])

  // Ridimensiona il canvas (contenitore a altezza fissa + zoom) quando cambia zoom, la
  // dimensione del video, o la finestra. Uno zoom non deve mai far cambiare le dimensioni
  // del pannello: solo il contenuto diventa scorrevole al suo interno.
  useEffect(() => {
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    if (!canvas || !wrap) return
    updateCanvasDisplaySize(canvas, wrap, zoom)
    const onResize = () => updateCanvasDisplaySize(canvas, wrap, zoom)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [zoom, state.videoMeta])

  useEffect(() => {
    redraw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    state.objects,
    state.calibration,
    state.axes,
    state.placingAxes,
    state.currentTime,
    draftRect,
    selectedPoint,
    hoverPoint,
    state.lowConfidenceObjectId,
    showPath,
  ])

  function redraw() {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || video.readyState < 2) return
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return

    paintFrame(ctx, video, canvas, rotation)

    const { calibration, axes, objects, activeObjectId, lowConfidenceObjectId, videoMeta, currentTime } = stateRef.current
    const currentFrame = Math.round(currentTime * (videoMeta?.fps ?? 30))

    // linea di calibrazione (i due estremi sono trascinabili, segnati con una croce)
    if (calibration.p1) {
      drawCross(ctx, calibration.p1, '#ffcc00')
      if (calibration.p2) {
        ctx.strokeStyle = '#ffcc00'
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(calibration.p1.x, calibration.p1.y)
        ctx.lineTo(calibration.p2.x, calibration.p2.y)
        ctx.stroke()
        drawCross(ctx, calibration.p2, '#ffcc00')
        if (calibration.realLength) {
          const midX = (calibration.p1.x + calibration.p2.x) / 2
          const midY = (calibration.p1.y + calibration.p2.y) / 2
          ctx.fillStyle = '#ffcc00'
          ctx.font = '16px sans-serif'
          ctx.fillText(`${calibration.realLength} m`, midX + 6, midY - 6)
        }
      } else if (hoverPoint) {
        ctx.save()
        ctx.setLineDash([6, 4])
        ctx.strokeStyle = '#ffcc00'
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(calibration.p1.x, calibration.p1.y)
        ctx.lineTo(hoverPoint.x, hoverPoint.y)
        ctx.stroke()
        ctx.restore()
      }
    }

    // assi cartesiani personalizzati (origine + punto che fissa la direzione dell'asse x)
    if (axes.origin) {
      if (axes.angleRef) {
        drawAxesCross(ctx, canvas, axes.origin, axes.angleRef)
        drawCross(ctx, axes.origin, '#38bdf8')
        drawCross(ctx, axes.angleRef, '#38bdf8')
      } else if (hoverPoint) {
        ctx.save()
        ctx.setLineDash([6, 4])
        ctx.strokeStyle = '#38bdf8'
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(axes.origin.x, axes.origin.y)
        ctx.lineTo(hoverPoint.x, hoverPoint.y)
        ctx.stroke()
        ctx.restore()
        drawCross(ctx, axes.origin, '#38bdf8')
      } else {
        drawCross(ctx, axes.origin, '#38bdf8')
      }
    }

    for (const obj of objects) {
      const isLowConfidence = obj.id === lowConfidenceObjectId
      const box = obj.id === activeObjectId ? (draftRect ?? obj.roiBox) : obj.roiBox
      if (box) {
        ctx.strokeStyle = isLowConfidence ? '#facc15' : obj.color
        ctx.lineWidth = isLowConfidence ? 3 : obj.id === activeObjectId ? 2 : 1.5
        ctx.strokeRect(box.x, box.y, box.width, box.height)
      }

      // solo i punti fino al frame attualmente mostrato (scorrendo indietro/avanti si vede
      // la traiettoria "com'era" a quel passo, non tutta quella già tracciata)
      const visible = obj.trajectory.filter((f) => f.frame <= currentFrame)

      if (showPath && visible.length > 1) {
        ctx.strokeStyle = obj.color
        ctx.lineWidth = 1
        ctx.beginPath()
        visible.forEach((f, i) => (i === 0 ? ctx.moveTo(f.xPx, f.yPx) : ctx.lineTo(f.xPx, f.yPx)))
        ctx.stroke()
      }

      // scia della traiettoria: numerata, con effetto ghost (i punti più vecchi svaniscono)
      const lastIndex = visible.length - 1
      visible.forEach((f, i) => {
        const distFromEnd = lastIndex - i
        if (distFromEnd > TRAIL_LENGTH) return
        const isLast = distFromEnd === 0
        const opacity = isLast ? 1 : Math.max(0.1, 1 - distFromEnd / TRAIL_LENGTH)
        const isSelected = selectedPoint?.objectId === obj.id && selectedPoint.frame === f.frame

        ctx.fillStyle = withAlpha(obj.color, opacity)
        ctx.beginPath()
        ctx.arc(f.xPx, f.yPx, isLast ? 5 : 3, 0, Math.PI * 2)
        ctx.fill()

        ctx.fillStyle = `rgba(20,20,20,${opacity})`
        ctx.font = '10px sans-serif'
        ctx.fillText(String(f.frame), f.xPx + 6, f.yPx - 6)

        if (isSelected) {
          ctx.strokeStyle = '#3366ff'
          ctx.lineWidth = 2
          ctx.beginPath()
          ctx.arc(f.xPx, f.yPx, 8, 0, Math.PI * 2)
          ctx.stroke()
        }
      })
    }
  }
  redrawRef.current = redraw

  function drawCross(ctx: CanvasRenderingContext2D, p: Point, color: string) {
    const s = 7
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(p.x - s, p.y - s)
    ctx.lineTo(p.x + s, p.y + s)
    ctx.moveTo(p.x + s, p.y - s)
    ctx.lineTo(p.x - s, p.y + s)
    ctx.stroke()
  }

  /** Disegna la coppia di assi cartesiani (x e y, perpendicolari) passanti per l'origine,
   * orientati secondo la direzione origine->angleRef scelta dall'utente, estesi per tutto il canvas. */
  function drawAxesCross(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, origin: Point, angleRef: Point) {
    const vx = angleRef.x - origin.x
    const vy = angleRef.y - origin.y
    const len = Math.hypot(vx, vy) || 1
    const ux = vx / len
    const uy = vy / len
    const extend = Math.hypot(canvas.width, canvas.height)

    ctx.save()
    ctx.strokeStyle = '#38bdf8'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(origin.x - ux * extend, origin.y - uy * extend)
    ctx.lineTo(origin.x + ux * extend, origin.y + uy * extend)
    ctx.stroke()

    const px = -uy
    const py = ux
    ctx.beginPath()
    ctx.moveTo(origin.x - px * extend, origin.y - py * extend)
    ctx.lineTo(origin.x + px * extend, origin.y + py * extend)
    ctx.stroke()

    ctx.fillStyle = '#38bdf8'
    ctx.font = 'bold 14px sans-serif'
    ctx.fillText('x', origin.x + ux * 40, origin.y + uy * 40)
    ctx.fillText('y', origin.x + px * 40, origin.y + py * 40)
    ctx.restore()
  }

  function captureGray(cv: CV, video: HTMLVideoElement, canvas: HTMLCanvasElement): unknown {
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    paintFrame(ctx, video, canvas, rotation)
    const src = cv.imread(canvas)
    const gray = new cv.Mat()
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY)
    src.delete()
    return gray
  }

  function handlePointerDown(e: PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current
    if (!canvas) return
    const point = getNativePoint(e, canvas)
    const { calibration, axes, placingAxes, mode, objects } = stateRef.current

    // gli assi personalizzati si possono trascinare in qualunque momento, se già impostati
    if (axes.origin && distance(point, axes.origin) <= HIT_RADIUS) {
      draggingAxesRef.current = 'origin'
      return
    }
    if (axes.angleRef && distance(point, axes.angleRef) <= HIT_RADIUS) {
      draggingAxesRef.current = 'angleRef'
      return
    }

    // i punti di calibrazione si possono trascinare in qualunque modalità
    if (calibration.p1 && distance(point, calibration.p1) <= HIT_RADIUS) {
      draggingCalibRef.current = 1
      return
    }
    if (calibration.p2 && distance(point, calibration.p2) <= HIT_RADIUS) {
      draggingCalibRef.current = 2
      return
    }

    if (placingAxes) {
      if (!axes.origin) dispatch({ type: 'SET_AXES_POINT', which: 'origin', point })
      else dispatch({ type: 'SET_AXES_POINT', which: 'angleRef', point })
      return
    }

    if (mode === 'calibrate') {
      if (!calibration.p1) dispatch({ type: 'SET_CALIBRATION_POINT', which: 1, point })
      else if (!calibration.p2) dispatch({ type: 'SET_CALIBRATION_POINT', which: 2, point })
      return
    }

    if (mode === 'select-roi') {
      dragStartRef.current = point
      setDraftRect({ x: point.x, y: point.y, width: 0, height: 0 })
      return
    }

    if (mode === 'tracking') {
      // La decisione trascina-punto-esistente vs click-per-piazzare si prende in pointerUp/Move,
      // in base a quanto si è mosso il puntatore: un semplice click deve sempre piazzare/avanzare.
      pointerDownPosRef.current = point
      pendingHitRef.current = findNearbyPoint(point, objects)
    }
  }

  function handlePointerMove(e: PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current
    if (!canvas) return
    const point = getNativePoint(e, canvas)
    const { calibration, axes, placingAxes, mode } = stateRef.current

    if (draggingAxesRef.current) {
      dispatch({ type: 'SET_AXES_POINT', which: draggingAxesRef.current, point })
      return
    }
    if (draggingCalibRef.current) {
      dispatch({ type: 'SET_CALIBRATION_POINT', which: draggingCalibRef.current, point })
      return
    }
    if (draggingPointRef.current) {
      const { objectId, frame } = draggingPointRef.current
      const obj = stateRef.current.objects.find((o) => o.id === objectId)
      const existing = obj?.trajectory.find((f) => f.frame === frame)
      if (existing) {
        dispatch({ type: 'ADD_OR_UPDATE_FRAME', objectId, frame: { ...existing, xPx: point.x, yPx: point.y } })
      }
      return
    }
    if (pendingHitRef.current && pointerDownPosRef.current) {
      if (distance(point, pointerDownPosRef.current) > DRAG_THRESHOLD) {
        draggingPointRef.current = pendingHitRef.current
        setSelectedPoint(pendingHitRef.current)
        pendingHitRef.current = null
        pointerDownPosRef.current = null
      }
      return
    }
    if (dragStartRef.current) {
      setDraftRect(normalizeRect(dragStartRef.current, point))
      return
    }
    if (mode === 'calibrate' && calibration.p1 && !calibration.p2) {
      setHoverPoint(point)
    } else if (placingAxes && axes.origin && !axes.angleRef) {
      setHoverPoint(point)
    }
  }

  function handlePointerUp(e: PointerEvent<HTMLCanvasElement>) {
    if (draggingAxesRef.current) {
      draggingAxesRef.current = null
      return
    }
    if (draggingCalibRef.current) {
      draggingCalibRef.current = null
      return
    }
    if (draggingPointRef.current) {
      draggingPointRef.current = null
      return
    }

    const canvas = canvasRef.current
    if (!canvas) return
    const point = getNativePoint(e, canvas)

    // Click (senza trascinamento) in modalità tracking: piazza/corregge sempre il punto corrente,
    // anche se il click è caduto vicino a un punto esistente.
    if (stateRef.current.mode === 'tracking' && pointerDownPosRef.current) {
      pointerDownPosRef.current = null
      pendingHitRef.current = null
      setSelectedPoint(null)
      const { lowConfidenceObjectId, activeObjectId, trackMode, autoRunning } = stateRef.current
      if (lowConfidenceObjectId) {
        placePointAtCurrentFrame(lowConfidenceObjectId, point, false)
        dispatch({ type: 'SET_LOW_CONFIDENCE', id: null })
        correctionResolveRef.current?.()
        correctionResolveRef.current = null
        return
      }
      if (!activeObjectId) return
      if (trackMode === 'manual') {
        placePointAtCurrentFrame(activeObjectId, point, true)
      } else if (!autoRunning) {
        placePointAtCurrentFrame(activeObjectId, point, false)
      }
      return
    }

    if (!dragStartRef.current) return
    const rect = normalizeRect(dragStartRef.current, point)
    dragStartRef.current = null
    setDraftRect(null)

    if (rect.width < MIN_ROI_SIZE || rect.height < MIN_ROI_SIZE) return
    finalizeRoi(rect)
  }

  function finalizeRoi(rect: Rect) {
    const cv = cvRef.current
    const video = videoRef.current
    const canvas = canvasRef.current
    const objectId = stateRef.current.activeObjectId
    if (!cv || !video || !canvas || !objectId) return

    const gray = captureGray(cv, video, canvas)
    const oldTs = trackStatesRef.current.get(objectId)
    if (oldTs) disposeTrackState(oldTs)
    trackStatesRef.current.set(objectId, initTracking(cv, gray, rect))
    if (prevGrayRef.current) (prevGrayRef.current as { delete: () => void }).delete()
    prevGrayRef.current = gray

    const { fps } = stateRef.current.videoMeta!
    dispatch({ type: 'SET_ROI_BOX', objectId, box: rect })
    dispatch({
      type: 'ADD_OR_UPDATE_FRAME',
      objectId,
      frame: {
        frame: frameIndexFromTime(video.currentTime, fps),
        t: video.currentTime,
        xPx: rect.x + rect.width / 2,
        yPx: rect.y + rect.height / 2,
      },
    })
    dispatch({ type: 'SET_MODE', mode: 'tracking' })
  }

  /** Registra il punto cliccato per il frame corrente di un dato oggetto, e ri-inizializza il suo
   * stato di tracking a partire da lì (punti + template ripescati sulla nuova posizione). In
   * modalità manuale avanza da solo al frame successivo; usata anche per correggere il punto in
   * automatico (senza avanzare) e per le correzioni richieste per bassa confidenza. */
  function placePointAtCurrentFrame(objectId: string, point: Point, advance: boolean) {
    const video = videoRef.current
    const cv = cvRef.current
    const canvas = canvasRef.current
    if (!video) return
    const { fps } = stateRef.current.videoMeta!
    dispatch({
      type: 'ADD_OR_UPDATE_FRAME',
      objectId,
      frame: { frame: frameIndexFromTime(video.currentTime, fps), t: video.currentTime, xPx: point.x, yPx: point.y },
    })
    const obj = stateRef.current.objects.find((o) => o.id === objectId)
    const prevBox = obj?.roiBox
    if (prevBox && cv && canvas) {
      const box = { x: point.x - prevBox.width / 2, y: point.y - prevBox.height / 2, width: prevBox.width, height: prevBox.height }
      dispatch({ type: 'SET_ROI_BOX', objectId, box })
      const gray = captureGray(cv, video, canvas)
      const oldTs = trackStatesRef.current.get(objectId)
      if (oldTs) disposeTrackState(oldTs)
      trackStatesRef.current.set(objectId, initTracking(cv, gray, box))
      ;(gray as { delete: () => void }).delete()
    }
    if (advance) void stepForward()
  }

  async function stepForward() {
    const video = videoRef.current
    if (!video || !stateRef.current.videoMeta) return
    await stepOneFrame(video, stateRef.current.videoMeta.fps, 1)
  }

  async function stepBackward() {
    const video = videoRef.current
    if (!video || !stateRef.current.videoMeta) return
    await stepOneFrame(video, stateRef.current.videoMeta.fps, -1)
  }

  function playPause() {
    const video = videoRef.current
    if (!video) return
    if (video.paused) void video.play()
    else video.pause()
  }

  async function skipToStart() {
    const video = videoRef.current
    if (!video) return
    video.pause()
    await seekAndWait(video, 0)
  }

  function onSeekInput(e: ChangeEvent<HTMLInputElement>) {
    const video = videoRef.current
    if (!video) return
    video.currentTime = e.target.valueAsNumber
  }

  function cycleRotation() {
    setRotation((r) => (((r + 90) % 360) as Rotation))
  }

  /** Avanza tutti gli oggetti con uno stato di tracking attivo di un frame. Ritorna null se il
   * video è finito o non c'è nulla da tracciare. */
  async function stepAllObjectsOnce(): Promise<{ objectId: string; confidence: number }[] | null> {
    const cv = cvRef.current
    const video = videoRef.current
    const canvas = canvasRef.current
    const meta = stateRef.current.videoMeta
    if (!cv || !video || !canvas || !meta) return null
    if (trackStatesRef.current.size === 0) return null
    if (video.currentTime >= video.duration - 1 / meta.fps) return null

    await stepOneFrame(video, meta.fps, 1)
    const currGray = captureGray(cv, video, canvas)
    const results: { objectId: string; confidence: number }[] = []

    for (const [objectId, ts] of trackStatesRef.current) {
      const result = stepTracking(cv, prevGrayRef.current, currGray, ts)
      trackStatesRef.current.set(objectId, result.state)
      dispatch({
        type: 'ADD_OR_UPDATE_FRAME',
        objectId,
        frame: { frame: frameIndexFromTime(video.currentTime, meta.fps), t: video.currentTime, xPx: result.center.x, yPx: result.center.y },
      })
      dispatch({ type: 'SET_ROI_BOX', objectId, box: result.box })
      results.push({ objectId, confidence: result.confidence })
    }

    if (prevGrayRef.current) (prevGrayRef.current as { delete: () => void }).delete()
    prevGrayRef.current = currGray
    redraw()
    return results
  }

  function waitForCorrection(): Promise<void> {
    return new Promise((resolve) => {
      correctionResolveRef.current = resolve
    })
  }

  async function startAuto() {
    if (stateRef.current.autoRunning) return
    stopRequestedRef.current = false
    dispatch({ type: 'SET_AUTO_RUNNING', running: true })
    while (!stopRequestedRef.current) {
      const results = await stepAllObjectsOnce()
      if (!results) break
      for (const r of results) {
        if (stopRequestedRef.current) break
        if (!Number.isFinite(r.confidence) || r.confidence < stateRef.current.confidenceThreshold) {
          dispatch({ type: 'SET_LOW_CONFIDENCE', id: r.objectId })
          await waitForCorrection()
        }
      }
      if (stopRequestedRef.current) break
      await new Promise((r) => setTimeout(r, stateRef.current.stepDelayMs))
    }
    dispatch({ type: 'SET_AUTO_RUNNING', running: false })
    dispatch({ type: 'SET_LOW_CONFIDENCE', id: null })
  }

  function stopAuto() {
    stopRequestedRef.current = true
    correctionResolveRef.current?.()
    correctionResolveRef.current = null
  }

  useImperativeHandle(ref, () => ({
    play: () => videoRef.current?.play(),
    pause: () => videoRef.current?.pause(),
    stepForward,
    stepBackward,
    startAuto,
    stopAuto,
  }))

  const hasVideo = state.mode !== 'idle'
  const duration = state.videoMeta?.duration ?? 0
  const fps = state.videoMeta?.fps ?? 0
  const fpsStep = state.videoMeta ? 1 / state.videoMeta.fps : 0.01
  const currentFrameNum = Math.round(state.currentTime * fps)
  const totalFrames = Math.round(duration * fps)
  const activeObject = state.objects.find((o) => o.id === state.activeObjectId)
  const lowConfidenceObject = state.objects.find((o) => o.id === state.lowConfidenceObjectId)

  const helperText = lowConfidenceObject
    ? `Confidenza bassa su "${lowConfidenceObject.label}": clicca sulla posizione corretta per continuare.`
    : state.placingAxes
      ? !state.axes.origin
        ? 'Clicca per posizionare l’origine degli assi.'
        : 'Clicca per impostare la direzione dell’asse x.'
      : state.mode === 'idle'
        ? 'Carica un video per iniziare.'
        : state.mode === 'calibrate'
          ? !state.calibration.p1
            ? 'Clicca il primo estremo dell’asta di misurazione.'
            : !state.calibration.p2
              ? 'Clicca il secondo estremo dell’asta.'
              : 'Trascina i due estremi per correggerli, se serve.'
          : state.mode === 'select-roi'
            ? `Disegna un riquadro attorno a "${activeObject?.label ?? 'oggetto'}" da tracciare.`
            : state.trackMode === 'auto'
              ? `Tracking automatico di "${activeObject?.label ?? ''}": premi Avvia, o clicca per correggere. Trascina o cancella (Canc) un punto esistente.`
              : `Clicca su "${activeObject?.label ?? ''}" per registrare il punto: il video avanza da solo. Trascina o cancella (Canc) un punto esistente.`

  return (
    <div className="video-stage">
      <div className="video-stage__canvas-wrap" ref={wrapRef}>
        <video ref={videoRef} className="video-stage__video" playsInline muted />
        <canvas
          ref={canvasRef}
          className="video-stage__canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
        />
        {(statusMsg || (!cvReady && file)) && (
          <div className="video-stage__overlay-msg">{statusMsg ?? 'Caricamento motore di tracking (OpenCV)...'}</div>
        )}
      </div>

      <div className="player-bar">
        <input
          className="player-bar__seek"
          type="range"
          min={0}
          max={duration}
          step={fpsStep}
          value={state.currentTime}
          onChange={onSeekInput}
          disabled={!hasVideo}
        />
        <div className="player-bar__row">
          <div className="player-bar__group">
            <button className="btn btn--icon" onClick={() => void skipToStart()} disabled={!hasVideo} title="Torna al primo frame">
              <IconSkipStart />
            </button>
            <button className="btn btn--icon" onClick={() => void stepBackward()} disabled={!hasVideo} title="Frame precedente">
              <IconStepBack />
            </button>
            <button className="btn btn--icon btn--primary" onClick={playPause} disabled={!hasVideo} title={isPlaying ? 'Pausa' : 'Play'}>
              {isPlaying ? <IconPause /> : <IconPlay />}
            </button>
            <button className="btn btn--icon" onClick={() => void stepForward()} disabled={!hasVideo} title="Frame successivo">
              <IconStepForward />
            </button>
            <span className="player-bar__time">
              {fmtTime(state.currentTime)} / {fmtTime(duration)}
            </span>
            <span className="player-bar__frame">
              F {currentFrameNum}/{totalFrames}
            </span>
          </div>
          <div className="player-bar__group">
            <button
              className={showPath ? 'btn btn--icon btn--primary' : 'btn btn--icon'}
              onClick={() => setShowPath((v) => !v)}
              disabled={!hasVideo}
              title="Mostra/nascondi la linea che collega i punti tracciati"
            >
              <IconPath />
            </button>
            <button
              className="btn btn--icon"
              onClick={cycleRotation}
              disabled={!hasVideo || state.autoRunning}
              title="Ruota il video di 90°"
            >
              <IconRotate />
            </button>
            <button
              className="btn btn--icon"
              onClick={() => setZoom((z) => clamp(z - 0.25, MIN_ZOOM, MAX_ZOOM))}
              disabled={!hasVideo || zoom <= MIN_ZOOM}
              title="Riduci zoom"
            >
              <IconZoomOut />
            </button>
            <span className="player-bar__zoom">{Math.round(zoom * 100)}%</span>
            <button
              className="btn btn--icon"
              onClick={() => setZoom((z) => clamp(z + 0.25, MIN_ZOOM, MAX_ZOOM))}
              disabled={!hasVideo || zoom >= MAX_ZOOM}
              title="Aumenta zoom"
            >
              <IconZoomIn />
            </button>
            <button className="btn btn--icon" onClick={() => setZoom(1)} disabled={!hasVideo || zoom === 1} title="Adatta alla finestra">
              <IconFit />
            </button>
          </div>
        </div>
      </div>

      <p className={lowConfidenceObject ? 'video-stage__hint video-stage__hint--warning' : 'video-stage__hint'}>{helperText}</p>
    </div>
  )
})

function withAlpha(hexColor: string, alpha: number): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hexColor)
  if (!m) return hexColor
  const r = parseInt(m[1], 16)
  const g = parseInt(m[2], 16)
  const b = parseInt(m[3], 16)
  return `rgba(${r},${g},${b},${alpha})`
}
