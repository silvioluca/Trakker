import { useEffect, useState } from 'react'
import { useTracker } from '../state/TrackerContext'
import { getMainGraphSnapshot } from '../lib/reportStore'
import { printLine, renderChartPng } from '../lib/reportCharts'
import { toSeries, varLabel, type VarKey } from '../lib/variables'
import type { ReportFigure } from '../lib/reportDocx'
import type { ObjectSeries } from '../types'

/** Nome breve della grandezza, senza unità: "vy (m/s)" -> "vy". */
function shortName(k: VarKey): string {
  return varLabel(k).split(' (')[0]
}

const TIME_CHARTS: VarKey[] = ['y', 'vy', 'x', 'vx', 'speed', 'ax', 'ay', 'accel', 'r', 'theta', 'omega', 'alpha', 'ke', 'pe', 'etotal']
const TABLE_COLUMNS: VarKey[] = ['t', 'x', 'y', 'vx', 'vy', 'speed', 'ax', 'ay', 'accel', 'r', 'theta', 'omega', 'alpha', 'ke', 'pe', 'etotal']

function fmtNum(v: number, digits = 4): string {
  return Number(v.toPrecision(digits)).toString().replace('.', ',')
}

/** Fotogramma attualmente mostrato nel player, con asta, assi e traccia disegnati sopra. */
function captureVideoFrame(): { png: Uint8Array; width: number; height: number } | null {
  // fotogramma e disegni sono su due canvas sovrapposti della stessa dimensione
  const layers = [...document.querySelectorAll<HTMLCanvasElement>('.video-stage__layers canvas')]
  if (layers.length === 0 || layers[0].width === 0 || layers[0].height === 0) return null
  try {
    const canvas = document.createElement('canvas')
    canvas.width = layers[0].width
    canvas.height = layers[0].height
    const ctx = canvas.getContext('2d')!
    for (const layer of layers) ctx.drawImage(layer, 0, 0)
    const binary = atob(canvas.toDataURL('image/png').split(',')[1])
    const png = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) png[i] = binary.charCodeAt(i)
    return { png, width: canvas.width, height: canvas.height }
  } catch {
    return null // canvas non leggibile: la relazione si crea comunque, senza fotogramma
  }
}

function toggle<T>(set: Set<T>, item: T): Set<T> {
  const next = new Set(set)
  if (next.has(item)) next.delete(item)
  else next.add(item)
  return next
}

