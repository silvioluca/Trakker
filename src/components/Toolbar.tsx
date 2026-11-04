import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { useTracker, type DisplaySettings } from '../state/TrackerContext'
import { TRACK_CHANNELS, type TrackChannel } from '../lib/preprocess'
import { ConfirmDialog } from './ConfirmDialog'
import type { VideoStageHandle } from './VideoStage'
import type { TrackedObject } from '../types'

interface Props {
  onFileSelected: (file: File) => void
  stage: RefObject<VideoStageHandle | null>
}

export function Toolbar({ onFileSelected, stage }: Props) {
  const { state, dispatch } = useTracker()
  const [lengthText, setLengthText] = useState(String(state.calibration.realLength ?? 1))
  const [pendingDelete, setPendingDelete] = useState<TrackedObject | null>(null)

  // tiene il campo allineato quando la lunghezza viene cambiata altrove (es. cliccando l'etichetta sul video)
  const realLength = state.calibration.realLength ?? 1
  useEffect(() => {
    setLengthText((text) => (Number(text.replace(',', '.')) === realLength ? text : String(realLength)))
  }, [realLength, state.calibration.p1])

  const set = (settings: Partial<DisplaySettings>) => dispatch({ type: 'SET_SETTINGS', settings })

  function requestDelete(o: TrackedObject) {
    if (o.trajectory.length === 0) dispatch({ type: 'REMOVE_OBJECT', id: o.id })
    else setPendingDelete(o)
  }

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (f) onFileSelected(f)
    e.target.value = ''
  }

  return (
    <div className="control-bar">
      <Group label="Video">
        <div className="control-bar__row">
          <label className="btn control-bar__file control-bar__grow">
            Carica
            <input type="file" accept="video/*" onChange={onFile} />
          </label>
          <label className="btn control-bar__file control-bar__grow" title="Su smartphone apre la fotocamera per registrare un nuovo video">
            Registra
            <input type="file" accept="video/*" capture="environment" onChange={onFile} />
          </label>
          {state.videoMeta && (
            <label className="control-bar__field" title="Correggi fps se il rilevamento automatico non è preciso">
              fps
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={240}
                value={state.videoMeta.fps}
                onChange={(e) => dispatch({ type: 'SET_FPS', fps: Number(e.target.value) || 1 })}
              />
            </label>
          )}
        </div>
      </Group>

      <Group label="Calibrazione">
        <div className="control-bar__row">
          <label className="control-bar__field" title="Clicca i due estremi dell'asta sul video, poi trascinali per correggerli">
            asta (m)
            <input
              type="text"
              inputMode="decimal"
              value={lengthText}
              onChange={(e) => {
                setLengthText(e.target.value)
                const meters = Number(e.target.value.replace(',', '.'))
                if (meters > 0) dispatch({ type: 'SET_CALIBRATION_LENGTH', meters })
              }}
            />
          </label>
          {state.calibration.scale && <span className="control-bar__readout">{state.calibration.scale.toFixed(5)} m/px</span>}
          {state.videoMeta && (
            <button
              className={state.placingAxes ? 'btn btn--primary control-bar__grow' : 'btn control-bar__grow'}
              onClick={() => dispatch({ type: 'SET_PLACING_AXES', value: true })}
              title="Clicca il centro degli assi, poi un punto per impostarne la direzione"
            >
              {state.axes.origin && state.axes.angleRef ? 'Correggi assi' : 'Imposta assi'}
            </button>
          )}
        </div>
      </Group>

      <Group label="Tracking">
        <div className="control-bar__row">
          <div className="segmented" role="radiogroup" aria-label="Modalità di tracking">
            <label className={state.trackMode === 'auto' ? 'segmented__item segmented__item--active' : 'segmented__item'}>
              <input
                type="radio"
                name="trackMode"
                checked={state.trackMode === 'auto'}
                onChange={() => dispatch({ type: 'SET_TRACK_MODE', trackMode: 'auto' })}
              />
              Automatico
            </label>
            <label className={state.trackMode === 'manual' ? 'segmented__item segmented__item--active' : 'segmented__item'}>
              <input
                type="radio"
                name="trackMode"
                checked={state.trackMode === 'manual'}
                onChange={() => dispatch({ type: 'SET_TRACK_MODE', trackMode: 'manual' })}
              />
              Manuale
            </label>
          </div>
        </div>
        {state.mode === 'tracking' && (
          <div className="control-bar__row">
            {state.trackMode === 'auto' &&
              (!state.autoRunning ? (
                <button className="btn btn--primary control-bar__grow" onClick={() => stage.current?.startAuto()}>
                  Avvia
                </button>
              ) : (
                <button className="btn control-bar__grow" onClick={() => stage.current?.stopAuto()}>
                  Ferma
                </button>
              ))}
            <button className="btn control-bar__grow" onClick={() => dispatch({ type: 'RESTART_ACTIVE_OBJECT' })} disabled={state.autoRunning}>
              Ricomincia oggetto
            </button>
          </div>
        )}
      </Group>

      {/* visibile appena c'è un video: comparire solo dopo la calibrazione faceva saltare il layout */}
      {state.videoMeta && (
        <Group label="Oggetti">
          <div className="control-bar__row">
            {state.objects.length === 0 && <span className="control-bar__readout">Completa la calibrazione per aggiungere oggetti.</span>}
            {state.objects.map((o) => {
              const active = o.id === state.activeObjectId
              return (
                <span key={o.id} className={active ? 'object-chip object-chip--active' : 'object-chip'} style={{ borderColor: o.color }}>
                  <button
                    className="object-chip__select"
                    onClick={() => dispatch({ type: 'SET_ACTIVE_OBJECT', id: o.id })}
                    disabled={state.autoRunning}
                    title="Rendi attivo questo oggetto"
                  >
                    <span className="object-chip__dot" style={{ background: o.color }} />
                    {o.label}
                  </button>
                  <button
                    className="object-chip__delete"
                    onClick={() => requestDelete(o)}
                    disabled={state.autoRunning}
                    title={`Elimina ${o.label}`}
                    aria-label={`Elimina ${o.label}`}
                  >
                    ×
                  </button>
                </span>
              )
            })}
            {(state.mode === 'tracking' || state.mode === 'select-roi') && (
              <button className="btn control-bar__add" onClick={() => dispatch({ type: 'ADD_OBJECT' })} disabled={state.autoRunning}>
                + Nuovo oggetto
              </button>
            )}
          </div>
        </Group>
      )}

      {state.videoMeta && (
        <details className="advanced">
          <summary>Impostazioni avanzate</summary>
          <div className="advanced__body">
            <fieldset className="advanced__section">
              <legend>Tracking automatico</legend>
              <Slider
                label="Ritardo tra i frame"
                value={state.stepDelayMs}
                display={`${state.stepDelayMs} ms`}
                min={30}
                max={800}
                step={10}
                hint="Pausa tra un fotogramma e il successivo: più alto = più tempo per osservare."
                onChange={(ms) => dispatch({ type: 'SET_STEP_DELAY', ms })}
              />
              <Slider
                label="Confidenza minima"
                value={state.confidenceThreshold}
                display={`${Math.round(state.confidenceThreshold * 100)}%`}
                min={0}
                max={0.95}
                step={0.05}
                hint="Sotto questa soglia il tracking si ferma e chiede di cliccare la posizione corretta."
                onChange={(value) => dispatch({ type: 'SET_CONFIDENCE_THRESHOLD', value })}
              />
              <Slider
                label="Area di ricerca"
                value={state.searchMargin}
                display={`${state.searchMargin} px`}
                min={10}
                max={200}
                step={5}
                hint="Quanto lontano cercare l'oggetto quando lo perde. Alzala per oggetti veloci."
                onChange={(searchMargin) => set({ searchMargin })}
              />
              <Toggle
                label="Sottrai lo sfondo"
                hint="Con la videocamera ferma individua l'oggetto come ciò che si muove: molto più affidabile per palline veloci. Disattivarla se la videocamera si muove."
                checked={state.useBackground}
                onChange={(useBackground) => set({ useBackground })}
              />
            </fieldset>

            <fieldset className="advanced__section" disabled={state.autoRunning}>
              <legend>Evidenzia oggetto</legend>
              <label className="advanced__select">
                <span>Canale usato dal tracker</span>
                <select value={state.trackChannel} onChange={(e) => set({ trackChannel: e.target.value as TrackChannel })}>
                  {TRACK_CHANNELS.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <small>"Saturazione" stacca una pallina colorata da uno sfondo grigio, bianco o nero.</small>
              </label>
              <Toggle
                label="Equalizza contrasto"
                hint="Distribuisce i toni dell'immagine: aiuta con video scuri o slavati."
                checked={state.equalize}
                onChange={(equalize) => set({ equalize })}
              />
              <Toggle
                label="Riduci rumore"
                hint="Leggera sfocatura che elimina la grana dei video con poca luce."
                checked={state.denoise}
                onChange={(denoise) => set({ denoise })}
              />
              <Toggle
                label="Mostra ciò che vede il tracker"
                hint="Anteprima in bianco e nero dell'immagine elaborata: utile per scegliere le opzioni sopra."
                checked={state.trackerPreview}
                onChange={(trackerPreview) => set({ trackerPreview })}
              />
              <Slider
                label="Luminosità"
                value={state.brightness}
                display={`${Math.round(state.brightness * 100)}%`}
                min={0.3}
                max={2}
                step={0.05}
                hint="Vale anche per il tracker."
                onChange={(brightness) => set({ brightness })}
              />
              <Slider
                label="Contrasto"
                value={state.contrast}
                display={`${Math.round(state.contrast * 100)}%`}
                min={0.3}
                max={3}
                step={0.05}
                hint="Vale anche per il tracker."
                onChange={(contrast) => set({ contrast })}
              />
              <Slider
                label="Saturazione colori"
                value={state.saturation}
                display={`${Math.round(state.saturation * 100)}%`}
                min={0}
                max={3}
                step={0.05}
                hint="Colori più accesi rendono l'oggetto più riconoscibile, soprattutto col canale Saturazione."
                onChange={(saturation) => set({ saturation })}
              />
            </fieldset>

            <fieldset className="advanced__section">
              <legend>Visualizzazione</legend>
              <label className="advanced__select">
                <span>Velocità di riproduzione</span>
                <select value={state.playbackRate} onChange={(e) => set({ playbackRate: Number(e.target.value) })}>
                  {[0.1, 0.25, 0.5, 0.75, 1, 1.5, 2].map((r) => (
                    <option key={r} value={r}>
                      {r === 1 ? 'Normale (1×)' : `${String(r).replace('.', ',')}×`}
                    </option>
                  ))}
                </select>
                <small>Rallentatore per osservare moti veloci col tasto Play.</small>
              </label>
              <Slider
                label="Oscura sfondo"
                value={state.dimBackground}
                display={`${Math.round(state.dimBackground * 100)}%`}
                min={0}
                max={0.9}
                step={0.05}
                hint="Scurisce tutto tranne i riquadri degli oggetti. Solo visivo, non cambia il tracking."
                onChange={(dimBackground) => set({ dimBackground })}
              />
              <Slider
                label="Lunghezza scia"
                value={state.trailLength}
                display={`${state.trailLength} punti`}
                min={0}
                max={200}
                step={1}
                hint="Quanti punti precedenti restano visibili sul video prima di sparire."
                onChange={(trailLength) => set({ trailLength })}
              />
              <Slider
                label="Dimensione marker"
                value={state.markerScale}
                display={`${Math.round(state.markerScale * 100)}%`}
                min={0.5}
                max={3}
                step={0.1}
                hint="Grandezza di croci, punti e scritte sul video."
                onChange={(markerScale) => set({ markerScale })}
              />
              <Toggle
                label="Modalità halo"
                hint="Contorno scuro attorno ai marker, visibili su ogni sfondo."
                checked={state.haloMode}
                onChange={(value) => dispatch({ type: 'SET_HALO_MODE', value })}
              />
              <Toggle
                label="Numeri dei frame"
                hint="Mostra il numero del fotogramma accanto a ogni punto."
                checked={state.showFrameNumbers}
                onChange={(showFrameNumbers) => set({ showFrameNumbers })}
              />
            </fieldset>
          </div>
          <div className="advanced__footer">
            <button className="btn" onClick={() => dispatch({ type: 'RESET_ADVANCED' })} disabled={state.autoRunning}>
              Ripristina predefiniti
            </button>
          </div>
        </details>
      )}

      {pendingDelete && (
        <ConfirmDialog
          title={`Eliminare ${pendingDelete.label}?`}
          confirmLabel="Elimina"
          danger
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            dispatch({ type: 'REMOVE_OBJECT', id: pendingDelete.id })
            setPendingDelete(null)
          }}
        >
          Verranno eliminati anche i suoi {pendingDelete.trajectory.length} punti tracciati. L'operazione non si può annullare.
        </ConfirmDialog>
      )}
    </div>
  )
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="control-bar__group">
      <span className="control-bar__label">{label}</span>
      {children}
    </section>
  )
}

function Slider(props: {
  label: string
  value: number
  display: string
  min: number
  max: number
  step: number
  hint: string
  onChange: (v: number) => void
}) {
  return (
    <label className="advanced__slider">
      <span className="advanced__slider-head">
        <span>{props.label}</span>
        <output>{props.display}</output>
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      <small>{props.hint}</small>
    </label>
  )
}

function Toggle(props: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="advanced__toggle">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      <span>
        {props.label}
        <small>{props.hint}</small>
      </span>
    </label>
  )
}
