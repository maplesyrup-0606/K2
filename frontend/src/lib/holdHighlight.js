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
  return { width, height, hue, sat, val, backgrounds: findBackgrounds(hue, sat, val) }
}

// The wall (and usually the mats) are the biggest colour clusters in a climbing
// photo. A coarse hue/saturation/value histogram finds them; each cluster is
// summarised by its circular-mean hue, mean saturation and mean value so the
// matcher can refuse wall-coloured pixels outright.
const HUE_BINS = 24
const SAT_BINS = 8
const VAL_BINS = 8

function findBackgrounds(hue, sat, val) {
  const counts = new Uint32Array(HUE_BINS * SAT_BINS * VAL_BINS)
  const binOf = (p) => {
    const hb = Math.min(HUE_BINS - 1, Math.floor(hue[p] / (360 / HUE_BINS)))
    const sb = Math.min(SAT_BINS - 1, Math.floor(sat[p] * SAT_BINS))
    const vb = Math.min(VAL_BINS - 1, Math.floor(val[p] * VAL_BINS))
    return (hb * SAT_BINS + sb) * VAL_BINS + vb
  }
  for (let p = 0; p < hue.length; p++) counts[binOf(p)]++
  const order = Array.from(counts.keys()).sort((a, b) => counts[b] - counts[a])
  const top = counts[order[0]]
  const chosen = order.slice(0, 3).filter((bin, i) => i === 0 || counts[bin] > top * 0.45)
  return chosen.map((bin) => {
    let sinSum = 0
    let cosSum = 0
    let satSum = 0
    let valSum = 0
    let n = 0
    for (let p = 0; p < hue.length; p++) {
      if (binOf(p) !== bin) continue
      const rad = (hue[p] * Math.PI) / 180
      sinSum += Math.sin(rad)
      cosSum += Math.cos(rad)
      satSum += sat[p]
      valSum += val[p]
      n++
    }
    const meanHue = ((Math.atan2(sinSum, cosSum) * 180) / Math.PI + 360) % 360
    return { hue: meanHue, sat: satSum / n, val: valSum / n, share: n / hue.length }
  })
}

// True when a pixel looks like one of the background clusters. Brightness is
// given a wide berth so a shadow cast on the wall is still "wall".
function isBackground(backgrounds, h, s, v) {
  for (const bg of backgrounds) {
    if (bg.sat < 0.16) {
      // Grey / white wall or black mats: little chroma, compare lightness.
      if (s < bg.sat + 0.12 && Math.abs(v - bg.val) < 0.35) return true
      continue
    }
    let dh = Math.abs(h - bg.hue)
    if (dh > 180) dh = 360 - dh
    if (dh < 11 && Math.abs(s - bg.sat) < 0.13 && Math.abs(v - bg.val) < 0.45) return true
  }
  return false
}

// Yellow against plywood and black against shadow are the two ambiguous
// pairs; samples in those bands get stricter rules (see strength()).
// Measured on gym photos: plywood is hue 28-40° at saturation 0.12-0.52,
// plastic yellow holds are 44-52° at 0.85+, so saturation separates them;
// painted yellow volumes (31°, 0.51) are indistinguishable from the wall.
function strictnessOf(sample) {
  if (sample.chromatic) return sample.hue >= 34 && sample.hue <= 68 && sample.sat > 0.6 ? 'yellow' : null
  return sample.val < 0.25 ? 'dark' : null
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
  // A route coloured like the wall cannot use the wall filter; the lasso is
  // the tool for that case, but do not silently return nothing.
  sample.wallLike = isBackground(analysis.backgrounds, sample.hue, sample.sat, sample.val)
  sample.strict = strictnessOf(sample)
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
    if (sample.strict === 'yellow') {
      // Plywood never exceeds ~0.52 saturation; plastic yellow sits above 0.8.
      if (dh < 12 * tolerance && s > 0.62 && v > 0.15) return 2
      if (dh < 18 * tolerance && s > 0.5) return 1
      return 0
    }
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
  if (sample.strict === 'dark') {
    // Black holds are darker and less tinted than shadow on a painted wall.
    if (s < 0.28 && v < 0.13 * tolerance) return 2
    if (s < 0.34 && v < 0.2 * tolerance) return 1
    return 0
  }
  if (s > 0.3) return 0
  const dv = Math.abs(v - sample.val)
  if (dv < 0.12 * tolerance && s < 0.2) return 2
  if (dv < 0.3 * tolerance) return 1
  return 0
}