export function ReportDialog({ onClose }: { onClose: () => void }) {
  const { state, objectSeries } = useTracker()
  const shown: ObjectSeries[] = state.viewObjectId === 'all' ? objectSeries : objectSeries.filter((o) => o.id === state.viewObjectId)
  const snap = getMainGraphSnapshot()
  const mainIsYt = snap.xVar === 't' && snap.yVar === 'y'

  const [title, setTitle] = useState('Titolo')
  const [subtitle, setSubtitle] = useState('Analisi video del moto')
  const [authors, setAuthors] = useState('')
  const [includeFrame, setIncludeFrame] = useState(true)
  const [includeMain, setIncludeMain] = useState(true)
  // y(t) è già il grafico principale di default: non lo duplica
  const [charts, setCharts] = useState<Set<VarKey>>(() => new Set(mainIsYt ? ['vy'] : ['y', 'vy']))
  const [trajectory, setTrajectory] = useState(false)
  const [columns, setColumns] = useState<Set<VarKey>>(() => new Set(['t', 'x', 'y', 'vx', 'vy']))
  const [includeTable, setIncludeTable] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [busy, onClose])

  const mainTitle =
    `${shortName(snap.yVar)} in funzione di ${shortName(snap.xVar)}` + (snap.fit && shown.length === 1 ? ` (con fit ${snap.fit.label.toLowerCase()})` : '')

  async function generate() {
    const meta = state.videoMeta
    const scale = state.calibration.scale
    if (!meta || !scale) return
    setBusy(true)
    setError(null)
    try {
      const figures: ReportFigure[] = []

      if (includeMain) {
        const datasets = shown.map((o) => printLine(o.label, o.color, toSeries(o.rows, snap.xVar, snap.yVar)))
        let note: string | undefined
        if (snap.fit && shown.length === 1) {
          const f = snap.fit
          datasets.push({ ...printLine(`fit ${f.label.toLowerCase()}`, '#111111', f.curve), pointRadius: 0, borderDash: [10, 6], tension: 0 })
          // l'equazione del fit usa x e y generici: li sostituisce con le grandezze reali, in un solo
          // passaggio (così funziona anche quando sull'asse y c'è proprio "x")
          const equation = f.equation
            .replace(/\b[xy]\b/g, (v) => (v === 'x' ? shortName(snap.xVar) : shortName(snap.yVar)))
            .replace(/(\d)\.(\d)/g, '$1,$2')
          note =
            `Fit ${f.label.toLowerCase()} nell’intervallo ${shortName(snap.xVar)} ∈ [${fmtNum(f.rangeMin)}; ${fmtNum(f.rangeMax)}]: ` +
            `${equation}   (R² = ${f.r2.toFixed(4).replace('.', ',')}).`
        }
        figures.push({
          title: mainTitle,
          note,
          png: renderChartPng({ datasets, xLabel: varLabel(snap.xVar), yLabel: varLabel(snap.yVar), xLog: snap.xLog, yLog: snap.yLog }),
        })
      }

      for (const k of TIME_CHARTS.filter((c) => charts.has(c))) {
        const datasets = shown.map((o) => printLine(o.label, o.color, toSeries(o.rows, 't', k)))
        figures.push({ title: `${shortName(k)} in funzione di t`, png: renderChartPng({ datasets, xLabel: varLabel('t'), yLabel: varLabel(k) }) })
      }

      if (trajectory) {
        const datasets = shown.map((o) => printLine(o.label, o.color, toSeries(o.rows, 'x', 'y')))
        figures.push({ title: 'Traiettoria (y in funzione di x)', png: renderChartPng({ datasets, xLabel: varLabel('x'), yLabel: varLabel('y') }) })
      }

      const { buildReportDocx, schoolYear } = await import('../lib/reportDocx')
      const blob = await buildReportDocx({
        title,
        subtitle,
        authors,
        apparatus: includeFrame ? captureVideoFrame() : null,
        meta: {
          fps: meta.fps,
          duration: meta.duration,
          width: meta.width,
          height: meta.height,
          rodLength: state.calibration.realLength ?? 0,
          scale,
          customAxes: state.axes.origin !== null && state.axes.angleRef !== null,
        },
        series: shown,
        figures,
        tableColumns: includeTable ? TABLE_COLUMNS.filter((c) => columns.has(c)) : [],
      })

      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      // stesso schema del nome del modello: "Relazione di fisica - Titolo - Cognomi - A.S."
      const clean = (s: string) => s.trim().replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ')
      a.download = `Relazione di fisica - ${clean(title) || 'Titolo'} - ${clean(authors) || 'Cognomi'} - ${schoolYear()}.docx`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      onClose()
    } catch (err) {
      console.error('Generazione relazione fallita', err)
      setError('Non sono riuscito a creare il documento. Riprova; se il problema continua, riduci il numero di grafici.')
    } finally {
      setBusy(false)
    }
  }

  const nothingSelected = !includeMain && charts.size === 0 && !trajectory && !(includeTable && columns.size > 0)

  return (
    <div className="modal" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal__panel report" role="dialog" aria-modal="true" aria-labelledby="report-title">
        <h2 id="report-title" className="modal__title">
          Relazione (.docx)
        </h2>
        <div className="report__body">
          <p className="report__intro">
            Segue il modello di relazione di fisica: strumenti, procedura, dati e grafici sono compilati in automatico
            {shown.length > 1 ? ` per ${shown.length} oggetti` : shown[0] ? ` per ${shown[0].label}` : ''}; scopo e conclusioni
            restano da scrivere.
          </p>

          <label className="report__field">
            <span>Titolo</span>
            <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="report__field">
            <span>Sottotitolo</span>
            <input type="text" value={subtitle} onChange={(e) => setSubtitle(e.target.value)} />
          </label>
          <label className="report__field">
            <span>Autori</span>
            <input type="text" value={authors} placeholder="es. Rossi, Bianchi – 3B" onChange={(e) => setAuthors(e.target.value)} />
          </label>

          <label className="report__check report__check--wide">
            <input type="checkbox" checked={includeFrame} onChange={(e) => setIncludeFrame(e.target.checked)} />
            Fotogramma del video (con asta e traiettoria) nello schema dell’apparato
          </label>

          <fieldset className="report__group">
            <legend>Grafici</legend>
            <label className="report__check report__check--wide">
              <input type="checkbox" checked={includeMain} onChange={(e) => setIncludeMain(e.target.checked)} />
              Grafico principale: {mainTitle}
            </label>
            {TIME_CHARTS.map((k) => (
              <label key={k} className="report__check">
                <input type="checkbox" checked={charts.has(k)} onChange={() => setCharts((s) => toggle(s, k))} />
                {shortName(k)} – t
              </label>
            ))}
            <label className="report__check">
              <input type="checkbox" checked={trajectory} onChange={(e) => setTrajectory(e.target.checked)} />
              traiettoria y – x
            </label>
          </fieldset>

          <fieldset className="report__group">
            <legend>
              <label className="report__check">
                <input type="checkbox" checked={includeTable} onChange={(e) => setIncludeTable(e.target.checked)} />
                Tabella dei dati
              </label>
            </legend>
            {TABLE_COLUMNS.map((k) => (
              <label key={k} className="report__check">
                <input type="checkbox" checked={columns.has(k)} disabled={!includeTable} onChange={() => setColumns((s) => toggle(s, k))} />
                {varLabel(k)}
              </label>
            ))}
          </fieldset>

          {error && <p className="report__error">{error}</p>}
        </div>
        <div className="modal__actions">
          <button className="btn" onClick={onClose} disabled={busy}>
            Annulla
          </button>
          <button className="btn btn--primary" onClick={() => void generate()} disabled={busy || nothingSelected}>
            {busy ? 'Creazione…' : 'Scarica .docx'}
          </button>
        </div>
      </div>
    </div>
  )
}
