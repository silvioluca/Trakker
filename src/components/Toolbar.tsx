import { useEffect, useState, type RefObject } from 'react'
import { useTracker } from '../state/TrackerContext'
import type { VideoStageHandle } from './VideoStage'

interface Props {
  onFileSelected: (file: File) => void
  stage: RefObject<VideoStageHandle | null>
}

export function Toolbar({ onFileSelected, stage }: Props) {
  const { state, dispatch } = useTracker()
  const [lengthText, setLengthText] = useState(String(state.calibration.realLength ?? 1))

  useEffect(() => {
    if (state.calibration.p1 === null) setLengthText(String(state.calibration.realLength ?? 1))
  }, [state.calibration.p1, state.calibration.realLength])

  return (
    <div className="control-bar">
      <div className="control-bar__group">
        <span className="control-bar__label">Video</span>
        <label className="btn control-bar__file">
          Carica
          <input
            type="file"
            accept="video/*"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) onFileSelected(f)
            }}
          />
        </label>
        <label className="btn control-bar__file" title="Su smartphone apre la fotocamera per registrare un nuovo video">
          Registra
          <input
            type="file"
            accept="video/*"
            capture="environment"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) onFileSelected(f)
            }}
          />
        </label>
        {state.videoMeta && (
          <label className="control-bar__field" title="Correggi fps se il rilevamento automatico non è preciso">
            fps
            <input
              type="number"
              min={1}
              max={240}
              value={state.videoMeta.fps}
              onChange={(e) => dispatch({ type: 'SET_FPS', fps: Number(e.target.value) || 1 })}
            />
          </label>
        )}
      </div>

      <div className="control-bar__divider" />

      <div className="control-bar__group">
        <span className="control-bar__label">Calibrazione</span>
        <label className="control-bar__field" title="Clicca i due estremi dell'asta sul video, poi trascinali per correggerli">
          lunghezza (m)
          <input
            type="number"
            step="0.001"
            min={0}
            value={lengthText}
            onChange={(e) => {
              setLengthText(e.target.value)
              const meters = Number(e.target.value)
              if (meters > 0) dispatch({ type: 'SET_CALIBRATION_LENGTH', meters })
            }}
          />
        </label>
        {state.calibration.scale && <span className="control-bar__readout">{state.calibration.scale.toFixed(5)} m/px</span>}
        {state.videoMeta && (
          <button
            className={state.placingAxes ? 'btn btn--primary' : 'btn'}
            onClick={() => dispatch({ type: 'SET_PLACING_AXES', value: true })}
            title="Clicca il centro degli assi, poi un punto per impostarne la direzione"
          >
            {state.axes.origin && state.axes.angleRef ? 'Correggi assi' : 'Imposta assi'}
          </button>
        )}
      </div>

      <div className="control-bar__divider" />

      <div className="control-bar__group">
        <span className="control-bar__label">Tracking</span>
        <label>
          <input
            type="radio"
            name="trackMode"
            checked={state.trackMode === 'auto'}
            onChange={() => dispatch({ type: 'SET_TRACK_MODE', trackMode: 'auto' })}
          />
          Automatico
        </label>
        <label>
          <input
            type="radio"
            name="trackMode"
            checked={state.trackMode === 'manual'}
            onChange={() => dispatch({ type: 'SET_TRACK_MODE', trackMode: 'manual' })}
          />
          Manuale
        </label>

        {state.mode === 'tracking' && state.trackMode === 'auto' && (
          <>
            {!state.autoRunning ? (
              <button className="btn btn--primary" onClick={() => stage.current?.startAuto()}>
                Avvia
              </button>
            ) : (
              <button className="btn" onClick={() => stage.current?.stopAuto()}>
                Ferma
              </button>
            )}
            <label className="control-bar__field" title="Ritardo tra un frame e il successivo">
              {state.stepDelayMs} ms
              <input
                type="range"
                min={30}
                max={800}
                step={10}
                value={state.stepDelayMs}
                onChange={(e) => dispatch({ type: 'SET_STEP_DELAY', ms: Number(e.target.value) })}
              />
            </label>
            <label className="control-bar__field" title="Se la confidenza del tracking scende sotto questa soglia, viene chiesta una correzione manuale">
              confidenza min. {Math.round(state.confidenceThreshold * 100)}%
              <input
                type="range"
                min={0}
                max={0.95}
                step={0.05}
                value={state.confidenceThreshold}
                onChange={(e) => dispatch({ type: 'SET_CONFIDENCE_THRESHOLD', value: Number(e.target.value) })}
              />
            </label>
          </>
        )}

        {state.mode === 'tracking' && (
          <>
            <button className="btn" onClick={() => dispatch({ type: 'RESTART_ACTIVE_OBJECT' })}>
              Ricomincia oggetto
            </button>
            <button className="btn" onClick={() => dispatch({ type: 'ADD_OBJECT' })}>
              + Nuovo oggetto
            </button>
          </>
        )}
      </div>
    </div>
  )
}
