export type FitType = 'linear' | 'quadratic' | 'cubic' | 'exponential' | 'sinusoidal' | 'damped-sinusoidal'

export interface FitResult {
  type: FitType
  label: string
  equation: string
  r2: number
  predict: (x: number) => number
}

/** Risolve il sistema lineare A·x = b con eliminazione di Gauss e pivot parziale. */
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length
  const M = A.map((row, i) => [...row, b[i]])

  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r
    }
    ;[M[col], M[pivot]] = [M[pivot], M[col]]
    if (Math.abs(M[col][col]) < 1e-12) continue

    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const factor = M[r][col] / M[col][col]
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c]
    }
  }

  return M.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 0 : row[n] / row[i]))
}

/** Regressione polinomiale ai minimi quadrati: y = c0 + c1*x + ... + cn*x^n. */
function fitPolynomialCoeffs(points: { x: number; y: number }[], degree: number): number[] {
  const n = degree + 1
  const A: number[][] = Array.from({ length: n }, () => new Array(n).fill(0))
  const b: number[] = new Array(n).fill(0)

  for (const p of points) {
    const powers: number[] = [1]
    for (let k = 1; k <= 2 * degree; k++) powers.push(powers[k - 1] * p.x)
    for (let i = 0; i < n; i++) {
      b[i] += powers[i] * p.y
      for (let j = 0; j < n; j++) A[i][j] += powers[i + j]
    }
  }

  return solveLinearSystem(A, b)
}

function computeR2(points: { x: number; y: number }[], predict: (x: number) => number): number {
  const meanY = points.reduce((s, p) => s + p.y, 0) / points.length
  let ssRes = 0
  let ssTot = 0
  for (const p of points) {
    const pred = predict(p.x)
    ssRes += (p.y - pred) ** 2
    ssTot += (p.y - meanY) ** 2
  }
  return ssTot === 0 ? 1 : Math.max(0, 1 - ssRes / ssTot)
}

function fmt(n: number): string {
  if (!isFinite(n)) return '0'
  const abs = Math.abs(n)
  if (abs !== 0 && (abs < 1e-3 || abs >= 1e5)) return n.toExponential(3)
  return n.toFixed(4).replace(/\.?0+$/, '') || '0'
}

function polyEquation(coeffs: number[]): string {
  const terms = coeffs
    .map((c, i) => {
      if (i === 0) return fmt(c)
      if (i === 1) return `${fmt(c)}·x`
      return `${fmt(c)}·x^${i}`
    })
    .reverse()
  return `y = ${terms.join(' + ').replace(/\+ -/g, '- ')}`
}

function fitPolynomial(points: { x: number; y: number }[], degree: number, type: FitType, label: string): FitResult | null {
  if (points.length < degree + 1) return null
  const coeffs = fitPolynomialCoeffs(points, degree)
  const predict = (x: number) => coeffs.reduce((sum, c, i) => sum + c * x ** i, 0)
  return { type, label, equation: polyEquation(coeffs), r2: computeR2(points, predict), predict }
}

function fitExponential(points: { x: number; y: number }[]): FitResult | null {
  const positive = points.filter((p) => p.y > 0)
  if (positive.length < 2) return null
  const logPoints = positive.map((p) => ({ x: p.x, y: Math.log(p.y) }))
  const [lnA, b] = fitPolynomialCoeffs(logPoints, 1)
  const a = Math.exp(lnA)
  const predict = (x: number) => a * Math.exp(b * x)
  return { type: 'exponential', label: 'Esponenziale', equation: `y = ${fmt(a)}·e^(${fmt(b)}·x)`, r2: computeR2(points, predict), predict }
}

/** Fit sinusoidale y = A·sin(ω·x + φ) + c stimato tramite trasformata: linearizza
 * A·sin(ωx+φ) = A·cos(φ)·sin(ωx) + A·sin(φ)·cos(ωx), scegliendo ω dalla FFT approssimata
 * col periodo dominante (dalla durata totale dei dati) per restare semplice e robusto. */
