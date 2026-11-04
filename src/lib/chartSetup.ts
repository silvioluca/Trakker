import { Chart as ChartJS, CategoryScale, LinearScale, LogarithmicScale, PointElement, LineElement, Tooltip, Legend } from 'chart.js'
import zoomPlugin from 'chartjs-plugin-zoom'

ChartJS.register(CategoryScale, LinearScale, LogarithmicScale, PointElement, LineElement, Tooltip, Legend, zoomPlugin)

// scaleMode: con il puntatore sopra un asse, zoom e spostamento agiscono solo su quell'asse;
// sull'area del grafico agiscono su entrambi
export const zoomOptions = {
  pan: { enabled: true, mode: 'xy' as const, scaleMode: 'xy' as const, modifierKey: 'shift' as const },
  zoom: {
    wheel: { enabled: true },
    pinch: { enabled: true },
    mode: 'xy' as const,
    scaleMode: 'xy' as const,
  },
}

export { ChartJS }
