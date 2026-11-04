import type { ObjectSeries } from '../types'
import { REPORT_CHART_HEIGHT, REPORT_CHART_WIDTH } from './reportCharts'
import { varLabel, type VarKey } from './variables'

/** Struttura e stile seguono il modello "Relazione di fisica" della scuola: Titolo, Sottotitolo,
 * Autori, Scopo, Strumenti, Schema dell'apparato, (nuova pagina) Procedura sperimentale con
 * Parte I - Raccolta dati e Parte II - Analisi dati, Conclusioni. Le indicazioni da completare
 * sono tra parentesi quadre in corsivo, come nel modello. */

export interface ReportFigure {
  title: string // didascalia, es. "y in funzione di t"
  png: Uint8Array
  note?: string // testo sotto la didascalia (es. risultato del fit)
}

export interface ReportInput {
  title: string
  subtitle: string
  authors: string
  meta: {
    fps: number
    duration: number
    width: number
    height: number
    rodLength: number
    scale: number
    customAxes: boolean
  }
  series: ObjectSeries[]
  /** Fotogramma del video con traccia e asta, usato come schema dell'apparato. */
  apparatus: { png: Uint8Array; width: number; height: number } | null
  figures: ReportFigure[]
  tableColumns: VarKey[] // vuoto = nessuna tabella
}

const FONT = 'Times New Roman'
const TEXT_WIDTH_TWIP = 9026 // larghezza utile di una pagina A4 con margini da 2,54 cm
const MAX_IMG_WIDTH = 600 // px a 96 dpi (~16 cm)

/** Numero all'italiana (virgola decimale), '—' se non disponibile. */
function num(v: number | null | undefined, digits: number): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  const s = v.toFixed(digits).replace('.', ',')
  return /^-0,0*$/.test(s) ? s.slice(1) : s
}

/** Anno scolastico corrente, es. "2026-2027" (da settembre si passa al nuovo anno). */
export function schoolYear(d = new Date()): string {
  const y = d.getFullYear()
  return d.getMonth() >= 8 ? `${y}-${y + 1}` : `${y - 1}-${y}`
}

