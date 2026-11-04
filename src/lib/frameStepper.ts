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
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked)
      resolve()
    }
    video.addEventListener('seeked', onSeeked)
    video.currentTime = time
  })
}

/** Stima gli fps reali riproducendo il video silenziosamente per ~1s e contando i frame presentati,
 * poi torna esattamente al punto di partenza. Risolve solo quando il frame è pronto da disegnare. */
export function detectFps(video: HTMLVideoElement): Promise<number> {
  if (!video.requestVideoFrameCallback) {
    return waitForFrameReady(video).then(() => DEFAULT_FPS)
  }

  return new Promise((resolve) => {
    let count = 0
    let firstMediaTime: number | null = null
    const wasMuted = video.muted
    const wasTime = video.currentTime
    video.muted = true
    let finished = false

    const finish = async (fps: number) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      video.pause()
      video.muted = wasMuted
      await seekAndWait(video, wasTime)
      resolve(fps)
    }

    // Alcuni browser mobili non avviano mai la riproduzione (o non consegnano frame) per un
    // video appena registrato: senza questo limite il caricamento resterebbe bloccato.
    const timer = setTimeout(() => void finish(DEFAULT_FPS), 3000)

    const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
      if (finished) return
      if (firstMediaTime === null) firstMediaTime = metadata.mediaTime
      count++
      const elapsed = metadata.mediaTime - firstMediaTime
      if (elapsed < 1 && count < 90) {
        video.requestVideoFrameCallback(onFrame)
      } else {
        void finish(elapsed > 0 ? Math.round(count / elapsed) : DEFAULT_FPS)
      }
    }

    video.requestVideoFrameCallback(onFrame)
    video.play().catch(() => void finish(DEFAULT_FPS))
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
