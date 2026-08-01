import type { ObjectSeries } from '../types'

export function downloadCsv(series: ObjectSeries[], filename = 'trakker-dati.csv') {
  const header = [
    'oggetto',
    'frame',
    't_s',
    'x_m',
    'y_m',
    'r_m',
    'theta_rad',
    'vx_ms',
    'vy_ms',
    'speed_ms',
    'omega_rads',
    'ax_ms2',
    'ay_ms2',
    'accel_ms2',
    'alpha_rads2',
  ]
  const lines = series.flatMap((o) =>
    o.rows.map((r) =>
      [o.label, r.frame, r.t, r.x, r.y, r.r, r.theta, r.vx, r.vy, r.speed, r.omega, r.ax, r.ay, r.accel, r.alpha]
        .map((v) => (v === null || v === undefined ? '' : v))
        .join(','),
    ),
  )
  const csv = [header.join(','), ...lines].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