// Grow from core pixels into lenient ones (8-neighbour flood), but only
// within `reach` pixels of a core (a shaded face is next to a lit one; the
// wall goes on forever) and drop components smaller than `minArea`.
function hysteresis(levels, width, height, reach, minArea) {
  const out = new Uint8Array(levels.length)
  const dist = new Uint16Array(levels.length).fill(65535)
  const stack = []
  for (let p = 0; p < levels.length; p++) {
    if (levels[p] === 2) {
      dist[p] = 0
      stack.push(p)
    }
  }
  while (stack.length) {
    const p = stack.pop()
    const x = p % width
    const y = (p - x) / width
    const next = dist[p] + 1
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy
      if (ny < 0 || ny >= height) continue
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx
        if (nx < 0 || nx >= width) continue
        const q = ny * width + nx
        if (!levels[q]) continue
        const candidate = levels[q] === 2 ? 0 : next
        if (candidate < dist[q] && candidate <= reach) {
          dist[q] = candidate
          stack.push(q)
        }
      }
    }
  }
  // Components by area (second flood over the accepted set).
  const seen = new Uint8Array(levels.length)
  for (let p = 0; p < levels.length; p++) {
    if (dist[p] === 65535 || seen[p]) continue
    const members = [p]
    seen[p] = 1
    for (let i = 0; i < members.length; i++) {
      const m = members[i]
      const x = m % width
      const y = (m - x) / width
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= height) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= width) continue
          const q = ny * width + nx
          if (dist[q] !== 65535 && !seen[q]) {
            seen[q] = 1
            members.push(q)
          }
        }
      }
    }
    if (members.length >= minArea) for (const m of members) out[m] = 255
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

// Distance (in pixels, chamfer 3-4 approximation of Euclidean) from every
// pixel to the nearest set pixel of a 0/255 mask. Two passes, no canvas
// filters: this is what makes the outline round and smooth on every
// browser, including iOS where canvas blur is unreliable.
export function distanceField(mask, width, height) {
  const INF = 1e9
  const dist = new Float32Array(mask.length)
  for (let p = 0; p < mask.length; p++) dist[p] = mask[p] ? 0 : INF
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x
      let d = dist[p]
      if (x > 0) d = Math.min(d, dist[p - 1] + 3)
      if (y > 0) {
        d = Math.min(d, dist[p - width] + 3)
        if (x > 0) d = Math.min(d, dist[p - width - 1] + 4)
        if (x < width - 1) d = Math.min(d, dist[p - width + 1] + 4)
      }
      dist[p] = d
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const p = y * width + x
      let d = dist[p]
      if (x < width - 1) d = Math.min(d, dist[p + 1] + 3)
      if (y < height - 1) {
        d = Math.min(d, dist[p + width] + 3)
        if (x < width - 1) d = Math.min(d, dist[p + width + 1] + 4)
        if (x > 0) d = Math.min(d, dist[p + width - 1] + 4)
      }
      dist[p] = d
    }
  }
  for (let p = 0; p < dist.length; p++) dist[p] /= 3
  return dist
}

// Soft alpha from a distance field: fully kept within `halo` px of a hold,
// fading to zero over the next `feather` px with a smoothstep.
export function softAlphaFromDistance(dist, halo, feather) {
  const alpha = new Uint8ClampedArray(dist.length)
  for (let p = 0; p < dist.length; p++) {
    const d = dist[p]
    if (d <= halo) {
      alpha[p] = 255
    } else if (d < halo + feather) {
      const t = (d - halo) / feather
      alpha[p] = Math.round(255 * (1 - t * t * (3 - 2 * t)))
    }
  }
  return alpha
}

// Alpha plane -> canvas (alpha channel only).
export function alphaToCanvas(alpha, width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  const imageData = context.createImageData(width, height)
  for (let p = 0, i = 3; p < alpha.length; p++, i += 4) imageData.data[i] = alpha[p]
  context.putImageData(imageData, 0, 0)
  return canvas
}

