import { useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { type ChartData, type ChartOptions } from 'chart.js'
import { Line } from 'react-chartjs-2'
import { ChartJS, zoomOptions } from '../lib/chartSetup'
import { useTracker } from '../state/TrackerContext'
import { VARIABLES, toSeries, varLabel, type VarKey } from '../lib/variables'
import { computeFit, FIT_TYPES, type FitType } from '../lib/fitting'

function chartOptions(xLog: boolean, yLog: boolean, hasY2: boolean, showLegend: boolean): ChartOptions<'line'> {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    parsing: false,
    scales: {
      x: { type: xLog ? 'logarithmic' : 'linear', title: { display: false } },
      y: { type: yLog ? 'logarithmic' : 'linear', title: { display: false } },
      ...(hasY2 ? { y2: { type: 'linear' as const, position: 'right' as const, grid: { drawOnChartArea: false } } } : {}),
    },
    plugins: { legend: { display: showLegend, position: 'top' }, zoom: zoomOptions },
  }
}

function AxisPicker({ value, onChange }: { value: VarKey; onChange: (v: VarKey) => void }) {
  return (
    <select className="main-graph__picker" value={value} onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value as VarKey)}>
      {VARIABLES.map((v) => (
        <option key={v.key} value={v.key}>
          {v.label}
        </option>
      ))}
    </select>
  )
}

function LogToggle({ active, onClick, title }: { active: boolean; onClick: () => void; title: string }) {
  return (
    <button className={active ? 'main-graph__log main-graph__log--active' : 'main-graph__log'} onClick={onClick} title={title}>
      log
    </button>
  )
}

