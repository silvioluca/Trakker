import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ChangeEvent, type CSSProperties, type PointerEvent } from 'react'
import { useTracker } from '../state/TrackerContext'
import { loadOpenCv, type CV } from '../lib/opencvLoader'
import { detectFps, frameIndexFromTime, frameSeekTime, frameTime, primeFirstFrame, seekAndWait, stepOneFrame } from '../lib/frameStepper'
import { readMp4Fps } from '../lib/videoInfo'
import { disposeTrackState, initTracking, stepTracking, type TrackState } from '../lib/tracking'
import { frameFilter, toTrackingImage } from '../lib/preprocess'
import { BACKGROUND_SAMPLES, foregroundScale, medianBackground, toSmallRgb } from '../lib/background'
import {
  IconFit,
  IconPath,
  IconPause,
  IconPlay,
  IconRotate,
  IconSkipEnd,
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
// Le misure di interazione e dei marker sono in px CSS (cioè come appaiono a schermo), poi
// convertite in px nativi del video: su un telefono un video 1080p è rimpicciolito di 4-5 volte,
// e misure fisse in px nativi diventerebbero minuscole e impossibili da afferrare col dito.
const HIT_RADIUS_CSS = 12 // raggio entro cui un click "afferra" un punto esistente
const HIT_RADIUS_TOUCH_CSS = 24
const DRAG_THRESHOLD_CSS = 4 // movimento prima che un click su un punto diventi un trascinamento
const MIN_ZOOM = 1
const HALO_COLOR = 'rgba(0,0,0,0.85)' // contorno scuro della modalità halo
const HALO_EXTRA = 3 // px CSS di contorno in più attorno a linee e croci

interface DrawCtx {
  ctx: CanvasRenderingContext2D
  k: number // px nativi per px CSS
  halo: boolean
}
const MAX_ZOOM = 4
// Lato massimo dell'immagine di lavoro sui dispositivi touch: un video 4K occupa 33 MB a
// fotogramma e blocca un telefono per secondi. Il Full HD resta alla sua risoluzione.
const MAX_TOUCH_SIDE = 1920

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

function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
}

/** Quanti px nativi del canvas corrispondono a 1 px CSS a schermo (zoom e rimpicciolimento inclusi). */
function nativePerCssPx(canvas: HTMLCanvasElement): number {
  const rect = canvas.getBoundingClientRect()
  return rect.width > 0 && canvas.width > 0 ? canvas.width / rect.width : 1
}

/** Alcuni video registrati da telefono (in particolare webm) non dichiarano la durata nei
 * metadati: duration vale Infinity finché non si chiede un seek oltre la fine. */
async function ensureFiniteDuration(video: HTMLVideoElement): Promise<void> {
  if (Number.isFinite(video.duration) && video.duration > 0) return
  await new Promise<void>((resolve) => {
    const done = () => {
      video.removeEventListener('durationchange', onDurationChange)
      clearTimeout(timer)
      resolve()
    }
    const onDurationChange = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) done()
    }
    const timer = setTimeout(done, 3000)
    video.addEventListener('durationchange', onDurationChange)
    video.currentTime = 1e101
  })
  await seekAndWait(video, 0)
}

/** Dimensioni dell'immagine di lavoro: quelle del video (ruotato), ridotte sui dispositivi touch
 * se il video è più grande del necessario. */
function workingSize(video: HTMLVideoElement, rotation: Rotation): { width: number; height: number } {
  const longest = Math.max(video.videoWidth, video.videoHeight)
  const s = isCoarsePointer() && longest > MAX_TOUCH_SIDE ? MAX_TOUCH_SIDE / longest : 1
  const w = Math.round(video.videoWidth * s)
  const h = Math.round(video.videoHeight * s)
  return rotation === 90 || rotation === 270 ? { width: h, height: w } : { width: w, height: h }
}

function paintFrame(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, rotation: Rotation, filter = 'none') {
  const { width, height } = ctx.canvas
  const swapped = rotation === 90 || rotation === 270
  const w = swapped ? height : width
  const h = swapped ? width : height
  ctx.save()
  ctx.clearRect(0, 0, width, height)
  // luminosità/contrasto/saturazione (ignorato dai browser che non supportano ctx.filter)
  ctx.filter = filter
  ctx.translate(width / 2, height / 2)
  ctx.rotate((rotation * Math.PI) / 180)
  ctx.drawImage(video, -w / 2, -h / 2, w, h)
  ctx.restore()
}

/** Dimensiona i canvas sovrapposti (in px assoluti) perché stiano dentro al contenitore a altezza
 * fissa mantenendo l'aspect ratio ("contain"), poi applica lo zoom sopra a quella misura base. Un
 * contenitore a altezza fissa è necessario perché lo zoom non deve mai far cambiare le
 * dimensioni del pannello: deve solo rendere il contenuto scorrevole al suo interno. */
function updateCanvasDisplaySize(canvas: HTMLCanvasElement, wrap: HTMLElement, zoom: number) {
  const layers = canvas.parentElement
  if (!layers || canvas.width === 0 || canvas.height === 0) return
  const containScale = Math.min(wrap.clientWidth / canvas.width, wrap.clientHeight / canvas.height)
  const scale = containScale * zoom
  layers.style.width = `${canvas.width * scale}px`
  layers.style.height = `${canvas.height * scale}px`
}