export function buildMaskCanvas(analysis, samples, tolerance = DEFAULT_TOLERANCE) {
  const { width, height, hue, sat, val, backgrounds } = analysis
  const useWallFilter = samples.every((sample) => !sample.wallLike)
  const levels = new Uint8Array(width * height)
  for (let p = 0; p < levels.length; p++) {
    if (useWallFilter && isBackground(backgrounds, hue[p], sat[p], val[p])) continue
    let best = 0
    for (const sample of samples) {
      const level = strength(sample, hue[p], sat[p], val[p], tolerance)
      if (level > best) best = level
      if (best === 2) break
    }
    levels[p] = best
  }
  const strict = samples.some((sample) => sample.strict)
  const reach = Math.round(width * (strict ? 0.01 : 0.02)) // a shaded face, not a wall
  const minArea = Math.round(width * height * 0.00012) // ~80px at 720x960
  let mask = hysteresis(levels, width, height, reach, minArea)
  mask = morph(mask, width, height, 2, false) // open: shave thin fringes
  mask = morph(mask, width, height, 2, true)
  mask = morph(mask, width, height, 2, true) // close: fill pits in the outline
  mask = morph(mask, width, height, 2, false)
  // Round halo and feather from the distance field (no canvas blur).
  const halo = width * 0.014 // ~10px at 720 => ~17px margin at 1200
  const feather = width * 0.016
  const alpha = softAlphaFromDistance(distanceField(mask, width, height), halo, feather)
  return alphaToCanvas(alpha, width, height)
}

// ── Colour families ────────────────────────────────────────────────────────
// The composer's hold-colour chips name a family; the actual shade differs per
// gym, so the reference sample is found in the photo: the dominant hue of
// non-background pixels inside the family's band, with that hue's own
// saturation and value. Returns null when the photo has no such holds.
const FAMILIES = {
  red: { hue: 0, half: 16 },
  orange: { hue: 27, half: 13 },
  yellow: { hue: 52, half: 16 },
  green: { hue: 120, half: 45 },
  blue: { hue: 218, half: 32 },
  purple: { hue: 278, half: 25 },
  pink: { hue: 333, half: 20 },
  black: { achromatic: true, test: (s, v) => s < 0.35 && v < 0.22 },
  white: { achromatic: true, test: (s, v) => s < 0.18 && v > 0.78 },
  gray: { achromatic: true, test: (s, v) => s < 0.15 && v > 0.3 && v < 0.7 },
}

function hueDistance(a, b) {
  const d = Math.abs(a - b)
  return d > 180 ? 360 - d : d
}

export function anchorForFamily(analysis, familyName) {
  const family = FAMILIES[familyName]
  if (!family) return null
  const { hue, sat, val, backgrounds } = analysis
  const total = hue.length
  const minPixels = Math.max(40, Math.round(total * 0.0004))
  if (family.achromatic) {
    const sats = []
    const vals = []
    for (let p = 0; p < total; p += 2) {
      if (!family.test(sat[p], val[p])) continue
      if (isBackground(backgrounds, hue[p], sat[p], val[p])) continue
      sats.push(sat[p])
      vals.push(val[p])
    }
    if (sats.length * 2 < minPixels) return null
    const median = (list) => list.sort((a, b) => a - b)[list.length >> 1]
    const anchor = { hue: 0, sat: median(sats), val: median(vals), chromatic: false, wallLike: false }
    anchor.strict = familyName === 'black' ? 'dark' : strictnessOf(anchor)
    return anchor
  }
  // Hue histogram (1° bins) of saturated, non-background pixels in the band.
  const bins = new Uint32Array(360)
  let count = 0
  const minSat = familyName === 'yellow' ? 0.6 : 0.3
  for (let p = 0; p < total; p += 2) {
    if (sat[p] < minSat || val[p] < 0.15) continue
    if (hueDistance(hue[p], family.hue) > family.half) continue
    if (isBackground(backgrounds, hue[p], sat[p], val[p])) continue
    bins[Math.floor(hue[p]) % 360]++
    count++
  }
  if (count * 2 < minPixels) return null
  let bestHue = family.hue
  let bestScore = -1
  for (let h = 0; h < 360; h++) {
    if (hueDistance(h, family.hue) > family.half) continue
    let score = 0
    for (let k = -4; k <= 4; k++) score += bins[(h + k + 360) % 360]
    if (score > bestScore) {
      bestScore = score
      bestHue = h
    }
  }
  const sats = []
  const vals = []
  for (let p = 0; p < total; p += 2) {
    if (sat[p] < minSat || val[p] < 0.15 || hueDistance(hue[p], bestHue) > 8) continue
    if (isBackground(backgrounds, hue[p], sat[p], val[p])) continue
    sats.push(sat[p])
    vals.push(val[p])
  }
  const median = (list) => list.sort((a, b) => a - b)[list.length >> 1]
  const anchor = { hue: bestHue, sat: median(sats), val: median(vals), chromatic: true, wallLike: false }
  anchor.strict = strictnessOf(anchor)
  return anchor
}
