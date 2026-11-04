import { useState } from 'react'
import { useTracker } from '../state/TrackerContext'
import { ReportDialog } from './ReportDialog'
import { downloadCsv } from '../lib/csvExport'
import type { ObjectSeries } from '../types'

function fmt(v: number | null, digits = 3): string {
  return v === null ? '—' : v.toFixed(digits)
}

export function DataTable() {
  const { state, dispatch, objectSeries } = useTracker()
  const shown: ObjectSeries[] = state.viewObjectId === 'all' ? objectSeries : objectSeries.filter((o) => o.id === state.viewObjectId)
  const showObjectColumn = shown.length > 1
  const totalRows = shown.reduce((n, o) => n + o.rows.length, 0)
  const [reportOpen, setReportOpen] = useState(false)

  return (
    <div className="data-table-panel">
      <div className="data-table__header">
        <span className="main-graph__title">Dati</span>
        <div className="data-table__actions">
          <button
            className="graphs__download graphs__download--active"
            onClick={() => setReportOpen(true)}
            disabled={totalRows < 2}
            title="Crea una relazione Word con i grafici e i dati scelti"
          >
            Relazione .docx
          </button>
          <button className="graphs__download" onClick={() => downloadCsv(shown)} disabled={totalRows === 0} title="Scarica i dati come CSV">
            CSV
          </button>
        </div>
      </div>
      {reportOpen && <ReportDialog onClose={() => setReportOpen(false)} />}
      {totalRows === 0 ? (
        <p className="data-table__empty">Nessun dato ancora. Calibra e traccia un oggetto per vedere i dati qui.</p>
      ) : (
        <div className="data-table">
          <table>
            <thead>
              <tr>
                {showObjectColumn && <th>Oggetto</th>}
                <th>Frame</th>
                <th>t (s)</th>
                <th>x (m)</th>
                <th>y (m)</th>
                <th>r (m)</th>
                <th>θ (rad)</th>
                <th>vx (m/s)</th>
                <th>vy (m/s)</th>
                <th>|v| (m/s)</th>
                <th>ω (rad/s)</th>
                <th>ax (m/s²)</th>
                <th>ay (m/s²)</th>
                <th>|a| (m/s²)</th>
                <th>α (rad/s²)</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.flatMap((o) =>
                o.rows.map((r) => (
                  <tr key={`${o.id}-${r.frame}`}>
                    {showObjectColumn && (
                      <td className="data-table__object" style={{ color: o.color }}>
                        {o.label}
                      </td>
                    )}
                    <td>{r.frame}</td>
                    <td>{fmt(r.t, 3)}</td>
                    <td>{fmt(r.x)}</td>
                    <td>{fmt(r.y)}</td>
                    <td>{fmt(r.r)}</td>
                    <td>{fmt(r.theta)}</td>
                    <td>{fmt(r.vx)}</td>
                    <td>{fmt(r.vy)}</td>
                    <td>{fmt(r.speed)}</td>
                    <td>{fmt(r.omega)}</td>
                    <td>{fmt(r.ax)}</td>
                    <td>{fmt(r.ay)}</td>
                    <td>{fmt(r.accel)}</td>
                    <td>{fmt(r.alpha)}</td>
                    <td>
                      <button
                        className="data-table__delete"
                        title="Elimina questo punto"
                        onClick={() => dispatch({ type: 'REMOVE_FRAME', objectId: o.id, frame: r.frame })}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
