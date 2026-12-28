import { between, mix } from "./easing"

const period = 11
const firstStrike = 3.6
// A flash is bright twice in a row. Its strength at some seconds after it began.
const pulse = [
  [0, 0],
  [0.1, 1],
  [0.3, 0.25],
  [0.45, 0.8],
  [1, 0],
] as const

/** How bright the lightning is at a moment, and which strike it is, counted from 0. */
export function lightningAt(seconds: number): { strength: number; strike: number } {
  const strike = Math.floor(seconds / period)
  const age = seconds - strike * period - firstStrike
  const next = pulse.findIndex(([time]) => time > age)
  if (next < 1) return { strength: 0, strike }
  const [[from, before], [to, after]] = [pulse[next - 1], pulse[next]]
  return { strength: mix(before, after, between(age, from, to)), strike }
}

type Point = [x: number, y: number]
/** A bend, with its distance from the start as a share of the whole length. */
type Bend = [x: number, down: number]

// Each bolt has a few uneven bends and two branches of different lengths.
const bolts: { main: Bend[]; branches: [Bend[], Bend[]] }[] = [
  {
    main: [
      [0, 0],
      [-10, 0.18],
      [-2, 0.29],
      [-17, 0.5],
      [-6, 0.58],
      [-15, 0.8],
      [-9, 0.87],
      [-16, 1],
    ],
    branches: [
      [
        [-2, 0.29],
        [13, 0.39],
        [13, 0.46],
        [29, 0.57],
        [31, 0.66],
      ],
      [
        [-17, 0.5],
        [-27, 0.56],
        [-28, 0.62],
        [-35, 0.66],
      ],
    ],
  },
  {
    main: [
      [0, 0],
      [9, 0.2],
      [1, 0.3],
      [13, 0.52],
      [3, 0.6],
      [10, 0.82],
      [4, 0.88],
      [12, 1],
    ],
    branches: [
      [
        [1, 0.3],
        [-13, 0.4],
        [-13, 0.48],
        [-28, 0.58],
        [-30, 0.68],
      ],
      [
        [13, 0.52],
        [23, 0.58],
        [24, 0.64],
        [32, 0.69],
      ],
    ],
  },
  {
    main: [
      [0, 0],
      [-6, 0.15],
      [5, 0.27],
      [-4, 0.45],
      [-19, 0.6],
      [-10, 0.67],
      [-21, 0.86],
      [-17, 1],
    ],
    branches: [
      [
        [5, 0.27],
        [17, 0.35],
        [19, 0.44],
        [32, 0.53],
        [33, 0.6],
      ],
      [
        [-10, 0.67],
        [2, 0.74],
        [3, 0.8],
        [11, 0.85],
      ],
    ],
  },
  {
    main: [
      [0, 0],
      [12, 0.17],
      [4, 0.26],
      [9, 0.44],
      [-5, 0.56],
      [6, 0.65],
      [-2, 0.86],
      [5, 1],
    ],
    branches: [
      [
        [9, 0.44],
        [22, 0.52],
        [23, 0.59],
        [37, 0.68],
        [38, 0.75],
      ],
      [
        [-5, 0.56],
        [-16, 0.61],
        [-17, 0.68],
        [-26, 0.73],
      ],
    ],
  },
]

/** The points of a line whose corners are slightly round. */
function rounded(bends: Bend[], length: number): Point[] {
  const points = bends.map(([x, down]): Point => [x, down * length])
  const line = [points[0]]
  for (let index = 1; index < points.length - 1; index++) {
    const corner = points[index]
    const towards = ([x, y]: Point): Point => {
      const distance = Math.hypot(x - corner[0], y - corner[1])
      const part = Math.min(0.45, 2.5 / distance)
      return [mix(corner[0], x, part), mix(corner[1], y, part)]
    }
    const from = towards(points[index - 1])
    const to = towards(points[index + 1])
    for (let step = 0; step <= 5; step++) {
      const along = step / 5
      const bend = (axis: 0 | 1) =>
        mix(mix(from[axis], corner[axis], along), mix(corner[axis], to[axis], along), along)
      line.push([bend(0), bend(1)])
    }
  }
  return [...line, points.at(-1)!]
}

/** The outline of a line that gets thinner towards its end, as an SVG path. */
function ribbon(line: Point[], from: number, to: number) {
  const distances = [0]
  line.slice(1).forEach(([x, y], index) => {
    const [beforeX, beforeY] = line[index]
    distances.push(distances[index] + Math.hypot(x - beforeX, y - beforeY))
  })
  const side = (sign: number) =>
    line.map(([x, y], index) => {
      const before = line[Math.max(index - 1, 0)]
      const after = line[Math.min(index + 1, line.length - 1)]
      const across = Math.hypot(after[0] - before[0], after[1] - before[1]) || 1
      const width = (mix(from, to, distances[index] / distances.at(-1)!) / 2) * sign
      const offsetX = (-(after[1] - before[1]) / across) * width
      const offsetY = ((after[0] - before[0]) / across) * width
      return `${(x + offsetX).toFixed(2)} ${(y + offsetY).toFixed(2)}`
    })
  return `M${side(1).join("L")}L${side(-1).reverse().join("L")}Z`
}

/** The outlines of the bolt of a strike, which starts at 0, 0 and is `length` pixels high. */
export function boltOutlines(strike: number, length: number) {
  const { main, branches } = bolts[strike % bolts.length]
  const [long, short] = branches
  return {
    main: ribbon(rounded(main, length), 3.6, 1),
    branches: [ribbon(rounded(long, length), 1.7, 0.4), ribbon(rounded(short, length), 1.4, 0.4)],
  }
}