/** Costruisce la relazione .docx. La libreria docx (~300 kB) viene caricata solo qui, al primo uso. */
export async function buildReportDocx(input: ReportInput): Promise<Blob> {
  const { AlignmentType, BorderStyle, Document, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } =
    await import('docx')

  type Block = InstanceType<typeof Paragraph> | InstanceType<typeof Table>
  const children: Block[] = []

  const h1 = (text: string, pageBreakBefore = false) =>
    new Paragraph({ text, heading: HeadingLevel.HEADING_1, keepNext: true, pageBreakBefore })
  const h2 = (text: string) => new Paragraph({ text, heading: HeadingLevel.HEADING_2, keepNext: true })
  const body = (text: string) => new Paragraph({ children: [new TextRun(text)], spacing: { after: 120 } })
  /** Indicazione da completare, come nel modello: [tra parentesi quadre], corsivo, più piccola. */
  const hint = (text: string, after = 240) =>
    new Paragraph({ children: [new TextRun({ text: `[${text}]`, italics: true, size: 20 })], spacing: { after } })
  const caption = (label: string, text: string) =>
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 80, after: 280 },
      children: [new TextRun({ text: `${label}: ${text}`, italics: true, size: 20 })],
    })

  // --- frontespizio
  const m = input.meta
  children.push(new Paragraph({ text: input.title.trim() || 'Titolo', heading: HeadingLevel.TITLE }))
  children.push(
    new Paragraph({
      children: [new TextRun({ text: input.subtitle.trim() || 'Sottotitolo', color: '666666', size: 26 })],
      spacing: { after: 960 },
    }),
  )
  children.push(new Paragraph({ children: [new TextRun(`Autori: ${input.authors.trim()}`)], spacing: { after: 960 } }))

  // --- scopo
  children.push(h1('Scopo dell’esperienza'))
  children.push(hint('Scrivere qui lo scopo dell’esperienza'))

  // --- strumenti (quelli noti compilati in automatico, più una riga da completare)
  children.push(h1('Strumenti'))
  const tools = [
    `Videocamera/smartphone su supporto fisso (${num(m.fps, 0)} fotogrammi al secondo, risoluzione ${m.width}×${m.height} px)`,
    `Riferimento di lunghezza nota: ${num(m.rodLength, 3)} m`,
    'Software di analisi video Trakker',
  ]
  for (const t of tools) children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(t)] }))
  children.push(
    new Paragraph({ bullet: { level: 0 }, spacing: { after: 240 }, children: [new TextRun({ text: '[Scrivere gli altri strumenti utilizzati]', italics: true, size: 20 })] }),
  )

  // --- schema dell'apparato: fotogramma del video (se scelto) + spazio per il disegno
  children.push(h1('Schema dell’apparato'))
  children.push(hint('Rappresentare lo schema dell’apparato tramite un disegno o un’immagine', input.apparatus ? 120 : 240))
  if (input.apparatus) {
    // abbastanza piccolo da stare nella prima pagina sotto al titolo della sezione, come nel
    // modello (la pagina successiva inizia con la procedura): max ~11 cm × 5,7 cm
    const a = input.apparatus
    const maxW = 420
    const maxH = 215
    const k = Math.min(maxW / a.width, maxH / a.height)
    const w = Math.round(a.width * k)
    const h = Math.round(a.height * k)
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        keepNext: true,
        children: [new ImageRun({ type: 'png', data: a.png, transformation: { width: w, height: h }, altText: { name: 'Fotogramma', description: 'Fotogramma del video', title: 'Fotogramma' } })],
      }),
    )
    children.push(caption('Figura 1', 'fotogramma del video con l’asta di riferimento e la traiettoria tracciata'))
  }

  // --- procedura (nuova pagina, come nel modello)
  children.push(h1('Procedura sperimentale', true))
  children.push(hint('Scrivere qui la procedura dell’esperienza', 120))
  children.push(
    body(
      `Il moto è stato ripreso con la videocamera ferma, perpendicolare al piano del moto, e il video (durata ${num(m.duration, 2)} s) ` +
        'è stato analizzato con Trakker, registrando la posizione dell’oggetto fotogramma per fotogramma.',
    ),
  )
  children.push(
    body(
      `Le distanze sono state calibrate sul riferimento di ${num(m.rodLength, 3)} m presente nell’inquadratura (scala: ${num(m.scale * 1000, 4)} mm/px). ` +
        (m.customAxes
          ? 'Il sistema di riferimento (origine e orientamento degli assi) è stato fissato manualmente sul video. '
          : 'L’origine del sistema di riferimento coincide con il primo punto tracciato e l’asse y è orientato verso l’alto. ') +
        'Velocità e accelerazioni sono state calcolate dalle posizioni con il metodo delle differenze centrali.',
    ),
  )

  // --- parte I: raccolta dati
  children.push(h2('Parte I - Raccolta dati'))
  children.push(hint('Descrivere i dati raccolti', 120))
  children.push(
    body(`Oggetti tracciati: ${input.series.map((o) => `${o.label} (${o.rows.length} punti, massa ${num(o.mass, 3)} kg)`).join('; ')}.`),
  )
  if (input.tableColumns.length > 0) {
    const border = { style: BorderStyle.SINGLE, size: 6, color: '000000' }
    const borders = { top: border, bottom: border, left: border, right: border }
    // tabella centrata, larga quanto serve (come nel modello), senza superare la pagina
    const colWidth = Math.min(1400, Math.floor(TEXT_WIDTH_TWIP / input.tableColumns.length))
    const cell = (text: string, header = false) =>
      new TableCell({
        borders,
        width: { size: colWidth, type: WidthType.DXA },
        margins: { top: 40, bottom: 40, left: 80, right: 80 },
        children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text, bold: header, size: 20 })] })],
      })
    input.series.forEach((o, i) => {
      children.push(
        new Table({
          alignment: AlignmentType.CENTER,
          width: { size: colWidth * input.tableColumns.length, type: WidthType.DXA },
          columnWidths: input.tableColumns.map(() => colWidth),
          rows: [
            new TableRow({ tableHeader: true, children: input.tableColumns.map((k) => cell(varLabel(k), true)) }),
            ...o.rows.map((r) => new TableRow({ cantSplit: true, children: input.tableColumns.map((k) => cell(num(r[k], k === 't' ? 3 : 4))) })),
          ],
        }),
      )
      children.push(caption(`Tabella ${i + 1}`, `dati misurati per ${o.label}`))
    })
  }

  // --- parte II: analisi dati
  children.push(h2('Parte II - Analisi Dati'))
  children.push(hint('Analizzare i dati descrivendone le caratteristiche e commentare i grafici'))
  const imgWidth = MAX_IMG_WIDTH * 0.85
  const imgHeight = Math.round((imgWidth * REPORT_CHART_HEIGHT) / REPORT_CHART_WIDTH)
  input.figures.forEach((f, i) => {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        keepNext: true,
        spacing: { before: 120 },
        children: [new ImageRun({ type: 'png', data: f.png, transformation: { width: imgWidth, height: imgHeight }, altText: { name: f.title, description: f.title, title: f.title } })],
      }),
    )
    if (f.note) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          keepNext: true,
          spacing: { before: 80 },
          children: [new TextRun({ text: `Grafico ${i + 1}: ${f.title}`, italics: true, size: 20 })],
        }),
      )
      children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 280 }, children: [new TextRun({ text: f.note, size: 20 })] }))
    } else {
      children.push(caption(`Grafico ${i + 1}`, f.title))
    }
  })

  // --- conclusioni
  children.push(h1('Conclusioni'))
  children.push(hint('Descrivere brevemente le conclusioni dell’esperienza'))

  const black = '000000'
  const doc = new Document({
    creator: input.authors.trim() || 'Trakker',
    title: input.title,
    styles: {
      default: {
        document: { run: { font: FONT, size: 22 } },
        title: { run: { font: FONT, size: 52, bold: true, color: black }, paragraph: { spacing: { before: 600, after: 40 } } },
        heading1: { run: { font: FONT, size: 32, bold: true, color: black }, paragraph: { spacing: { before: 360, after: 40 } } },
        heading2: { run: { font: FONT, size: 26, bold: true, color: black }, paragraph: { spacing: { before: 360, after: 120 } } },
      },
    },
    sections: [{ properties: {}, children }],
  })
  return Packer.toBlob(doc)
}
