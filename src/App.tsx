import { useEffect, useRef, useState } from 'react'
import { TrackerProvider } from './state/TrackerContext'
import { VideoStage, type VideoStageHandle } from './components/VideoStage'
import { Toolbar } from './components/Toolbar'
import { DataTable } from './components/DataTable'
import { Graphs } from './components/Graphs'
import { MainGraph } from './components/MainGraph'
import { IconMoon, IconSun } from './components/icons'
import './App.css'

type Theme = 'light' | 'dark'

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem('trakker-theme') as Theme | null) ?? 'light')

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    localStorage.setItem('trakker-theme', theme)
  }, [theme])

  return [theme, () => setTheme((t) => (t === 'light' ? 'dark' : 'light'))]
}

function Workspace() {
  const [file, setFile] = useState<File | null>(null)
  const stageRef = useRef<VideoStageHandle>(null)
  const [theme, toggleTheme] = useTheme()

  return (
    <div className="app">
      <header className="app__header">
        <div>
          <h1>Trakker</h1>
          <p>Analisi video: traccia un oggetto, ottieni traiettoria e grandezze cinematiche.</p>
        </div>
        <button className="btn btn--icon theme-toggle" onClick={toggleTheme} title="Cambia tema">
          {theme === 'light' ? <IconMoon /> : <IconSun />}
        </button>
      </header>

      <Toolbar onFileSelected={setFile} stage={stageRef} />

      <main className="app__main">
        <VideoStage ref={stageRef} file={file} />
        {/* lo slot prende l'altezza del video; il grafico la riempie senza mai allungarla */}
        <div className="app__graph-slot">
          <MainGraph />
        </div>
      </main>

      <section className="app__section">
        <Graphs />
      </section>

      <section className="app__section">
        <DataTable />
      </section>
    </div>
  )
}

export default function App() {
  return (
    <TrackerProvider>
      <Workspace />
    </TrackerProvider>
  )
}
