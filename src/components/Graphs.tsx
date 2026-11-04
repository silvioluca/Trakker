import { useRef } from 'react'
import { type ChartData, type ChartOptions } from 'chart.js'
import { Line } from 'react-chartjs-2'
import { ChartJS, zoomOptions } from '../lib/chartSetup'
import { useTracker } from '../state/TrackerContext'
import { varLabel, type VarKey } from '../lib/variables'
import type { ObjectSeries, RelativePair } from '../types'

/** Grafici sempre visibili; tutti gli altri stanno nell'accordion "Altri grafici". */
const PRIMARY_CHARTS: { key: VarKey; title: string }[] = [
  { key: 'y', title: 'y vs t' },
  { key: 'vy', title: 'v vs t (vy)' },
]

const OTHER_CHARTS: { key: VarKey; title: string }[] = [
  { key: 'x', title: 'x' },
  { key: 'r', title: 'r' },
  { key: 'theta', title: 'θ' },
  { key: 'vx', title: 'vx' },
  { key: 'speed', title: '|v|' },
  { key: 'omega', title: 'ω' },
  { key: 'ax', title: 'ax' },
  { key: 'ay', title: 'ay' },
  { key: 'accel', title: '|a|' },
  { key: 'alpha', title: 'α' },
  { key: 'ke', title: 'ec' },
  { key: 'pe', title: 'ep' },
  { key: 'etotal', title: 'etot' },
]

function baseOptions(yLabel: string): ChartOptions<'line'> {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    parsing: false,
    scales: {
      x: { type: 'linear', title: { display: true, text: 't (s)' } },
      y: { type: 'linear', title: { display: true, text: yLabel } },
    },
    plugins: { legend: { position: 'top' }, zoom: zoomOptions },
  }
}

function line(label: string, color: string, data: { x: number; y: number }[]) {
  return { label, data, borderColor: color, backgroundColor: color, pointRadius: 1, pointHoverRadius: 3, tension: 0.15 }
}

function GraphCard({ title, data, options }: { title: string; data: ChartData<'line'>; options: ChartOptions<'line'> }) {
  const chartRef = useRef<ChartJS<'line'> | null>(null)

  function download() {
    const chart = chartRef.current
    if (!chart) return
    const a = document.createElement('a')
    a.href = chart.toBase64Image()
    a.download = `trakker-${title.toLowerCase().replace(/[^a-z0-9²αωθ]+/gi, '-')}.png`
    a.click()
  }

  return (
    <div className="graphs__card">
      <div className="graphs__card-header">
        <h3>{title}</h3>
        <button className="graphs__download" onClick={download} title="Scarica il grafico come immagine PNG">
          PNG
        </button>
      </div>
      <div className="graphs__canvas">
        <Line ref={chartRef} data={data} options={options} />
      </div>
    </div>
  )
}

const RELATIVE_COLORS = ['#d71921', '#0ea5e9', '#84cc16', '#f59e0b']

function relativeData(pairs: RelativePair[], field: 'distance' | 'relSpeed'): ChartData<'line'> {
  return {
    datasets: pairs.map((p, i) => {
      const points =
        field === 'distance'
          ? p.rows.map((r) => ({ x: r.t, y: r.distance }))
          : p.rows.filter((r) => r.relSpeed !== null).map((r) => ({ x: r.t, y: r.relSpeed as number }))
      return line(p.label, RELATIVE_COLORS[i % RELATIVE_COLORS.length], points)
    }),
  }
}

export function Graphs() {
  const { state, objectSeries, relativeSeries } = useTracker()
  const shown: ObjectSeries[] = state.viewObjectId === 'all' ? objectSeries : objectSeries.filter((o) => o.id === state.viewObjectId)
  const totalRows = shown.reduce((n, o) => n + o.rows.length, 0)

  if (totalRows < 2) {
    return <p className="graphs__empty">I grafici compariranno non appena ci saranno almeno due punti tracciati.</p>
  }

  const trajectoryData: ChartData<'line'> = {
    datasets: shown.map((o) => line(o.label, o.color, o.rows.map((r) => ({ x: r.x, y: r.y })))),
  }

  const timeChart = ({ key, title }: { key: VarKey; title: string }) => {
    const data: ChartData<'line'> = {
      datasets: shown.map((o) => line(o.label, o.color, o.rows.filter((r) => r[key] !== null).map((r) => ({ x: r.t, y: r[key] as number })))),
    }
    return <GraphCard key={key} title={title} data={data} options={baseOptions(varLabel(key))} />
  }

  return (
    <>
      <div className="graphs graphs--primary">{PRIMARY_CHARTS.map(timeChart)}</div>

      <details className="graphs__more">
        <summary>Altri grafici</summary>
        <div className="graphs">
          {OTHER_CHARTS.map(timeChart)}
          <GraphCard
            title="Traiettoria (y vs x)"
            data={trajectoryData}
            options={{
              responsive: true,
              maintainAspectRatio: false,
              animation: false,
              parsing: false,
              scales: {
                x: { type: 'linear', title: { display: true, text: 'x (m)' } },
                y: { type: 'linear', title: { display: true, text: 'y (m)' } },
              },
              plugins: { legend: { position: 'top' }, zoom: zoomOptions },
            }}
          />
        </div>
        {relativeSeries.length > 0 && (
          <>
            <h2 className="graphs__section-title">Tra oggetti</h2>
            <div className="graphs">
              <GraphCard title="distanza" data={relativeData(relativeSeries, 'distance')} options={baseOptions('distanza (m)')} />
              <GraphCard
                title="velocità relativa"
                data={relativeData(relativeSeries, 'relSpeed')}
                options={baseOptions('velocità relativa (m/s)')}
              />
            </div>
          </>
        )}
      </details>
    </>
  )
}
