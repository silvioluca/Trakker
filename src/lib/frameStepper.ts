const DEFAULT_FPS = 30

/** Risolve quando il frame corrente è realmente decodificato e pronto per essere disegnato. */
function waitForFrameReady(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve) => {
    if (video.readyState >= 2) {
      resolve()
      return
    }
    const onLoadedData = () => {
      video.removeEventListener('loadeddata', onLoadedData)
      resolve()
    }
    video.addEventListener('loadeddata', onLoadedData)
  })
}

/** Sposta il video a un istante preciso e attende che il seek sia completato (nessun-op se già lì). */
export function seekAndWait(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve) => {
    if (video.currentTime === time) {
      resolve()
      return
    }
    const done = () => {
      video.removeEventListener('seeked', done)
      clearInterval(poll)
      resolve()
    }
    // Su alcuni browser mobili l'evento 'seeked' a volte non arriva: senza questo controllo il
    // tracking resterebbe in attesa per sempre.
    const poll = setInterval(() => {
      if (!video.seeking) done()
    }, 250)
    video.addEventListener('seeked', done)
    video.currentTime = time
  })
}

/** Avvia per un attimo la riproduzione e torna al punto di partenza: i browser mobili non
 * decodificano (né disegnano) nulla finché il video non è partito almeno una volta. */
export async function primeFirstFrame(video: HTMLVideoElement): Promise<void> {
  const back = video.currentTime
  video.muted = true
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2000)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(done)
    else void waitForFrameReady(video).then(done)
    video.play().catch(done)
  })
  video.pause()
  await seekAndWait(video, back)
}

/** Fps dagli istanti dei fotogrammi presentati. Se il dispositivo ne salta qualcuno, alcuni
 * intervalli valgono 2, 3... fotogrammi: si contano come tali invece di abbassare la media. */
function fpsFromTimes(times: number[]): number {
  const deltas = times.slice(1).map((t, i) => t - times[i]).filter((d) => d > 1e-4)
  if (deltas.length < 2) return DEFAULT_FPS
  const sorted = [...deltas].sort((a, b) => a - b)
  const base = sorted[Math.floor(sorted.length * 0.1)]
  let frames = 0
  let total = 0
  for (const d of deltas) {
    const n = Math.max(1, Math.round(d / base))
    if (n > 4) continue
    frames += n
    total += d
  }
  return Math.max(1, Math.round(frames / total))
}

/** Stima gli fps reali riproducendo il video silenziosamente per ~1s, poi torna esattamente al
 * punto di partenza. Serve solo quando gli fps non si possono leggere dal file (es. webm). */
export function detectFps(video: HTMLVideoElement): Promise<number> {
  if (!video.requestVideoFrameCallback) {
    return waitForFrameReady(video).then(() => DEFAULT_FPS)
  }

  return new Promise((resolve) => {
    const times: number[] = []
    const wasMuted = video.muted
    const wasTime = video.currentTime
    video.muted = true
    let finished = false

    const finish = async () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      video.pause()
      video.muted = wasMuted
      await seekAndWait(video, wasTime)
      resolve(fpsFromTimes(times))
    }

    // Alcuni browser mobili non avviano mai la riproduzione (o non consegnano frame) per un
    // video appena registrato: senza questo limite il caricamento resterebbe bloccato.
    const timer = setTimeout(() => void finish(), 3000)

    const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
      if (finished) return
      times.push(metadata.mediaTime)
      if (metadata.mediaTime - times[0] < 1 && times.length < 90) video.requestVideoFrameCallback(onFrame)
      else void finish()
    }

    video.requestVideoFrameCallback(onFrame)
    video.play().catch(() => void finish())
  })
}

/*
 * Convenzione dei fotogrammi: il fotogramma i è mostrato nell'intervallo [i/fps, (i+1)/fps).
 * Per mostrarlo si va al CENTRO dell'intervallo, (i + ½)/fps: andando esattamente al bordo i/fps,
 * Chrome mostra spesso il fotogramma precedente (errore di arrotondamento sui timestamp), e
 * capitando in modo irregolare produceva fotogrammi ripetuti e posizioni attribuite al
 * fotogramma sbagliato. Il tempo "ufficiale" di un fotogramma resta i/fps.
 */

/** Indice del fotogramma mostrato all'istante t. */
export function frameIndexFromTime(t: number, fps: number): number {
  return Math.max(0, Math.floor(t * fps + 1e-6))
}

/** Tempo ufficiale (inizio) del fotogramma i: quello che finisce nei dati. */
export function frameTime(frame: number, fps: number): number {
  return frame / fps
}

/** Istante a cui fare seek per mostrare con certezza il fotogramma i. */
export function frameSeekTime(frame: number, fps: number, duration: number): number {
  const last = Math.max(0, Math.floor(duration * fps - 1e-6))
  return (Math.min(Math.max(frame, 0), last) + 0.5) / fps
}

/** Va al fotogramma che contiene l'istante t (al suo centro). */
export function seekToFrameAt(video: HTMLVideoElement, t: number, fps: number): Promise<void> {
  return seekAndWait(video, frameSeekTime(frameIndexFromTime(t, fps), fps, video.duration || Infinity))
}

/** Avanza (o arretra) il video di esattamente un frame, attendendo il render effettivo. */
export function stepOneFrame(video: HTMLVideoElement, fps: number, direction: 1 | -1): Promise<void> {
  const current = frameIndexFromTime(video.currentTime, fps)
  return seekAndWait(video, frameSeekTime(current + direction, fps, video.duration || Infinity))
}
