// Experimental "tap a hold" highlighter for the composer. Pure pixel work on
// a downscaled copy of the photo: the tapped colour is sampled, every pixel
// of a similar colour (hue/saturation/value distance) is kept, specks are
// removed, the kept regions get a soft halo, and everything else is dimmed.
// Per-gym palettes are irrelevant because the reference colour always comes
// from the hold the user actually tapped.

export const WORK_WIDTH = 720
export const DEFAULT_TOLERANCE = 1

function rgbToHsv(r, g, b) {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min
  let hue = 0
  if (delta !== 0) {
    if (max === r) hue = ((g - b) / delta) % 6
    else if (max === g) hue = (b - r) / delta + 2
    else hue = (r - g) / delta + 4
    hue = (hue * 60 + 360) % 360
  }
  return [hue, max === 0 ? 0 : delta / max, max / 255]
}

// Downscale the image to the working width and return pixels as HSV planes.
export function analyse(image) {
  const scale = Math.min(1, WORK_WIDTH / image.naturalWidth)
  const width = Math.round(image.naturalWidth * scale)
  const height = Math.round(image.naturalHeight * scale)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context.drawImage(image, 0, 0, width, height)
  const { data } = context.getImageData(0, 0, width, height)
  const hue = new Float32Array(width * height)
  const sat = new Float32Array(width * height)
  const val = new Float32Array(width * height)
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const [h, s, v] = rgbToHsv(data[i], data[i + 1], data[i + 2])
    hue[p] = h
    sat[p] = s
    val[p] = v
  }
  return { width, height, hue, sat, val }
}

// Median colour of a small window around a point given in image-fraction
// coordinates (0..1), so callers need not know the working size.
export function sampleAt(analysis, fx, fy) {
  const { width, height, hue, sat, val } = analysis
  const cx = Math.round(fx * (width - 1))
  const cy = Math.round(fy * (height - 1))
  const hues = []
  const sats = []
  const vals = []
  for (let y = Math.max(0, cy - 3); y <= Math.min(height - 1, cy + 3); y++) {
    for (let x = Math.max(0, cx - 3); x <= Math.min(width - 1, cx + 3); x++) {
      const p = y * width + x
      hues.push(hue[p])
      sats.push(sat[p])
      vals.push(val[p])
    }
  }
  const median = (list) => list.sort((a, b) => a - b)[list.length >> 1]
  const sample = { hue: median(hues), sat: median(sats), val: median(vals) }
  sample.chromatic = sample.sat > 0.24 && sample.val > 0.2
  return sample
}

// Two match strengths per pixel. "Core" is a confident match on hue and
// saturation; "lenient" tolerates the darker, less saturated look of a hold's
// shaded faces and is only accepted when connected to a core (hysteresis),
// so shadows on a hold are kept while the wall is not. Brightness is almost
// ignored on purpose: a hold at a different angle is the same colour, darker.
function strength(sample, h, s, v, tolerance) {
  if (sample.chromatic) {
    if (v < 0.07) return 0
    let dh = Math.abs(h - sample.hue)
    if (dh > 180) dh = 360 - dh
    // Plastic holds and painted volumes of one route differ by ~15-20° of hue
    // and a lot of saturation (measured: 48°/0.96 vs 31°/0.50 on one yellow
    // route), so the core has to be this wide; the next colour over (orange
    // vs yellow, blue vs purple) sits 25-30° away.
    const satFloor = Math.min(0.25, sample.sat * 0.35)
    if (dh < 17 * tolerance && s > Math.max(satFloor, 0.2) && v > 0.12) return 2
    if (dh < 27 * tolerance && s > 0.12) return 1
    return 0
  }
  // White / black / grey holds: little chroma, match on brightness only.
  if (s > 0.3) return 0
  const dv = Math.abs(v - sample.val)
  if (dv < 0.12 * tolerance && s < 0.2) return 2
  if (dv < 0.3 * tolerance) return 1
  return 0
}

// Keep lenient pixels only where they connect (8-neighbour flood) to a core.
function hysteresis(levels, width, height) {
  const out = new Uint8Array(levels.length)
  const stack = []
  for (let p = 0; p < levels.length; p++) {
    if (levels[p] === 2) {
      out[p] = 255
      stack.push(p)
    }
  }
  while (stack.length) {
    const p = stack.pop()
    const x = p % width
    const y = (p - x) / width
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy
      if (ny < 0 || ny >= height) continue
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx
        if (nx < 0 || nx >= width) continue
        const q = ny * width + nx
        if (levels[q] && !out[q]) {
          out[q] = 255
          stack.push(q)
        }
      }
    }
  }
  return out
}

// 3x3 erosion/dilation as two separable passes over a 0/255 byte mask.
function morph(mask, width, height, radius, keepMax) {
  const pick = keepMax ? Math.max : Math.min
  const tmp = new Uint8Array(mask.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = mask[y * width + x]
      for (let k = 1; k <= radius; k++) {
        if (x - k >= 0) acc = pick(acc, mask[y * width + x - k])
        if (x + k < width) acc = pick(acc, mask[y * width + x + k])
      }
      tmp[y * width + x] = acc
    }
  }
  const out = new Uint8Array(mask.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = tmp[y * width + x]
      for (let k = 1; k <= radius; k++) {
        if (y - k >= 0) acc = pick(acc, tmp[(y - k) * width + x])
        if (y + k < height) acc = pick(acc, tmp[(y + k) * width + x])
      }
      out[y * width + x] = acc
    }
  }
  return out
}

// Returns a canvas (working size) whose alpha is the soft "keep" mask.
export function buildMaskCanvas(analysis, samples, tolerance = DEFAULT_TOLERANCE) {
  const { width, height, hue, sat, val } = analysis
  const levels = new Uint8Array(width * height)
  for (let p = 0; p < levels.length; p++) {
    let best = 0
    for (const sample of samples) {
      const level = strength(sample, hue[p], sat[p], val[p], tolerance)
      if (level > best) best = level
      if (best === 2) break
    }
    levels[p] = best
  }
  let mask = hysteresis(levels, width, height)
  mask = morph(mask, width, height, 1, false) // erode: drop specks
  mask = morph(mask, width, height, 1, true) // dilate back
  mask = morph(mask, width, height, 4, true) // halo around each hold
  const raw = document.createElement('canvas')
  raw.width = width
  raw.height = height
  const rawContext = raw.getContext('2d')
  const imageData = rawContext.createImageData(width, height)
  for (let p = 0, i = 3; p < mask.length; p++, i += 4) imageData.data[i] = mask[p]
  rawContext.putImageData(imageData, 0, 0)
  // Feather: a wide blur turns the square-ish dilation into a soft, round edge.
  const soft = document.createElement('canvas')
  soft.width = width
  soft.height = height
  const softContext = soft.getContext('2d')
  softContext.filter = 'blur(5px)'
  softContext.drawImage(raw, 0, 0)
  return soft
}