function fitSinusoidal(points: { x: number; y: number }[]): FitResult | null {
  if (points.length < 4) return null
  const xs = points.map((p) => p.x)
  const span = Math.max(...xs) - Math.min(...xs)
  if (span <= 0) return null

  let best: FitResult | null = null
  const candidateCount = 40
  for (let k = 1; k <= candidateCount; k++) {
    const omega = (2 * Math.PI * k) / (2 * span)
    const n = points.length
    let sSin = 0,
      sCos = 0,
      sSinSin = 0,
      sCosCos = 0,
      sSinCos = 0,
      sYSin = 0,
      sYCos = 0,
      sY = 0
    for (const p of points) {
      const s = Math.sin(omega * p.x)
      const c = Math.cos(omega * p.x)
      sSin += s
      sCos += c
      sSinSin += s * s
      sCosCos += c * c
      sSinCos += s * c
      sYSin += p.y * s
      sYCos += p.y * c
      sY += p.y
    }
    const A3: number[][] = [
      [sSinSin, sSinCos, sSin],
      [sSinCos, sCosCos, sCos],
      [sSin, sCos, n],
    ]
    const b3 = [sYSin, sYCos, sY]
    const [p1, p2, c] = solveLinearSystem(A3, b3)
    const amp = Math.hypot(p1, p2)
    const phase = Math.atan2(p2, p1)
    const predict = (x: number) => amp * Math.sin(omega * x + phase) + c
    const r2 = computeR2(points, predict)
    if (!best || r2 > best.r2) {
      best = {
        type: 'sinusoidal',
        label: 'Sinusoidale',
        equation: `y = ${fmt(amp)}·sin(${fmt(omega)}·x + ${fmt(phase)}) + ${fmt(c)}`,
        r2,
        predict,
      }
    }
  }
  return best
}

/** Fit sinusoidale smorzato y = A·e^(-λx)·sin(ω·x + φ) + c. Non lineare in ω e λ insieme, ma per
 * ogni coppia (ω,λ) fissata il problema è di nuovo lineare nelle basi e^(-λx)sin(ωx), e^(-λx)cos(ωx)
 * e 1 (stesso trucco del fit sinusoidale semplice): si esplora una griglia di (ω,λ) e si tiene la
 * combinazione con l'R² migliore. */
function fitDampedSinusoidal(points: { x: number; y: number }[]): FitResult | null {
  if (points.length < 5) return null
  const xs = points.map((p) => p.x)
  const span = Math.max(...xs) - Math.min(...xs)
  if (span <= 0) return null

  let best: FitResult | null = null
  const omegaCandidates = 30
  const lambdaCandidates = 15
  const maxLambda = 6 / span

  for (let k = 1; k <= omegaCandidates; k++) {
    const omega = (2 * Math.PI * k) / (2 * span)
    for (let j = 0; j <= lambdaCandidates; j++) {
      const lambda = (maxLambda * j) / lambdaCandidates
      let sSS = 0,
        sCC = 0,
        sSC = 0,
        sS = 0,
        sC = 0,
        sYS = 0,
        sYC = 0,
        sY = 0,
        n = points.length
      for (const p of points) {
        const decay = Math.exp(-lambda * p.x)
        const s = decay * Math.sin(omega * p.x)
        const c = decay * Math.cos(omega * p.x)
        sSS += s * s
        sCC += c * c
        sSC += s * c
        sS += s
        sC += c
        sYS += p.y * s
        sYC += p.y * c
        sY += p.y
      }
      const A3: number[][] = [
        [sSS, sSC, sS],
        [sSC, sCC, sC],
        [sS, sC, n],
      ]
      const b3 = [sYS, sYC, sY]
      const [a1, a2, c] = solveLinearSystem(A3, b3)
      const amp = Math.hypot(a1, a2)
      const phase = Math.atan2(a2, a1)
      const predict = (x: number) => amp * Math.exp(-lambda * x) * Math.sin(omega * x + phase) + c
      const r2 = computeR2(points, predict)
      if (!best || r2 > best.r2) {
        best = {
          type: 'damped-sinusoidal',
          label: 'Sinusoidale smorzata',
          equation: `y = ${fmt(amp)}·e^(-${fmt(lambda)}·x)·sin(${fmt(omega)}·x + ${fmt(phase)}) + ${fmt(c)}`,
          r2,
          predict,
        }
      }
    }
  }
  return best
}

export function computeFit(type: FitType, points: { x: number; y: number }[]): FitResult | null {
  switch (type) {
    case 'linear':
      return fitPolynomial(points, 1, 'linear', 'Lineare')
    case 'quadratic':
      return fitPolynomial(points, 2, 'quadratic', 'Quadratica')
    case 'cubic':
      return fitPolynomial(points, 3, 'cubic', 'Cubica')
    case 'exponential':
      return fitExponential(points)
    case 'sinusoidal':
      return fitSinusoidal(points)
    case 'damped-sinusoidal':
      return fitDampedSinusoidal(points)
    default:
      return null
  }
}

export const FIT_TYPES: { type: FitType; label: string }[] = [
  { type: 'linear', label: 'Lineare' },
  { type: 'quadratic', label: 'Quadratica' },
  { type: 'cubic', label: 'Cubica' },
  { type: 'exponential', label: 'Esponenziale' },
  { type: 'sinusoidal', label: 'Sinusoidale' },
  { type: 'damped-sinusoidal', label: 'Sinusoidale smorzata' },
]