function fmtTime(t: number): string {
  if (!isFinite(t) || t < 0) t = 0
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  const cs = Math.floor((t % 1) * 100)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

function findNearbyPoint(point: Point, objects: TrackedObject[], radius: number): PointRef | null {
  let best: PointRef | null = null
  let bestDist = radius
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
  // Tre immagini della stessa dimensione: il fotogramma visibile (ridipinto solo quando cambia),
  // i disegni sopra (asta, riquadri, punti: ridisegnati a ogni tocco) e una copia fuori schermo da
  // cui il tracker legge i pixel. Ridipingere il video a ogni movimento del dito bloccava i telefoni.
  const frameCanvasRef = useRef<HTMLCanvasElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const overlayRafRef = useRef<number | null>(null)
  // riquadri disegnati prima che OpenCV fosse pronto, con l'immagine su cui inizializzare il tracker
  const pendingSeedsRef = useRef<Map<string, { image: ImageData; box: Rect }>>(new Map())
  // posizione a schermo del video all'ultimo tocco (vedi l'effetto che annulla gli spostamenti)
  const touchedTopRef = useRef<number | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const cvRef = useRef<CV | null>(null)
  const trackStatesRef = useRef<Map<string, TrackState>>(new Map())
  const prevGrayRef = useRef<unknown>(null)
  // sfondo stimato (mediana di alcuni fotogrammi) e la chiave delle condizioni con cui è stato calcolato
  const backgroundRef = useRef<{ key: string; mat: CV; scale: number } | null>(null)
  // fotogramma precedente in versione RGB ridotta (per la sottrazione dello sfondo)
  const prevSmallRef = useRef<{ frame: number; mat: CV } | null>(null)
  const dragStartRef = useRef<Point | null>(null)
  const draggingCalibRef = useRef<1 | 2 | null>(null)
  const draggingAxesRef = useRef<'origin' | 'angleRef' | null>(null)
  const draggingPointRef = useRef<PointRef | null>(null)
  const pointerDownPosRef = useRef<Point | null>(null)
  const pendingHitRef = useRef<PointRef | null>(null)
  const stopRequestedRef = useRef(false)
  const correctionResolveRef = useRef<(() => void) | null>(null)
  const objectUrlRef = useRef<string | null>(null)
  const paintVideoRef = useRef<() => void>(() => {})
  const redrawRef = useRef<() => void>(() => {})

  const [cvReady, setCvReady] = useState(false)
  const [cvFailed, setCvFailed] = useState(false)
  const [draftRect, setDraftRect] = useState<Rect | null>(null)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [selectedPoint, setSelectedPoint] = useState<PointRef | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [hoverPoint, setHoverPoint] = useState<Point | null>(null)
  const [rotation, setRotation] = useState<Rotation>(0)
  const [zoom, setZoom] = useState(1)
  const [showPath, setShowPath] = useState(false)
  const [lengthEditor, setLengthEditor] = useState<{ left: number; top: number; value: string } | null>(null)
  const lengthInputRef = useRef<HTMLInputElement>(null)
  const calibLabelRectRef = useRef<Rect | null>(null)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  // Intervallo di lavoro del player [start, end] in secondi (null = tutto il video): play, frame
  // successivo/precedente, salti e tracking automatico restano dentro questi due estremi.
  const [range, setRange] = useState<{ start: number; end: number } | null>(null)
  const rangeRef = useRef(range)
  rangeRef.current = range
  // accesso alle funzioni dell'intervallo dal loop di riproduzione (registrato una sola volta)
  const endFrameRef = useRef<() => number>(() => 0)
  const fpsNowRef = useRef<() => number>(() => 30)

  const stateRef = useRef(state)
  stateRef.current = state

  /** Carica il motore di tracking e inizializza gli oggetti già selezionati nel frattempo. */
  async function ensureCv(): Promise<boolean> {
    if (cvRef.current) return true
    setCvFailed(false)
    try {
      const cv = await loadOpenCv()
      if (!cvRef.current) {
        cvRef.current = cv
        for (const [objectId, seed] of pendingSeedsRef.current) seedTracker(cv, objectId, seed.image, seed.box)
        pendingSeedsRef.current.clear()
        setCvReady(true)
      }
      return true
    } catch (err) {
      console.error('Caricamento di OpenCV fallito', err)
      setCvFailed(true)
      return false
    }
  }

  useEffect(() => {
    void ensureCv()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Fissare l'asta o il riquadro fa comparire comandi sopra il video: senza questa correzione il
  // video si sposta sotto al dito e il gesto successivo cade nel punto sbagliato (o fuori, e il
  // browser lo scambia per uno scroll).
  useLayoutEffect(() => {
    const before = touchedTopRef.current
    const wrap = wrapRef.current
    touchedTopRef.current = null
    if (before === null || !wrap) return
    const shift = wrap.getBoundingClientRect().top - before
    if (Math.abs(shift) >= 1) window.scrollBy({ top: shift, behavior: 'instant' })
  }, [state.mode, state.calibration, state.axes, state.placingAxes])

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
      const v = videoRef.current
      const r = rangeRef.current
      // a video già in pausa (es. si è appena premuto "vai all'inizio") la posizione non va toccata
      if (v && r && !v.paused) {
        const ef = endFrameRef.current()
        if (frameIndexFromTime(v.currentTime, fpsNowRef.current()) > ef) {
          // fine dell'intervallo: ferma e blocca la riproduzione sull'ultimo fotogramma
          v.pause()
          void seekAndWait(v, frameSeekTime(ef, fpsNowRef.current(), v.duration || Infinity))
          return
        }
      }
      paintVideoRef.current()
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
      paintVideoRef.current()
      redrawRef.current()
    }
    function onSeeked() {
      paintVideoRef.current()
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

    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    const url = URL.createObjectURL(file)
    objectUrlRef.current = url
    setRotation(0)
    setRange(null)
    setZoom(1)
    setStatusMsg('Caricamento video...')

    // Sui telefoni (soprattutto con un video appena registrato) loadedmetadata arriva prima che
    // il primo frame sia decodificato, e a volte con videoWidth ancora a 0: senza questo secondo
    // passaggio il canvas resterebbe vuoto/di dimensione zero.
    // Serve solo al primo frame: 'canplay' scatta anche dopo ogni seek, e ridimensionare lì
    // azzerava lo zoom a ogni cambio di fotogramma. Usa comunque lo zoom corrente.
    const syncCanvasToVideo = () => {
      const canvas = canvasRef.current
      const wrap = wrapRef.current
      if (!canvas || !wrap || video.videoWidth === 0) return
      if (canvas.width === 0 || canvas.height === 0) applyCanvasSize(video, 0)
      updateCanvasDisplaySize(canvas, wrap, zoomRef.current)
      paintVideoRef.current()
      redrawRef.current()
      if (video.readyState >= 2) {
        video.removeEventListener('loadeddata', syncCanvasToVideo)
        video.removeEventListener('canplay', syncCanvasToVideo)
      }
    }

    let cancelled = false // è stato scelto un altro video mentre questo si caricava
    const onLoadedMetadata = async () => {
      const canvas = canvasRef.current
      const wrap = wrapRef.current
      if (!canvas || !wrap) return
      await ensureFiniteDuration(video)
      if (cancelled) return
      applyCanvasSize(video, 0)
      updateCanvasDisplaySize(canvas, wrap, 1)
      const fileFps = await readMp4Fps(file)
      if (cancelled) return
      let fps: number
      if (fileFps !== null) {
        await primeFirstFrame(video)
        fps = Math.max(1, Math.round(fileFps))
      } else {
        setStatusMsg('Rilevamento fps...')
        fps = await detectFps(video)
      }
      if (cancelled) return
      applyCanvasSize(video, 0)
      updateCanvasDisplaySize(canvas, wrap, 1)
      dispatch({
        type: 'SET_VIDEO',
        url,
        meta: { fps, duration: video.duration, width: video.videoWidth, height: video.videoHeight },
      })
      setStatusMsg(null)
      paintVideoRef.current()
      redrawRef.current()
    }

    const onError = () => {
      setStatusMsg('Impossibile leggere il video: formato non supportato dal browser (es. HEVC/H.265). Prova a registrare in H.264 / "più compatibile".')
    }

    video.addEventListener('loadedmetadata', onLoadedMetadata)
    video.addEventListener('loadeddata', syncCanvasToVideo)
    video.addEventListener('canplay', syncCanvasToVideo)
    video.addEventListener('error', onError)
    video.preload = 'auto'
    video.src = url
    video.load()
    return () => {
      cancelled = true
      video.removeEventListener('loadedmetadata', onLoadedMetadata)
      video.removeEventListener('loadeddata', syncCanvasToVideo)
      video.removeEventListener('canplay', syncCanvasToVideo)
      video.removeEventListener('error', onError)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file])

  // Quando si (ri)parte in select-roi per l'oggetto attivo, scarta il suo stato di tracking precedente
  useEffect(() => {
    const objectId = state.activeObjectId
    if (state.mode !== 'select-roi' || !objectId) return
    pendingSeedsRef.current.delete(objectId)
    const ts = trackStatesRef.current.get(objectId)
    if (ts) {
      disposeTrackState(ts)
      trackStatesRef.current.delete(objectId)
    }
  }, [state.mode, state.activeObjectId])

  // Campo di modifica della lunghezza dell'asta: lo mette a fuoco dopo che il click che l'ha
  // aperto è terminato (altrimenti il focus tornerebbe subito al canvas, chiudendolo)
  const editorOpen = lengthEditor !== null
  useEffect(() => {
    if (!editorOpen) return
    const id = requestAnimationFrame(() => {
      lengthInputRef.current?.focus()
      lengthInputRef.current?.select()
    })
    return () => cancelAnimationFrame(id)
  }, [editorOpen])

  function commitLengthEditor() {
    if (!lengthEditor) return
    const meters = Number(lengthEditor.value.replace(',', '.'))
    if (Number.isFinite(meters) && meters > 0) dispatch({ type: 'SET_CALIBRATION_LENGTH', meters })
    setLengthEditor(null)
  }

  // Oggetti eliminati: libera il loro stato di tracking, così il tracking automatico non li avanza più
  useEffect(() => {
    const ids = new Set(state.objects.map((o) => o.id))
    for (const [id, ts] of trackStatesRef.current) {
      if (!ids.has(id)) {
        disposeTrackState(ts)
        trackStatesRef.current.delete(id)
      }
    }
    for (const id of pendingSeedsRef.current.keys()) if (!ids.has(id)) pendingSeedsRef.current.delete(id)
    setSelectedPoint((sel) => (sel && !ids.has(sel.objectId) ? null : sel))
  }, [state.objects])

  // Applica la rotazione al canvas e azzera calibrazione/tracking (le coordinate cambiano sistema)
  useEffect(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    if (!video || !canvas || !wrap || !stateRef.current.videoMeta) return
    applyCanvasSize(video, rotation)
    updateCanvasDisplaySize(canvas, wrap, zoom)
    paintVideo()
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

  // Il fotogramma visibile va ridipinto solo se cambia il video (eventi sopra) o la sua elaborazione
  useEffect(() => {
    paintVideo()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    state.brightness,
    state.contrast,
    state.saturation,
    state.trackChannel,
    state.equalize,
    state.denoise,
    state.trackerPreview,
    cvReady,
  ])

  useEffect(() => {
    scheduleRedraw()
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
    state.haloMode,
    state.trailLength,
    state.showFrameNumbers,
    state.markerScale,
    state.dimBackground,
    showPath,
    range,
    zoom,
  ])

  useEffect(
    () => () => {
      if (overlayRafRef.current !== null) cancelAnimationFrame(overlayRafRef.current)
      overlayRafRef.current = null
    },
    [],
  )

  // Se cambia l'elaborazione dell'immagine, i template salvati non sono più confrontabili con i
  // nuovi frame: ri-inizializza il tracking di ogni oggetto dalla sua posizione attuale.
  useEffect(() => {
    const cv = cvRef.current
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!cv || !video || !canvas || trackStatesRef.current.size === 0) return
    const rgba = captureRgba(cv, video)
    const gray = trackingImage(cv, rgba)
    for (const obj of stateRef.current.objects) {
      const old = trackStatesRef.current.get(obj.id)
      if (!old || !obj.roiBox) continue
      disposeTrackState(old)
      trackStatesRef.current.set(obj.id, initTracking(cv, gray, obj.roiBox, rgba))
    }
    rgba.delete()
    if (prevGrayRef.current) (prevGrayRef.current as { delete: () => void }).delete()
    prevGrayRef.current = gray
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.brightness, state.contrast, state.saturation, state.trackChannel, state.equalize, state.denoise])

  function applyCanvasSize(video: HTMLVideoElement, r: Rotation) {
    const size = workingSize(video, r)
    for (const c of [frameCanvasRef.current, canvasRef.current]) {
      if (!c) continue
      c.width = size.width
      c.height = size.height
    }
  }

  function currentFilter(): string {
    const st = stateRef.current
    return frameFilter(st.brightness, st.contrast, st.saturation)
  }

  /** Dipinge il fotogramma corrente del video sul canvas visibile. */
  function paintVideo() {
    const video = videoRef.current
    const canvas = frameCanvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!video || !canvas || !ctx || video.readyState < 2 || canvas.width === 0) return
    // anteprima di ciò che "vede" il tracker (canale scelto, equalizzazione, filtro rumore)
    const cv = cvRef.current
    if (stateRef.current.trackerPreview && cv) {
      const rgba = captureRgba(cv, video)
      const gray = trackingImage(cv, rgba)
      rgba.delete()
      cv.imshow(canvas, gray)
      gray.delete()
      return
    }
    paintFrame(ctx, video, rotation, currentFilter())
  }
  paintVideoRef.current = paintVideo

  /** Ridisegna al prossimo frame dello schermo: più tocchi ravvicinati costano un solo disegno. */
  function scheduleRedraw() {
    if (overlayRafRef.current !== null) return
    overlayRafRef.current = requestAnimationFrame(() => {
      overlayRafRef.current = null
      redrawRef.current()
    })
  }

  /** Disegna asta, assi, riquadri e punti (non il video, vedi paintVideo). */
  function redraw() {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    const st = stateRef.current
    const { calibration, axes, objects, activeObjectId, lowConfidenceObjectId, videoMeta, currentTime, haloMode, trailLength, showFrameNumbers, markerScale } = st
    ctx.clearRect(0, 0, canvas.width, canvas.height)

    // oscura lo sfondo lasciando in luce i riquadri degli oggetti
    const boxes = objects.map((o) => (o.id === activeObjectId ? (draftRect ?? o.roiBox) : o.roiBox)).filter((b): b is Rect => b !== null)
    if (st.dimBackground > 0 && boxes.length > 0) {
      ctx.save()
      ctx.fillStyle = `rgba(0,0,0,${st.dimBackground})`
      ctx.beginPath()
      ctx.rect(0, 0, canvas.width, canvas.height)
      for (const b of boxes) ctx.rect(b.x, b.y, b.width, b.height)
      ctx.fill('evenodd')
      ctx.restore()
    }

    const currentFrame = frameIndexFromTime(currentTime, videoMeta?.fps ?? 30)
    // k: px nativi per px CSS, così marker e testi hanno sempre la stessa dimensione a schermo;
    // sui touch screen sono più grandi per essere visibili anche sotto al dito
    const k = nativePerCssPx(canvas) * (isCoarsePointer() ? 1.4 : 1) * markerScale
    const d: DrawCtx = { ctx, k, halo: haloMode }

    // linea di calibrazione (i due estremi sono trascinabili, segnati con una croce)
    calibLabelRectRef.current = null
    if (calibration.p1) {
      if (calibration.p2) {
        drawLine(d, calibration.p1, calibration.p2, '#ffcc00', 2)
        drawCross(d, calibration.p1, '#ffcc00')
        drawCross(d, calibration.p2, '#ffcc00')
        if (calibration.realLength) {
          const midX = (calibration.p1.x + calibration.p2.x) / 2
          const midY = (calibration.p1.y + calibration.p2.y) / 2
          // etichetta cliccabile: apre un campo per cambiare la lunghezza direttamente qui
          const at = { x: midX + 8 * k, y: midY - 8 * k }
          const textWidth = drawText(d, `${calibration.realLength} m`, at, '#ffcc00', 15, true)
          const pad = 6 * k
          calibLabelRectRef.current = { x: at.x - pad, y: at.y - 15 * k - pad, width: textWidth + pad * 2, height: 15 * k * 1.3 + pad * 2 }
        }
      } else {
        if (hoverPoint) drawLine(d, calibration.p1, hoverPoint, '#ffcc00', 2, true)
        drawCross(d, calibration.p1, '#ffcc00')
      }
    }

    // assi cartesiani personalizzati (origine + punto che fissa la direzione dell'asse x)
    if (axes.origin) {
      if (axes.angleRef) {
        drawAxesCross(d, canvas, axes.origin, axes.angleRef)
        drawCross(d, axes.origin, '#38bdf8')
        drawCross(d, axes.angleRef, '#38bdf8')
      } else {
        if (hoverPoint) drawLine(d, axes.origin, hoverPoint, '#38bdf8', 2, true)
        drawCross(d, axes.origin, '#38bdf8')
      }
    }

    for (const obj of objects) {
      const isLowConfidence = obj.id === lowConfidenceObjectId
      const box = obj.id === activeObjectId ? (draftRect ?? obj.roiBox) : obj.roiBox
      if (box) {
        const width = isLowConfidence ? 3 : obj.id === activeObjectId ? 2 : 1.5
        if (haloMode) {
          ctx.strokeStyle = HALO_COLOR
          ctx.lineWidth = (width + HALO_EXTRA) * k
          ctx.strokeRect(box.x, box.y, box.width, box.height)
        }
        ctx.strokeStyle = isLowConfidence ? '#facc15' : obj.color
        ctx.lineWidth = width * k
        ctx.strokeRect(box.x, box.y, box.width, box.height)
      }

      // solo i punti fino al frame attualmente mostrato (scorrendo indietro/avanti si vede
      // la traiettoria "com'era" a quel passo, non tutta quella già tracciata)
      // ...e solo dentro l'intervallo di lavoro del player
      const visible = obj.trajectory.filter((f) => f.frame <= currentFrame && f.t >= rangeStart() - halfFrame() && f.t <= rangeEnd() + halfFrame())

      if (showPath && visible.length > 1) {
        const path = () => {
          ctx.beginPath()
          visible.forEach((f, i) => (i === 0 ? ctx.moveTo(f.xPx, f.yPx) : ctx.lineTo(f.xPx, f.yPx)))
        }
        if (haloMode) {
          ctx.strokeStyle = HALO_COLOR
          ctx.lineWidth = (1.5 + HALO_EXTRA) * k
          path()
          ctx.stroke()
        }
        ctx.strokeStyle = obj.color
        ctx.lineWidth = 1.5 * k
        path()
        ctx.stroke()
      }

      // scia della traiettoria: numerata, con effetto ghost (i punti più vecchi svaniscono)
      const lastIndex = visible.length - 1
      visible.forEach((f, i) => {
        const distFromEnd = lastIndex - i
        if (distFromEnd > trailLength) return
        const isLast = distFromEnd === 0
        const opacity = isLast ? 1 : Math.max(0.1, 1 - distFromEnd / Math.max(1, trailLength))
        const isSelected = selectedPoint?.objectId === obj.id && selectedPoint.frame === f.frame
        const r = (isLast ? 5 : 3) * k

        ctx.beginPath()
        ctx.arc(f.xPx, f.yPx, r, 0, Math.PI * 2)
        ctx.fillStyle = withAlpha(obj.color, opacity)
        ctx.fill()
        if (haloMode) {
          ctx.strokeStyle = `rgba(255,255,255,${0.9 * opacity})`
          ctx.lineWidth = 1.5 * k
          ctx.stroke()
        }

        const labelColor = haloMode ? `rgba(255,255,255,${opacity})` : `rgba(20,20,20,${opacity})`
        if (showFrameNumbers) drawText(d, String(f.frame), { x: f.xPx + 6 * k, y: f.yPx - 6 * k }, labelColor, 10)

        if (isSelected) {
          ctx.strokeStyle = '#3366ff'
          ctx.lineWidth = 2 * k
          ctx.beginPath()
          ctx.arc(f.xPx, f.yPx, r + 4 * k, 0, Math.PI * 2)
          ctx.stroke()
        }
      })
    }
  }
  redrawRef.current = redraw

  /** Croce di un punto trascinabile (estremi calibrazione, assi): bracci lunghi, un anello e il
   * centro vuoto, così il punto esatto resta visibile anche col dito vicino. */
  function drawCross(d: DrawCtx, p: Point, color: string) {
    const { ctx, k, halo } = d
    const s = 11 * k
    const gap = 3 * k
    const shape = () => {
      ctx.beginPath()
      ctx.moveTo(p.x - s, p.y)
      ctx.lineTo(p.x - gap, p.y)
      ctx.moveTo(p.x + gap, p.y)
      ctx.lineTo(p.x + s, p.y)
      ctx.moveTo(p.x, p.y - s)
      ctx.lineTo(p.x, p.y - gap)
      ctx.moveTo(p.x, p.y + gap)
      ctx.lineTo(p.x, p.y + s)
      ctx.moveTo(p.x + s * 0.7, p.y)
      ctx.arc(p.x, p.y, s * 0.7, 0, Math.PI * 2)
    }
    ctx.save()
    ctx.lineCap = 'round'
    if (halo) {
      ctx.strokeStyle = HALO_COLOR
      ctx.lineWidth = (2 + HALO_EXTRA) * k
      shape()
      ctx.stroke()
    }
    ctx.strokeStyle = color
    ctx.lineWidth = 2 * k
    shape()
    ctx.stroke()
    ctx.restore()
  }

  function drawLine(d: DrawCtx, a: Point, b: Point, color: string, width: number, dashed = false) {
    const { ctx, k, halo } = d
    ctx.save()
    if (dashed) ctx.setLineDash([6 * k, 4 * k])
    const shape = () => {
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
    }
    if (halo) {
      ctx.strokeStyle = HALO_COLOR
      ctx.lineWidth = (width + HALO_EXTRA) * k
      shape()
      ctx.stroke()
    }
    ctx.strokeStyle = color
    ctx.lineWidth = width * k
    shape()
    ctx.stroke()
    ctx.restore()
  }

  /** Ritorna la larghezza del testo in px nativi. */
  function drawText(d: DrawCtx, text: string, at: Point, color: string, sizeCss: number, bold = false): number {
    const { ctx, k, halo } = d
    ctx.save()
    ctx.font = `${bold ? 'bold ' : ''}${sizeCss * k}px sans-serif`
    if (halo) {
      ctx.strokeStyle = HALO_COLOR
      ctx.lineWidth = 3 * k
      ctx.lineJoin = 'round'
      ctx.strokeText(text, at.x, at.y)
    }
    ctx.fillStyle = color
    ctx.fillText(text, at.x, at.y)
    const width = ctx.measureText(text).width
    ctx.restore()
    return width
  }

  /** Disegna la coppia di assi cartesiani (x e y, perpendicolari) passanti per l'origine,
   * orientati secondo la direzione origine->angleRef scelta dall'utente, estesi per tutto il canvas. */
  function drawAxesCross(d: DrawCtx, canvas: HTMLCanvasElement, origin: Point, angleRef: Point) {
    const { k } = d
    const vx = angleRef.x - origin.x
    const vy = angleRef.y - origin.y
    const len = Math.hypot(vx, vy) || 1
    const ux = vx / len
    const uy = vy / len
    const px = -uy
    const py = ux
    const ext = Math.hypot(canvas.width, canvas.height)

    drawLine(d, { x: origin.x - ux * ext, y: origin.y - uy * ext }, { x: origin.x + ux * ext, y: origin.y + uy * ext }, '#38bdf8', 1.5)
    drawLine(d, { x: origin.x - px * ext, y: origin.y - py * ext }, { x: origin.x + px * ext, y: origin.y + py * ext }, '#38bdf8', 1.5)
    drawText(d, 'x', { x: origin.x + ux * 40 * k, y: origin.y + uy * 40 * k }, '#38bdf8', 14, true)
    drawText(d, 'y', { x: origin.x + px * 40 * k, y: origin.y + py * 40 * k }, '#38bdf8', 14, true)
  }

  /** Legge i pixel del fotogramma corrente (con le regolazioni d'immagine applicate). */
  function captureImage(video: HTMLVideoElement): ImageData {
    const work = (workCanvasRef.current ??= document.createElement('canvas'))
    const { width, height } = workingSize(video, rotation)
    if (work.width !== width || work.height !== height) {
      work.width = width
      work.height = height
    }
    const ctx = work.getContext('2d', { willReadFrequently: true })!
    paintFrame(ctx, video, rotation, currentFilter())
    return ctx.getImageData(0, 0, width, height)
  }

  /** Immagine a un canale su cui lavora il tracker, dal fotogramma a colori. */
  function trackingImage(cv: CV, rgba: CV): CV {
    const st = stateRef.current
    return toTrackingImage(cv, rgba, { channel: st.trackChannel, equalize: st.equalize, denoise: st.denoise })
  }

  function captureRgba(cv: CV, video: HTMLVideoElement): CV {
    return cv.matFromImageData(captureImage(video))
  }

  /** Copia RGB ridotta del fotogramma corrente, per la sottrazione dello sfondo. */
  function captureSmallRgb(cv: CV, video: HTMLVideoElement, scale: number): CV {
    const rgba = captureRgba(cv, video)
    const small = toSmallRgb(cv, rgba, scale)
    rgba.delete()
    return small
  }

  /** (Ri)inizializza il tracker di un oggetto dal riquadro disegnato su un dato fotogramma. */
  function seedTracker(cv: CV, objectId: string, image: ImageData, box: Rect) {
    const rgba = cv.matFromImageData(image)
    const gray = trackingImage(cv, rgba)
    try {
      const next = initTracking(cv, gray, box, rgba)
      const old = trackStatesRef.current.get(objectId)
      if (old) disposeTrackState(old)
      trackStatesRef.current.set(objectId, next)
    } catch (err) {
      gray.delete()
      throw err
    } finally {
      rgba.delete()
    }
    if (prevGrayRef.current) (prevGrayRef.current as { delete: () => void }).delete()
    prevGrayRef.current = gray
  }

  /** Come seedTracker, ma se OpenCV si sta ancora caricando rimanda a quando sarà pronto. */
  function seedOrQueue(objectId: string, video: HTMLVideoElement, box: Rect) {
    const image = captureImage(video)
    const cv = cvRef.current
    if (cv) seedTracker(cv, objectId, image, box)
    else pendingSeedsRef.current.set(objectId, { image, box })
  }

  /** Ricorda dov'è il video a schermo prima che un tocco cambi i comandi attorno. */
  function rememberPosition() {
    touchedTopRef.current = wrapRef.current?.getBoundingClientRect().top ?? null
    // vale solo per l'aggiornamento causato da questo tocco, non per uno scroll fatto dopo
    setTimeout(() => (touchedTopRef.current = null), 0)
  }

  /** Gesto interrotto dal sistema (es. notifica, secondo dito): si abbandona senza registrare nulla. */
  function handlePointerCancel() {
    draggingAxesRef.current = null
    draggingCalibRef.current = null
    draggingPointRef.current = null
    pointerDownPosRef.current = null
    pendingHitRef.current = null
    dragStartRef.current = null
    setDraftRect(null)
  }

  function handlePointerDown(e: PointerEvent<HTMLCanvasElement>) {
    if (!e.isPrimary) return
    rememberPosition()
    setErrorMsg(null)
    const canvas = canvasRef.current
    if (!canvas || !stateRef.current.videoMeta) return
    const point = getNativePoint(e, canvas)
    const { calibration, axes, placingAxes, mode, objects } = stateRef.current
    const touchLike = e.pointerType === 'touch' || e.pointerType === 'pen'
    const hitRadius = (touchLike ? HIT_RADIUS_TOUCH_CSS : HIT_RADIUS_CSS) * nativePerCssPx(canvas)
    // il trascinamento continua anche se il dito esce per un attimo dal canvas
    canvas.setPointerCapture?.(e.pointerId)

    // gli assi personalizzati si possono trascinare in qualunque momento, se già impostati
    if (axes.origin && distance(point, axes.origin) <= hitRadius) {
      draggingAxesRef.current = 'origin'
      return
    }
    if (axes.angleRef && distance(point, axes.angleRef) <= hitRadius) {
      draggingAxesRef.current = 'angleRef'
      return
    }

    // i punti di calibrazione si possono trascinare in qualunque modalità
    if (calibration.p1 && distance(point, calibration.p1) <= hitRadius) {
      draggingCalibRef.current = 1
      return
    }
    if (calibration.p2 && distance(point, calibration.p2) <= hitRadius) {
      draggingCalibRef.current = 2
      return
    }

    const label = calibLabelRectRef.current
    const wrap = wrapRef.current
    if (label && wrap && point.x >= label.x && point.x <= label.x + label.width && point.y >= label.y && point.y <= label.y + label.height) {
      // niente eventi mouse di compatibilità: il mousedown sposterebbe il focus fuori dal campo
      e.preventDefault()
      const cssPerNative = 1 / nativePerCssPx(canvas)
      const canvasRect = canvas.getBoundingClientRect()
      const wrapRect = wrap.getBoundingClientRect()
      setLengthEditor({
        left: canvasRect.left - wrapRect.left + wrap.scrollLeft + label.x * cssPerNative,
        top: canvasRect.top - wrapRect.top + wrap.scrollTop + label.y * cssPerNative,
        value: String(calibration.realLength ?? 1),
      })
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
      pendingHitRef.current = findNearbyPoint(point, objects, hitRadius)
    }
  }

  function handlePointerMove(e: PointerEvent<HTMLCanvasElement>) {
    if (!e.isPrimary) return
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
      if (distance(point, pointerDownPosRef.current) > DRAG_THRESHOLD_CSS * nativePerCssPx(canvas)) {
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
    if (!e.isPrimary) return
    rememberPosition()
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

    if (rect.width < MIN_ROI_SIZE || rect.height < MIN_ROI_SIZE) {
      setErrorMsg('Riquadro troppo piccolo: tieni premuto e trascina in diagonale attorno all’oggetto.')
      return
    }
    try {
      finalizeRoi(rect)
    } catch (err) {
      console.error('Inizializzazione del tracking fallita', err)
      setErrorMsg('Non sono riuscito ad agganciare l’oggetto. Prova a ridisegnare il riquadro o a cambiare il canale nelle impostazioni avanzate.')
    }
  }

  function finalizeRoi(rect: Rect) {
    const video = videoRef.current
    const objectId = stateRef.current.activeObjectId
    if (!video || !objectId) return

    seedOrQueue(objectId, video, rect)

    const { fps } = stateRef.current.videoMeta!
    dispatch({ type: 'SET_ROI_BOX', objectId, box: rect })
    dispatch({
      type: 'ADD_OR_UPDATE_FRAME',
      objectId,
      frame: {
        frame: frameIndexFromTime(video.currentTime, fps),
        t: frameTime(frameIndexFromTime(video.currentTime, fps), fps),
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
    if (!video) return
    const { fps } = stateRef.current.videoMeta!
    dispatch({
      type: 'ADD_OR_UPDATE_FRAME',
      objectId,
      frame: { frame: frameIndexFromTime(video.currentTime, fps), t: frameTime(frameIndexFromTime(video.currentTime, fps), fps), xPx: point.x, yPx: point.y },
    })
    const obj = stateRef.current.objects.find((o) => o.id === objectId)
    const prevBox = obj?.roiBox
    if (prevBox) {
      const box = { x: point.x - prevBox.width / 2, y: point.y - prevBox.height / 2, width: prevBox.width, height: prevBox.height }
      dispatch({ type: 'SET_ROI_BOX', objectId, box })
      seedOrQueue(objectId, video, box)
    }
    if (advance) void stepForward()
  }

  function rangeStart(): number {
    return rangeRef.current?.start ?? 0
  }

  function rangeEnd(): number {
    return rangeRef.current?.end ?? stateRef.current.videoMeta?.duration ?? videoRef.current?.duration ?? 0
  }

  /** Mezzo frame di tolleranza nei confronti con gli estremi (i tempi del video non sono esatti). */
  function halfFrame(): number {
    return 0.5 / (stateRef.current.videoMeta?.fps ?? 30)
  }

  function fpsNow(): number {
    return stateRef.current.videoMeta?.fps ?? 30
  }

  function durationNow(): number {
    return stateRef.current.videoMeta?.duration ?? videoRef.current?.duration ?? 0
  }

  /** Ultimo fotogramma esistente nel video. */
  function lastFrame(): number {
    return Math.max(0, Math.floor(durationNow() * fpsNow() - 1e-6))
  }

  /** Primo e ultimo fotogramma dell'intervallo di lavoro. */
  function startFrame(): number {
    return Math.min(lastFrame(), frameIndexFromTime(rangeStart() + 1e-6, fpsNow()))
  }

  function endFrame(): number {
    return Math.max(startFrame(), Math.min(lastFrame(), Math.round(rangeEnd() * fpsNow())))
  }

  function currentFrameIndex(): number {
    return frameIndexFromTime(videoRef.current?.currentTime ?? 0, fpsNow())
  }

  function seekFrame(video: HTMLVideoElement, frame: number): Promise<void> {
    return seekAndWait(video, frameSeekTime(frame, fpsNow(), durationNow()))
  }

  async function stepForward() {
    const video = videoRef.current
    const meta = stateRef.current.videoMeta
    if (!video || !meta) return
    if (currentFrameIndex() + 1 > endFrame()) return
    await stepOneFrame(video, meta.fps, 1)
  }

  async function stepBackward() {
    const video = videoRef.current
    const meta = stateRef.current.videoMeta
    if (!video || !meta) return
    if (currentFrameIndex() - 1 < startFrame()) return
    await stepOneFrame(video, meta.fps, -1)
  }

  function playPause() {
    const video = videoRef.current
    if (!video) return
    if (!video.paused) {
      video.pause()
      return
    }
    // se si è all'estremo finale (o fuori dall'intervallo), riparte dall'inizio dell'intervallo
    const f = currentFrameIndex()
    if (f >= endFrame() || f < startFrame()) {
      void seekFrame(video, startFrame()).then(() => video.play())
    } else {
      void video.play()
    }
  }

  async function skipToStart() {
    const video = videoRef.current
    if (!video) return
    video.pause()
    await seekFrame(video, startFrame())
  }

  async function skipToEnd() {
    const video = videoRef.current
    if (!video) return
    video.pause()
    await seekFrame(video, endFrame())
  }

  function onSeekInput(e: ChangeEvent<HTMLInputElement>) {
    const video = videoRef.current
    if (!video) return
    video.currentTime = clamp(e.target.valueAsNumber, rangeStart(), rangeEnd())
  }

  /** Sposta un estremo dell'intervallo, tenendo almeno un frame tra i due; il fotogramma corrente
   * viene riportato dentro l'intervallo se ne è rimasto fuori. */
  function setRangeEdge(which: 'start' | 'end', time: number) {
    const video = videoRef.current
    const meta = stateRef.current.videoMeta
    if (!video || !meta) return
    const dt = 1 / meta.fps
    const cur = rangeRef.current ?? { start: 0, end: meta.duration }
    const next =
      which === 'start'
        ? { start: clamp(time, 0, cur.end - dt), end: cur.end }
        : { start: cur.start, end: clamp(time, cur.start + dt, meta.duration) }
    const isFull = next.start <= halfFrame() && next.end >= meta.duration - halfFrame()
    setRange(isFull ? null : next)
    rangeRef.current = isFull ? null : next
    if (video.currentTime < next.start || video.currentTime > next.end) {
      video.pause()
      // al centro del fotogramma estremo (vedi frameStepper: al bordo si vedrebbe il precedente)
      const edge = which === 'start' ? frameIndexFromTime(next.start + 1e-6, meta.fps) : Math.round(next.end * meta.fps)
      video.currentTime = frameSeekTime(edge, meta.fps, meta.duration)
    }
  }

  endFrameRef.current = endFrame
  fpsNowRef.current = fpsNow

  // Scorciatoie da tastiera: spazio play/pausa, frecce frame per frame, Home/Fine agli estremi
  const shortcutsRef = useRef({ playPause, stepForward, stepBackward, skipToStart, skipToEnd })
  shortcutsRef.current = { playPause, stepForward, stepBackward, skipToStart, skipToEnd }
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.tagName === 'BUTTON' || t.isContentEditable)) return
      if (e.ctrlKey || e.metaKey || e.altKey || !stateRef.current.videoMeta || stateRef.current.autoRunning) return
      const h = shortcutsRef.current
      const actions: Record<string, () => unknown> = {
        ' ': h.playPause,
        ArrowRight: h.stepForward,
        ArrowLeft: h.stepBackward,
        Home: h.skipToStart,
        End: h.skipToEnd,
      }
      const action = actions[e.key]
      if (!action) return
      e.preventDefault()
      void action()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // velocità di riproduzione (rallentatore)
  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = state.playbackRate
  }, [state.playbackRate, state.videoMeta])

  function cycleRotation() {
    setRotation((r) => (((r + 90) % 360) as Rotation))
  }

  /** Ultimi (max 3) centri dell'oggetto in frame consecutivi che terminano in `lastFrame`, dal più
   * vecchio: il tracker li usa per prevedere velocità e accelerazione. Le correzioni manuali
   * fanno parte della traiettoria, quindi migliorano subito anche la predizione. */
  function recentCenters(objectId: string, lastFrame: number): Point[] {
    const obj = stateRef.current.objects.find((o) => o.id === objectId)
    if (!obj) return []
    const byFrame = new Map(obj.trajectory.map((f) => [f.frame, f]))
    const out: Point[] = []
    for (let f = lastFrame; f > lastFrame - 3; f--) {
      const p = byFrame.get(f)
      if (!p) break
      out.unshift({ x: p.xPx, y: p.yPx })
    }
    return out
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
    if (currentFrameIndex() + 1 > endFrame()) return null

    const prevFrame = frameIndexFromTime(video.currentTime, meta.fps)
    const bg = backgroundRef.current
    if (bg && prevSmallRef.current?.frame !== prevFrame) {
      prevSmallRef.current?.mat.delete()
      prevSmallRef.current = { frame: prevFrame, mat: captureSmallRgb(cv, video, bg.scale) }
    }
    await stepOneFrame(video, meta.fps, 1)
    const currRgba = captureRgba(cv, video)
    const currGray = trackingImage(cv, currRgba)
    const currSmall = bg ? toSmallRgb(cv, currRgba, bg.scale) : null
    const fgIn = bg && currSmall && prevSmallRef.current ? { background: bg.mat, prev: prevSmallRef.current.mat, curr: currSmall, scale: bg.scale } : null
    const results: { objectId: string; confidence: number }[] = []

    for (const [objectId, ts] of trackStatesRef.current) {
      const history = recentCenters(objectId, prevFrame)
      const result = stepTracking(cv, prevGrayRef.current, currGray, ts, stateRef.current.searchMargin, history, fgIn, currRgba)
      results.push({ objectId, confidence: result.confidence })
      if (isLost(result.confidence)) {
        // posizione non attendibile: non finisce nei dati, la indicherà l'utente
        trackStatesRef.current.set(objectId, { ...result.state, box: ts.box, points: ts.points, avgScore: ts.avgScore })
        continue
      }
      trackStatesRef.current.set(objectId, result.state)
      dispatch({
        type: 'ADD_OR_UPDATE_FRAME',
        objectId,
        frame: {
          frame: frameIndexFromTime(video.currentTime, meta.fps),
          t: frameTime(frameIndexFromTime(video.currentTime, meta.fps), meta.fps),
          xPx: result.center.x,
          yPx: result.center.y,
        },
      })
      dispatch({ type: 'SET_ROI_BOX', objectId, box: result.box })
    }

    currRgba.delete()
    if (prevGrayRef.current) (prevGrayRef.current as { delete: () => void }).delete()
    prevGrayRef.current = currGray
    if (currSmall) {
      prevSmallRef.current?.mat.delete()
      prevSmallRef.current = { frame: frameIndexFromTime(video.currentTime, meta.fps), mat: currSmall }
    }
    return results
  }

  function isLost(confidence: number): boolean {
    return !Number.isFinite(confidence) || confidence < stateRef.current.confidenceThreshold
  }

  /** L'oggetto non si vede in questo fotogramma: lo si lascia senza punto e si prova col successivo. */
  function skipLostFrame() {
    dispatch({ type: 'SET_LOW_CONFIDENCE', id: null })
    correctionResolveRef.current?.()
    correctionResolveRef.current = null
  }

  /** Richiama l'attenzione quando serve l'utente: vibrazione e video riportato sullo schermo. */
  function alertLost() {
    navigator.vibrate?.(200)
    const wrap = wrapRef.current
    if (!wrap) return
    const r = wrap.getBoundingClientRect()
    if (r.top < 0 || r.bottom > window.innerHeight) wrap.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  function waitForCorrection(): Promise<void> {
    return new Promise((resolve) => {
      correctionResolveRef.current = resolve
    })
  }

  /** Stima lo sfondo (mediana di fotogrammi presi lungo l'intervallo di lavoro) se non c'è già
   * per le condizioni attuali. Serve al tracker per staccare l'oggetto in movimento dallo sfondo. */
  async function ensureBackground() {
    const cv = cvRef.current
    const video = videoRef.current
    const canvas = canvasRef.current
    const st = stateRef.current
    if (!cv || !video || !canvas || !st.videoMeta) return
    if (!st.useBackground) {
      backgroundRef.current?.mat.delete()
      backgroundRef.current = null
      return
    }
    const start = rangeStart()
    const end = rangeEnd()
    const key = JSON.stringify([
      file?.name, file?.size, rotation, start, end, st.videoMeta.fps,
      st.trackChannel, st.equalize, st.denoise, st.brightness, st.contrast, st.saturation,
    ])
    if (backgroundRef.current?.key === key) return

    setStatusMsg('Analisi dello sfondo…')
    const back = video.currentTime
    const dt = 1 / st.videoMeta.fps
    const scale = foregroundScale(canvas.width)
    const count = Math.max(3, Math.min(BACKGROUND_SAMPLES, Math.floor((end - start) / dt) + 1))
    const frames: CV[] = []
    try {
      for (let i = 0; i < count; i++) {
        await seekAndWait(video, start + ((end - start) * i) / (count - 1))
        frames.push(captureSmallRgb(cv, video, scale))
      }
      const mat = medianBackground(cv, frames)
      backgroundRef.current?.mat.delete()
      backgroundRef.current = mat ? { key, mat, scale } : null
    } finally {
      frames.forEach((f) => f.delete())
      await seekAndWait(video, back)
      setStatusMsg(null)
    }
  }

  async function startAuto() {
    if (stateRef.current.autoRunning) return
    videoRef.current?.pause()
    setErrorMsg(null)
    if (currentFrameIndex() >= endFrame()) {
      setErrorMsg(`Sei già alla fine ${rangeRef.current ? 'della sezione' : 'del video'}: torna a un fotogramma precedente e premi Avvia.`)
      return
    }
    stopRequestedRef.current = false
    dispatch({ type: 'SET_AUTO_RUNNING', running: true })
    if (!(await ensureCv())) {
      dispatch({ type: 'SET_AUTO_RUNNING', running: false })
      return
    }
    try {
      await ensureBackground()
    } catch (err) {
      // senza sfondo il tracker funziona comunque (solo template)
      console.warn('Stima dello sfondo non riuscita', err)
      backgroundRef.current = null
    }
    while (!stopRequestedRef.current) {
      const results = await stepAllObjectsOnce()
      if (!results) break
      for (const r of results) {
        if (stopRequestedRef.current) break
        if (isLost(r.confidence)) {
          dispatch({ type: 'SET_LOW_CONFIDENCE', id: r.objectId })
          alertLost()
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
  // durante il tracking automatico è lui a muovere il video
  const canNavigate = hasVideo && !state.autoRunning
  const duration = state.videoMeta?.duration ?? 0
  const fps = state.videoMeta?.fps ?? 0
  const fpsStep = state.videoMeta ? 1 / state.videoMeta.fps : 0.01
  const currentFrameNum = fps > 0 ? frameIndexFromTime(state.currentTime, fps) : 0
  const totalFrames = Math.round(duration * fps)
  const rangeStartVal = range?.start ?? 0
  const rangeEndVal = range?.end ?? duration
  // con una sezione impostata tempo e fotogrammi si riferiscono alla sua fine, non a tutto il video
  const shownEndTime = range ? range.end : duration
  const shownEndFrame = range ? Math.round(range.end * fps) : totalFrames
  const sectionName = range ? 'della sezione' : 'del video'
  const pct = (t: number) => (duration > 0 ? (t / duration) * 100 : 0)
  const activeObject = state.objects.find((o) => o.id === state.activeObjectId)
  // Avvia/Ferma sul video: in automatico, appena c'è un riquadro da seguire
  const showAutoButton = state.trackMode === 'auto' && state.mode === 'tracking' && !statusMsg
  const lowConfidenceObject = state.objects.find((o) => o.id === state.lowConfidenceObjectId)

  const helperText = errorMsg
    ? errorMsg
    : lowConfidenceObject
    ? `Ho perso "${lowConfidenceObject.label}": tocca il suo centro sul video e il tracking riprende da lì.`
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
      <p className={lowConfidenceObject || errorMsg ? 'video-stage__hint video-stage__hint--warning' : 'video-stage__hint'}>{helperText}</p>

      {/* contenitore non scorrevole: i controlli sovrapposti restano fermi nell'angolo anche
          quando il video è ingrandito e si scorre al suo interno */}
      <div className="video-stage__viewport">
      <div className="video-stage__canvas-wrap" ref={wrapRef}>
        <video ref={videoRef} className="video-stage__video" playsInline muted preload="auto" />
        <div className="video-stage__layers">
          <canvas ref={frameCanvasRef} />
          <canvas
            ref={canvasRef}
            className="video-stage__canvas"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
          />
        </div>
        {lengthEditor && (
          <form
            className="calib-editor"
            style={{ left: lengthEditor.left, top: lengthEditor.top }}
            onSubmit={(e) => {
              e.preventDefault()
              commitLengthEditor()
            }}
          >
            <input
              ref={lengthInputRef}
              type="text"
              inputMode="decimal"
              aria-label="Lunghezza dell'asta in metri"
              value={lengthEditor.value}
              onChange={(e) => setLengthEditor({ ...lengthEditor, value: e.target.value })}
              onBlur={commitLengthEditor}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setLengthEditor(null)
              }}
            />
            <span>m</span>
          </form>
        )}
        {statusMsg && <div className="video-stage__overlay-msg">{statusMsg}</div>}
      </div>
      {file && !statusMsg && !cvReady && (
        <div className="video-stage__badge">
          {cvFailed ? 'Tracking automatico non caricato: controlla la connessione e premi Avvia per riprovare' : 'Preparo il tracking automatico…'}
        </div>
      )}
      {lowConfidenceObject && (
        <div className="video-stage__lost" role="alert">
          <span>
            <strong>Ho perso “{lowConfidenceObject.label}”</strong> al fotogramma {currentFrameNum}. Tocca il suo centro.
          </span>
          <button className="btn" onClick={skipLostFrame} title="Lascia questo fotogramma senza punto e prova col successivo">
            Non si vede, salta
          </button>
        </div>
      )}
      {showAutoButton && (
        <button
          className={state.autoRunning ? 'btn video-stage__auto-btn video-stage__auto-btn--running' : 'btn btn--primary video-stage__auto-btn'}
          onClick={() => (state.autoRunning ? stopAuto() : void startAuto())}
          title={state.autoRunning ? 'Ferma il tracking automatico' : 'Avvia il tracking automatico'}
        >
          {state.autoRunning ? <IconPause /> : <IconPlay />}
          {state.autoRunning ? 'Ferma' : 'Avvia'}
        </button>
      )}
      </div>

      <div className="player-bar">
        {/* intervallo di lavoro: due maniglie su tutta la durata del video */}
        {/* intervallo di lavoro: due maniglie a triangolo su tutta la durata del video. Gli input
            range restano (invisibili) per trascinamento, tastiera e accessibilità; i triangoli sono
            solo il loro disegno, allineato al centro della maniglia nativa. */}
        <div
          className={hasVideo && !state.autoRunning ? 'trim' : 'trim trim--disabled'}
          style={{ '--ps': pct(rangeStartVal) / 100, '--pe': pct(rangeEndVal) / 100 } as CSSProperties}
        >
          <div className="trim__track" />
          <div className="trim__selected" />
          <div className="trim__marker trim__marker--start" />
          <div className="trim__marker trim__marker--end" />
          <input
            type="range"
            aria-label="Inizio dell'intervallo"
            title="Inizio dell'intervallo"
            min={0}
            max={duration}
            step={fpsStep}
            value={rangeStartVal}
            onChange={(e) => setRangeEdge('start', e.target.valueAsNumber)}
            disabled={!hasVideo || state.autoRunning}
          />
          <input
            type="range"
            aria-label="Fine dell'intervallo"
            title="Fine dell'intervallo"
            min={0}
            max={duration}
            step={fpsStep}
            value={rangeEndVal}
            onChange={(e) => setRangeEdge('end', e.target.valueAsNumber)}
            disabled={!hasVideo || state.autoRunning}
          />
        </div>
        <input
          className="player-bar__seek"
          type="range"
          min={rangeStartVal}
          max={rangeEndVal}
          step={fpsStep}
          value={clamp(state.currentTime, rangeStartVal, rangeEndVal)}
          onChange={onSeekInput}
          disabled={!canNavigate}
          aria-label="Posizione nel video"
        />
        <div className="player-bar__info">
          <span className="player-bar__time">
            {fmtTime(fps > 0 ? frameTime(currentFrameNum, fps) : state.currentTime)} / {fmtTime(shownEndTime)}
          </span>
          {range && (
            <button className="player-bar__range" onClick={() => setRange(null)} disabled={state.autoRunning} title="Torna a tutto il video">
              {fmtTime(range.start)}–{fmtTime(range.end)} ×
            </button>
          )}
          <span className="player-bar__frame">
            F {currentFrameNum}/{shownEndFrame}
          </span>
        </div>
        <div className="player-bar__row">
          <div className="player-bar__group">
            <button className="btn btn--icon" onClick={() => void skipToStart()} disabled={!canNavigate} title={`Vai all'inizio ${sectionName} (Home)`}>
              <IconSkipStart />
            </button>
            <button className="btn btn--icon" onClick={() => void stepBackward()} disabled={!canNavigate} title="Frame precedente (←)">
              <IconStepBack />
            </button>
            <button className="btn btn--icon btn--primary" onClick={playPause} disabled={!canNavigate} title={isPlaying ? 'Pausa (spazio)' : 'Play (spazio)'}>
              {isPlaying ? <IconPause /> : <IconPlay />}
            </button>
            <button className="btn btn--icon" onClick={() => void stepForward()} disabled={!canNavigate} title="Frame successivo (→)">
              <IconStepForward />
            </button>
            <button className="btn btn--icon" onClick={() => void skipToEnd()} disabled={!canNavigate} title={`Vai alla fine ${sectionName} (Fine)`}>
              <IconSkipEnd />
            </button>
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
