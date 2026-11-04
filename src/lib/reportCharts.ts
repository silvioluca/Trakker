import type { ChartDataset } from 'chart.js'
import { ChartJS } from './chartSetup'

export const REPORT_CHART_WIDTH = 1200
export const REPORT_CHART_HEIGHT = 720

export interface ReportChartSpec {
  datasets: ChartDataset<'line', { x: number; y: number }[]>[]
  xLabel: string
  yLabel: string
  xLog?: boolean
  yLog?: boolean
}

/** Sfondo bianco: senza, il PNG ha sfondo trasparente e in Word risulta illeggibile su temi scuri. */
const whiteBackground = {
  id: 'reportWhiteBackground',
  beforeDraw(chart: ChartJS) {
    const { ctx, width, height } = chart
    ctx.save()
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.restore()
  },
}

/** Disegna un grafico fuori schermo, sempre con colori chiari da stampa (indipendente dal tema
 * dell'app), e ritorna il PNG. */
export function renderChartPng(spec: ReportChartSpec): Uint8Array {
  const canvas = document.createElement('canvas')
  canvas.width = REPORT_CHART_WIDTH
  canvas.height = REPORT_CHART_HEIGHT
  const axis = (label: string, log?: boolean) => ({
    type: log ? ('logarithmic' as const) : ('linear' as const),
    title: { display: true, text: label, color: '#111111', font: { size: 24 } },
    ticks: { color: '#333333', font: { size: 19 } },
    grid: { color: '#e2e2e2' },
    border: { color: '#888888' },
  })
  const chart = new ChartJS(canvas, {
    type: 'line',
    data: { datasets: spec.datasets },
    options: {
      responsive: false,
      animation: false,
      devicePixelRatio: 1,
      parsing: false,
      layout: { padding: 16 },
      scales: { x: axis(spec.xLabel, spec.xLog), y: axis(spec.yLabel, spec.yLog) },
      plugins: {
        legend: { display: spec.datasets.length > 1, labels: { color: '#111111', font: { size: 20 } } },
        tooltip: { enabled: false },
      },
    },
    plugins: [whiteBackground],
  })
  const dataUrl = chart.toBase64Image('image/png')
  chart.destroy()
  const binary = atob(dataUrl.split(',')[1])
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** Serie in stile stampa: linea più spessa e punti visibili. */
export function printLine(label: string, color: string, data: { x: number; y: number }[]): ChartDataset<'line', { x: number; y: number }[]> {
  return { label, data, borderColor: color, backgroundColor: color, borderWidth: 3, pointRadius: 3, tension: 0.15 }
}