export function MainGraph() {
  const { state, dispatch, objectSeries } = useTracker()
  const [xVar, setXVar] = useState<VarKey>('t')
  const [yVar, setYVar] = useState<VarKey>('y')
  const [y2Var, setY2Var] = useState<VarKey | null>(null)
  const [xLog, setXLog] = useState(false)
  const [yLog, setYLog] = useState(false)
  const [showAnalysis, setShowAnalysis] = useState(false)
  const [fitType, setFitType] = useState<FitType>('linear')
  const [fitRangeMin, setFitRangeMin] = useState<number | null>(null)
  const [fitRangeMax, setFitRangeMax] = useState<number | null>(null)
  const chartRef = useRef<ChartJS<'line'> | null>(null)

  const activeObject = state.viewObjectId !== 'all' ? objectSeries.find((o) => o.id === state.viewObjectId) : null

  const shown = state.viewObjectId === 'all' ? objectSeries : objectSeries.filter((o) => o.id === state.viewObjectId)
  const seriesByObject = useMemo(() => shown.map((o) => ({ ...o, points: toSeries(o.rows, xVar, yVar) })), [shown, xVar, yVar])
  const series2ByObject = useMemo(
    () => (y2Var ? shown.map((o) => ({ ...o, points: toSeries(o.rows, xVar, y2Var) })) : []),
    [shown, xVar, y2Var],
  )
  const totalPoints = seriesByObject.reduce((n, o) => n + o.points.length, 0)

  const dataXs = seriesByObject[0]?.points.map((p) => p.x) ?? []
  const dataMinX = dataXs.length ? Math.min(...dataXs) : 0
  const dataMaxX = dataXs.length ? Math.max(...dataXs) : 0
  const rangeMin = fitRangeMin ?? dataMinX
  const rangeMax = fitRangeMax ?? dataMaxX
  const fitPoints = useMemo(
    () => (seriesByObject.length === 1 ? seriesByObject[0].points.filter((p) => p.x >= rangeMin && p.x <= rangeMax) : []),
    [seriesByObject, rangeMin, rangeMax],
  )
  const fit = showAnalysis && fitPoints.length >= 2 ? computeFit(fitType, fitPoints) : null

  function download() {
    const chart = chartRef.current
    if (!chart) return
    const a = document.createElement('a')
    a.href = chart.toBase64Image()
    a.download = `trakker-${yVar}-vs-${xVar}.png`
    a.click()
  }

  function resetZoom() {
    chartRef.current?.resetZoom()
  }

  const multiVar = y2Var !== null
  const datasets = seriesByObject.map((o) => ({
    label: multiVar ? `${o.label} ${varLabel(yVar)}` : o.label,
    data: o.points,
    borderColor: o.color,
    backgroundColor: o.color,
    pointRadius: 1.5,
    pointHoverRadius: 4,
    tension: 0.15,
  }))

  if (y2Var) {
    for (const o of series2ByObject) {
      datasets.push({
        label: `${o.label} ${varLabel(y2Var)}`,
        data: o.points,
        borderColor: o.color,
        backgroundColor: o.color,
        pointRadius: 1.5,
        pointHoverRadius: 4,
        tension: 0.15,
        // @ts-expect-error yAxisID/borderDash non sono nel tipo base ma sono supportati da Chart.js
        yAxisID: 'y2',
        borderDash: [5, 3],
      })
    }
  }

  if (fit) {
    const steps = 60
    const curve = Array.from({ length: steps + 1 }, (_, i) => {
      const x = rangeMin + ((rangeMax - rangeMin) * i) / steps
      return { x, y: fit.predict(x) }
    })
    datasets.push({
      label: fit.label,
      data: curve,
      borderColor: '#111111',
      backgroundColor: '#111111',
      pointRadius: 0,
      pointHoverRadius: 0,
      tension: 0,
      // @ts-expect-error borderDash non è nel tipo base ma è supportato da Chart.js
      borderDash: [6, 4],
    })
  }

  const data: ChartData<'line'> = { datasets }
  const residuals = fit ? fitPoints.map((p) => ({ x: p.x, y: p.y - fit.predict(p.x) })) : []
  const residualsData: ChartData<'line'> = {
    datasets: [
      { label: 'residuo', data: residuals, borderColor: '#d71921', backgroundColor: '#d71921', pointRadius: 2, showLine: false },
      {
        label: 'zero',
        data: [
          { x: rangeMin, y: 0 },
          { x: rangeMax, y: 0 },
        ],
        borderColor: '#999999',
        borderDash: [4, 4],
        pointRadius: 0,
      },
    ],
  }

  return (
    <div className="main-graph">
      <div className="main-graph__header">
        <span className="main-graph__title">Grafico</span>
        <div className="main-graph__header-controls">
          {activeObject && (
            <label className="control-bar__field" title="Massa dell'oggetto, usata per l'energia">
              m (kg)
              <input
                className="main-graph__mass-input"
                type="number"
                min={0}
                step="0.01"
                value={activeObject.mass}
                onChange={(e) => {
                  const mass = Number(e.target.value)
                  if (mass > 0) dispatch({ type: 'SET_OBJECT_MASS', objectId: activeObject.id, mass })
                }}
              />
            </label>
          )}
          {objectSeries.length > 0 && (
            <select
              className="main-graph__object-select"
              value={state.viewObjectId}
              onChange={(e) => dispatch({ type: 'SET_VIEW_OBJECT', id: e.target.value })}
            >
              <option value="all">Tutti gli oggetti</option>
              {objectSeries.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          )}
          {y2Var ? (
            <>
              <select className="main-graph__object-select" value={y2Var} onChange={(e) => setY2Var(e.target.value as VarKey)}>
                {VARIABLES.map((v) => (
                  <option key={v.key} value={v.key}>
                    {v.label}
                  </option>
                ))}
              </select>
              <button className="graphs__download" onClick={() => setY2Var(null)} title="Rimuovi il secondo asse Y">
                − y2
              </button>
            </>
          ) : (
            <button
              className="graphs__download"
              onClick={() => setY2Var(VARIABLES.find((v) => v.key !== yVar)?.key ?? 't')}
              title="Aggiungi un secondo asse Y con scala indipendente"
            >
              + y2
            </button>
          )}
          <button className="graphs__download" onClick={resetZoom} title="Reimposta lo zoom">
            RESET
          </button>
          <button
            className={showAnalysis ? 'graphs__download graphs__download--active' : 'graphs__download'}
            onClick={() => setShowAnalysis((s) => !s)}
            disabled={seriesByObject.length !== 1}
            title={seriesByObject.length === 1 ? 'Analizza i punti con un fit' : 'Seleziona un solo oggetto per analizzarlo'}
          >
            ANALISI
          </button>
          <button className="graphs__download" onClick={download} disabled={totalPoints === 0} title="Scarica il grafico come immagine PNG">
            PNG
          </button>
        </div>
      </div>
      {totalPoints < 2 ? (
        <p className="graphs__empty">Il grafico comparirà non appena ci saranno almeno due punti tracciati.</p>
      ) : (
        <>
          <div className="main-graph__body">
            <div className="main-graph__ylabel">
              <LogToggle active={yLog} onClick={() => setYLog((v) => !v)} title="Scala logaritmica sull'asse y (richiede valori positivi)" />
              <AxisPicker value={yVar} onChange={setYVar} />
            </div>
            <div className="main-graph__canvas">
              <Line ref={chartRef} data={data} options={chartOptions(xLog, yLog, y2Var !== null, multiVar || shown.length > 1)} />
            </div>
          </div>
          <div className="main-graph__xlabel">
            <AxisPicker value={xVar} onChange={setXVar} />
            <LogToggle active={xLog} onClick={() => setXLog((v) => !v)} title="Scala logaritmica sull'asse x (richiede valori positivi)" />
          </div>
          <p className="main-graph__hint">Rotellina per zoomare, Shift+trascina per spostare la vista.</p>
        </>
      )}
      {showAnalysis && seriesByObject.length === 1 && (
        <div className="analysis-panel">
          <div className="analysis-panel__row">
            <span className="control-bar__label">Fit</span>
            {FIT_TYPES.map((f) => (
              <button key={f.type} className={fitType === f.type ? 'btn btn--primary' : 'btn'} onClick={() => setFitType(f.type)}>
                {f.label}
              </button>
            ))}
          </div>
          <div className="analysis-panel__row">
            <span className="control-bar__label">Intervallo</span>
            <label className="control-bar__field">
              da
              <input type="number" value={rangeMin} step="any" onChange={(e) => setFitRangeMin(Number(e.target.value))} />
            </label>
            <label className="control-bar__field">
              a
              <input type="number" value={rangeMax} step="any" onChange={(e) => setFitRangeMax(Number(e.target.value))} />
            </label>
            <button
              className="btn"
              onClick={() => {
                setFitRangeMin(null)
                setFitRangeMax(null)
              }}
            >
              Reimposta
            </button>
          </div>
          {fit ? (
            <>
              <div className="analysis-panel__result">
                <code>{fit.equation}</code>
                <span>R² = {fit.r2.toFixed(4)}</span>
              </div>
              <div className="analysis-panel__residuals">
                <span className="analysis-panel__residuals-label">residui</span>
                <div className="analysis-panel__residuals-canvas">
                  <Line
                    data={residualsData}
                    options={{
                      responsive: true,
                      maintainAspectRatio: false,
                      animation: false,
                      parsing: false,
                      scales: { x: { type: 'linear' }, y: { type: 'linear' } },
                      plugins: { legend: { display: false } },
                    }}
                  />
                </div>
              </div>
            </>
          ) : (
            <p className="analysis-panel__empty">Non ci sono abbastanza punti per questo tipo di fit nell'intervallo scelto.</p>
          )}
        </div>
      )}
    </div>
  )
}
