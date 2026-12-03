import { useEffect, useMemo, useRef, useState } from 'react'
import { HOLD_COLORS, OUTCOMES, ATTEMPTS, GRADE_RANGES } from '../lib/postFieldOptions'
import { makeThumbnail } from '../lib/draftStorage'
import { getImageAspectRatio } from '../lib/imageAspect'
import { analyse, sampleAt, buildMaskCanvas, anchorForFamily, distanceField, softAlphaFromDistance, alphaToCanvas, DEFAULT_TOLERANCE } from '../lib/holdHighlight'
import Label from './Label'

// ── Photo editing ─────────────────────────────────────────────────────────────
// Two edits can apply to a photo, both re-applied from the original on every
// change so nothing compounds: a lasso (dim outside a drawn outline) and a
// hold-colour highlight (dim everything that is not a hold of the chosen
// colour). The highlight follows the "Hold color" chip automatically; its
// reference shade is found in the photo (lib/holdHighlight), and "Adjust"
// lets the user tap a hold to re-anchor it.

const DIM = 0.65
const FAMILY_BY_HEX = Object.fromEntries(HOLD_COLORS.map(({ hex, name }) => [hex, name.toLowerCase()]))

function coverRect(img, W, H) {
  const scale = Math.max(W / img.naturalWidth, H / img.naturalHeight)
  const srcW = W / scale
  const srcH = H / scale
  return { srcX: (img.naturalWidth - srcW) / 2, srcY: (img.naturalHeight - srcH) / 2, srcW, srcH }
}

function drawImageCover(ctx, img, W, H) {
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  const { srcX, srcY, srcW, srcH } = coverRect(img, W, H)
  ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, W, H)
}

// For the exported photo: a phone picture is 3-4x the output size, and a
// one-step canvas downscale is a cheap filter that reads soft. The browser's
// bitmap resizer does a proper multi-tap resample; fall back to the plain
// draw where it is unavailable.
async function drawImageCoverHighQuality(ctx, img, W, H) {
  const { srcX, srcY, srcW, srcH } = coverRect(img, W, H)
  try {
    const bitmap = await createImageBitmap(img, srcX, srcY, srcW, srcH, {
      resizeWidth: Math.round(W),
      resizeHeight: Math.round(H),
      resizeQuality: 'high',
    })
    ctx.drawImage(bitmap, 0, 0, W, H)
    bitmap.close?.()
  } catch {
    drawImageCover(ctx, img, W, H)
  }
}

// Lasso "keep" mask: white inside the outline (points as fractions of W/H),
// feathered outward with a distance field rather than a canvas blur (which
// iOS does not apply reliably). Built at a working size and scaled up.
function lassoMask(W, H, points) {
  const scale = Math.min(1, 720 / W)
  const w = Math.max(1, Math.round(W * scale))
  const h = Math.max(1, Math.round(H * scale))
  const raster = document.createElement('canvas')
  raster.width = w
  raster.height = h
  const rctx = raster.getContext('2d', { willReadFrequently: true })
  rctx.fillStyle = 'white'
  rctx.beginPath()
  points.forEach((pt, i) => (i === 0 ? rctx.moveTo(pt.x * w, pt.y * h) : rctx.lineTo(pt.x * w, pt.y * h)))
  rctx.closePath()
  rctx.fill()
  const { data } = rctx.getImageData(0, 0, w, h)
  const mask = new Uint8Array(w * h)
  for (let p = 0, i = 3; p < mask.length; p++, i += 4) mask[p] = data[i] > 127 ? 255 : 0
  const feather = Math.min(w, h) * 0.05
  const alpha = softAlphaFromDistance(distanceField(mask, w, h), 0, feather)
  const small = alphaToCanvas(alpha, w, h)
  if (w === W && h === H) return small
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(small, 0, 0, W, H)
  return canvas
}

// Colour "keep" mask scaled onto the cover-fitted image area.
function colourMask(W, H, img, analysis, samples, tolerance) {
  const mask = buildMaskCanvas(analysis, samples, tolerance)
  const scale = Math.max(W / img.naturalWidth, H / img.naturalHeight)
  const drawnW = img.naturalWidth * scale
  const drawnH = img.naturalHeight * scale
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(mask, (W - drawnW) / 2, (H - drawnH) / 2, drawnW, drawnH)
  return canvas
}

// The dimming overlay for the current edits, or null when there are none.
function buildOverlay(W, H, img, analysis, { lassoPoints, samples, tolerance, highlightOn }) {
  const useLasso = lassoPoints.length >= 3
  const useColour = highlightOn && samples.length > 0 && analysis
  if (!useLasso && !useColour) return null
  let keep = null
  if (useLasso) keep = lassoMask(W, H, lassoPoints)
  if (useColour) {
    const colour = colourMask(W, H, img, analysis, samples, tolerance)
    if (keep) {
      const ctx = keep.getContext('2d')
      ctx.globalCompositeOperation = 'destination-in'
      ctx.drawImage(colour, 0, 0)
    } else {
      keep = colour
    }
  }
  const overlay = document.createElement('canvas')
  overlay.width = W
  overlay.height = H
  const ctx = overlay.getContext('2d')
  ctx.fillStyle = `rgba(0,0,0,${DIM})`
  ctx.fillRect(0, 0, W, H)
  ctx.globalCompositeOperation = 'destination-out'
  ctx.drawImage(keep, 0, 0)
  return overlay
}

function renderFrame(canvas, img, overlay, strokePoints = []) {
  if (!canvas || !img) return
  const { width: W, height: H } = canvas
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, W, H)
  drawImageCover(ctx, img, W, H)
  if (overlay) ctx.drawImage(overlay, 0, 0)
  if (strokePoints.length < 2) return
  ctx.save()
  ctx.strokeStyle = 'rgba(255,255,255,0.88)'
  ctx.lineWidth = 2
  ctx.setLineDash([5, 4])
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.shadowColor = 'rgba(0,0,0,0.6)'
  ctx.shadowBlur = 3
  ctx.beginPath()
  strokePoints.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)))
  ctx.stroke()
  ctx.restore()
}

function getCanvasPoint(e, canvas) {
  const rect = canvas.getBoundingClientRect()
  const src = e.touches ? e.touches[0] : e.changedTouches ? e.changedTouches[0] : e
  return {
    x: Math.max(0, Math.min(canvas.width, (src.clientX - rect.left) * (canvas.width / rect.width))),
    y: Math.max(0, Math.min(canvas.height, (src.clientY - rect.top) * (canvas.height / rect.height))),
  }
}

const NO_EDITS = { lassoPoints: [], tolerance: DEFAULT_TOLERANCE, highlightOn: true }
const NO_TAPS = { family: null, samples: [] }

// ── Component ─────────────────────────────────────────────────────────────────

// Renders the create-mode field set (photo, grade, hold color, outcome,
// attempts, notes, gym trigger) for one post. Fully controlled via
// `card`/`onChange` so a batch composer can mount one instance per card.
export default function PostFields({
  card,
  onChange,
  gyms,
  onGymOpen,
}) {
  const [localError, setLocalError] = useState(null)
  const [mode, setMode] = useState(null) // 'lasso' | 'adjust' | null
  const lassoActive = mode === 'lasso'
  const adjustActive = mode === 'adjust'
  const [edits, setEdits] = useState(NO_EDITS)
  // Taps in Adjust mode override the automatic anchor, per colour family.
  const [taps, setTaps] = useState(NO_TAPS)
  const [analysis, setAnalysis] = useState(null)
  // The original photo (what the user picked), kept so edits re-apply cleanly.
  const [original, setOriginal] = useState({ file: card.photoFile ?? null, url: card.photoPreviewUrl ?? null, aspect: card.photoAspectRatio ?? 1 })
  const [ready, setReady] = useState(0)

  const canvasRef = useRef(null)
  const imgRef = useRef(null)
  const isDrawingRef = useRef(false)
  const strokeRef = useRef([])
  const editedRef = useRef(false)
  const editedUrlRef = useRef(null)
  useEffect(() => () => {
    if (editedUrlRef.current) URL.revokeObjectURL(editedUrlRef.current)
  }, [])
  const onChangeRef = useRef(onChange)
  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  const gradeMin = GRADE_RANGES[card.gradeScale].min
  const gradeMax = GRADE_RANGES[card.gradeScale].max
  const family = card.holdColor ? FAMILY_BY_HEX[card.holdColor] : null
  // The hold-colour chip drives the highlight: the family's shade is anchored
  // in this photo, unless the user tapped holds for this family.
  const autoAnchor = useMemo(() => (family && analysis ? anchorForFamily(analysis, family) : null), [family, analysis])
  const samples = useMemo(() => {
    if (taps.family === family && taps.samples.length) return taps.samples
    return autoAnchor ? [autoAnchor] : []
  }, [taps, family, autoAnchor])
  const noMatch = Boolean(family && analysis && samples.length === 0)
  const hasEdits = edits.lassoPoints.length >= 3 || (edits.highlightOn && samples.length > 0)
  const applied = useMemo(() => ({ ...edits, samples }), [edits, samples])

  // Decode the original once per photo and analyse it for the colour tool.
  useEffect(() => {
    if (!original.url) return
    let cancelled = false
    const img = new window.Image()
    img.onload = () => {
      if (cancelled) return
      imgRef.current = img
      setAnalysis(analyse(img))
      setReady((n) => n + 1)
    }
    img.src = original.url
    return () => {
      cancelled = true
    }
  }, [original.url])

  // Re-apply the edits to the original and hand the result to the card.
  useEffect(() => {
    const img = imgRef.current
    if (!ready || !img) return
    if (!hasEdits) {
      if (editedRef.current) {
        editedRef.current = false
        onChangeRef.current({ photoFile: original.file, photoPreviewUrl: original.url, photoAspectRatio: original.aspect })
        if (original.file) makeThumbnail(original.file).then((thumb) => thumb && onChangeRef.current({ photoThumbDataUrl: thumb }))
      }
      return
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      const ratio = original.aspect || 1
      const maxDim = 1200
      const outW = ratio >= 1 ? Math.min(img.naturalWidth, maxDim) : Math.min(img.naturalHeight, maxDim) * ratio
      const outH = outW / ratio
      const canvas = document.createElement('canvas')
      canvas.width = outW
      canvas.height = outH
      const ctx = canvas.getContext('2d')
      const overlay = buildOverlay(outW, outH, img, analysis, applied)
      await drawImageCoverHighQuality(ctx, img, outW, outH)
      if (cancelled) return
      if (overlay) ctx.drawImage(overlay, 0, 0)
      canvas.toBlob((blob) => {
        if (!blob || cancelled) return
        const file = new File([blob], 'photo.jpg', { type: 'image/jpeg' })
        editedRef.current = true
        const url = URL.createObjectURL(blob)
        const previous = editedUrlRef.current
        editedUrlRef.current = url
        onChangeRef.current({ photoFile: file, photoPreviewUrl: url })
        // The <img> has switched to the new URL by the next tick; free the old blob.
        if (previous) setTimeout(() => URL.revokeObjectURL(previous), 1000)
        makeThumbnail(file).then((thumb) => thumb && onChangeRef.current({ photoThumbDataUrl: thumb }))
      }, 'image/jpeg', 0.95)
    }, 120)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- original.file/url are fixed per photo; aspect can resolve after `ready`
  }, [ready, applied, original.aspect])

  // Editing canvas: size it and draw the original with the current overlay.
  function paintCanvas(strokePoints = []) {
    const canvas = canvasRef.current
    const img = imgRef.current
    if (!canvas || !img) return
    if (!canvas.width || canvas.width !== canvas.offsetWidth) {
      canvas.width = canvas.offsetWidth || 400
      canvas.height = canvas.offsetHeight || 400
    }
    const overlay = lassoActive
      ? null
      : buildOverlay(canvas.width, canvas.height, img, analysis, applied)
    renderFrame(canvas, img, overlay, strokePoints)
  }
  useEffect(() => {
    if (!mode) return
    requestAnimationFrame(() => paintCanvas())
    // eslint-disable-next-line react-hooks/exhaustive-deps -- repaint on mode/edit changes only
  }, [mode, applied, ready])

  // Lasso mode: draw an outline; on release it becomes the lasso edit.
  useEffect(() => {
    if (!lassoActive) return
    const canvas = canvasRef.current
    if (!canvas) return
    const onStart = (e) => {
      e.preventDefault()
      e.stopPropagation()
      isDrawingRef.current = true
      strokeRef.current = [getCanvasPoint(e, canvas)]
      paintCanvas(strokeRef.current)
    }
    const onMove = (e) => {
      if (!isDrawingRef.current) return
      e.preventDefault()
      e.stopPropagation()
      strokeRef.current.push(getCanvasPoint(e, canvas))
      paintCanvas(strokeRef.current)
    }
    const onEnd = (e) => {
      if (!isDrawingRef.current) return
      e.preventDefault()
      e.stopPropagation()
      isDrawingRef.current = false
      const points = strokeRef.current
      strokeRef.current = []
      if (points.length < 8) {
        paintCanvas()
        return
      }
      const { width: W, height: H } = canvas
      setEdits((cur) => ({ ...cur, lassoPoints: points.map((pt) => ({ x: pt.x / W, y: pt.y / H })) }))
      setMode(null)
    }
    canvas.addEventListener('touchstart', onStart, { passive: false })
    canvas.addEventListener('touchmove', onMove, { passive: false })
    canvas.addEventListener('touchend', onEnd, { passive: false })
    canvas.addEventListener('mousedown', onStart)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onEnd)
    return () => {
      canvas.removeEventListener('touchstart', onStart)
      canvas.removeEventListener('touchmove', onMove)
      canvas.removeEventListener('touchend', onEnd)
      canvas.removeEventListener('mousedown', onStart)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onEnd)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handlers read refs
  }, [lassoActive])

  // Adjust mode: a tap samples the hold under the finger and re-anchors the
  // highlight to it (a second tap adds a second shade).
  useEffect(() => {
    if (!adjustActive) return
    const canvas = canvasRef.current
    if (!canvas) return
    let start = null
    const onDown = (e) => {
      e.preventDefault()
      start = getCanvasPoint(e, canvas)
    }
    const onUp = (e) => {
      if (!start) return
      e.preventDefault()
      const end = getCanvasPoint(e, canvas)
      const moved = Math.hypot(end.x - start.x, end.y - start.y)
      start = null
      const img = imgRef.current
      if (moved > 8 || !img || !analysis) return
      const scale = Math.max(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight)
      const fx = (end.x - (canvas.width - img.naturalWidth * scale) / 2) / (img.naturalWidth * scale)
      const fy = (end.y - (canvas.height - img.naturalHeight * scale) / 2) / (img.naturalHeight * scale)
      if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return
      const sample = sampleAt(analysis, fx, fy)
      setTaps((cur) => ({ family, samples: cur.family === family ? [...cur.samples, sample] : [sample] }))
      setEdits((cur) => ({ ...cur, highlightOn: true }))
    }
    canvas.addEventListener('touchstart', onDown, { passive: false })
    canvas.addEventListener('touchend', onUp, { passive: false })
    canvas.addEventListener('mousedown', onDown)
    canvas.addEventListener('mouseup', onUp)
    return () => {
      canvas.removeEventListener('touchstart', onDown)
      canvas.removeEventListener('touchend', onUp)
      canvas.removeEventListener('mousedown', onDown)
      canvas.removeEventListener('mouseup', onUp)
    }
  }, [adjustActive, family, analysis])

  function handlePhotoChange(e) {
    const f = e.target.files[0]
    if (!f) return
    if (f.size > 20 * 1024 * 1024) {
      setLocalError('Photo must be under 20 MB')
      return
    }
    setLocalError(null)
    const url = URL.createObjectURL(f)
    setMode(null)
    setEdits(NO_EDITS)
    setTaps(NO_TAPS)
    setAnalysis(null)
    editedRef.current = false
    setOriginal({ file: f, url, aspect: 1 })
    onChange({ photoFile: f, photoPreviewUrl: url, needsPhotoReattach: false, photoAspectRatio: 1 })
    getImageAspectRatio(f).then((ratio) => {
      setOriginal((cur) => (cur.file === f ? { ...cur, aspect: ratio } : cur))
      onChange({ photoAspectRatio: ratio })
    })
    makeThumbnail(f).then((thumb) => {
      if (thumb) onChange({ photoThumbDataUrl: thumb })
    })
  }

  function handleScaleChange(scale) {
    const { min, max } = GRADE_RANGES[scale]
    const patch = { gradeScale: scale }
    if (card.gradeValue < min) patch.gradeValue = min
    if (card.gradeValue > max) patch.gradeValue = max
    onChange(patch)
  }

  const pill = 'text-white text-xs font-medium bg-white/20 hover:bg-white/30 backdrop-blur-sm rounded-full px-3 py-1.5 transition'
  const highlightActive = edits.highlightOn && samples.length > 0
  const colourName = card.holdColor ? HOLD_COLORS.find((c) => c.hex === card.holdColor)?.name : null

  return (
    <div>
      {/* Photo — reattach prompt (post-restore), upload+edit tools, or empty placeholder */}
      <div
        className="w-full bg-stone-100 dark:bg-stone-800 rounded-xl overflow-hidden relative border border-stone-200 dark:border-stone-800"
        style={{ aspectRatio: card.photoAspectRatio || 1 }}
      >
        {card.needsPhotoReattach ? (
          <label className="relative flex w-full h-full items-center justify-center cursor-pointer">
            {card.photoThumbDataUrl && (
              <img src={card.photoThumbDataUrl} alt="" className="absolute inset-0 w-full h-full object-contain opacity-40" />
            )}
            <div className="relative text-white text-sm text-center px-4 py-2 bg-black/60 rounded-lg">
              Tap to reattach photo
            </div>
            <input type="file" accept="image/jpeg,image/png,image/webp" onChange={handlePhotoChange} className="hidden" />
          </label>
        ) : !card.photoPreviewUrl ? (
          <label className="flex w-full h-full items-center justify-center cursor-pointer hover:bg-stone-200 dark:hover:bg-stone-700 transition">
            <div className="text-stone-500 dark:text-stone-400 text-sm text-center">
              <span className="text-2xl">＋</span>
              <div>Add photo</div>
            </div>
            <input type="file" accept="image/jpeg,image/png,image/webp" onChange={handlePhotoChange} className="hidden" />
          </label>
        ) : !mode ? (
          <>
            <img src={card.photoPreviewUrl} alt="preview" className="w-full h-full object-contain" />
            <div
              className="absolute bottom-0 inset-x-0 flex items-center justify-between gap-2 px-3 py-2.5"
              style={{ background: 'linear-gradient(to top, rgba(0,0,0,0.5) 0%, transparent 100%)' }}
            >
              <span className="flex items-center gap-1.5 min-w-0 flex-wrap">
                {edits.lassoPoints.length >= 3 ? (
                  <button type="button" onClick={() => setEdits((cur) => ({ ...cur, lassoPoints: [] }))} className={`${pill} flex items-center gap-1.5`}>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-3.51"/>
                    </svg>
                    Clear outline
                  </button>
                ) : (
                  <button type="button" onClick={() => setMode('lasso')} className={`${pill} flex items-center gap-1.5`}>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
                    </svg>
                    Draw route
                  </button>
                )}
                {family && samples.length > 0 && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={edits.highlightOn}
                    aria-label="Highlight holds"
                    onClick={() => setEdits((cur) => ({ ...cur, highlightOn: !cur.highlightOn }))}
                    className={pill}
                  >
                    {edits.highlightOn ? 'Holds on' : 'Holds off'}
                  </button>
                )}
                {noMatch && <span className="text-white/80 text-xs whitespace-nowrap">No {colourName?.toLowerCase()} found</span>}
                {family && (highlightActive || noMatch) && (
                  <button type="button" onClick={() => setMode('adjust')} className={pill}>
                    Adjust
                  </button>
                )}
              </span>
              <label className={`cursor-pointer shrink-0 ${pill}`}>
                Change
                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={handlePhotoChange} className="hidden" />
              </label>
            </div>
          </>
        ) : (
          <>
            <canvas ref={canvasRef} className="block w-full h-full" style={{ touchAction: 'none', cursor: 'crosshair' }} />
            <div
              className="absolute bottom-0 inset-x-0 flex items-center justify-between gap-2 px-3 py-2.5 pointer-events-none"
              style={{ background: 'linear-gradient(to top, rgba(0,0,0,0.5) 0%, transparent 100%)' }}
            >
              {lassoActive ? (
                <span className="text-white/90 text-xs font-medium">Draw around your route</span>
              ) : (
                <span className="pointer-events-auto flex items-center gap-2 min-w-0">
                  <span className="text-white/90 text-xs font-medium whitespace-nowrap">Tap a hold</span>
                  <input
                    type="range"
                    min="0.6"
                    max="1.6"
                    step="0.05"
                    value={edits.tolerance}
                    onChange={(e) => setEdits((cur) => ({ ...cur, tolerance: Number(e.target.value) }))}
                    aria-label="Colour tolerance"
                    className="w-20 accent-white"
                  />
                </span>
              )}
              <button type="button" onClick={() => setMode(null)} className={`pointer-events-auto ${pill}`}>
                {lassoActive ? 'Cancel' : 'Done'}
              </button>
            </div>
          </>
        )}
      </div>

      {/* Grade scale + value */}
      <div className="mt-4">
        <Label>Grade</Label>
        <div className="mt-2 flex gap-2">
          {[['v', 'V'], ['comp', 'Comp']].map(([s, label]) => (
            <button
              key={s}
              type="button"
              onClick={() => handleScaleChange(s)}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition ${
                card.gradeScale === s
                  ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900'
                  : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className={`mt-2 grid gap-2 ${card.gradeScale === 'v' ? 'grid-cols-5' : 'grid-cols-4'}`}>
          {Array.from({ length: gradeMax - gradeMin + 1 }, (_, i) => gradeMin + i).map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => onChange({ gradeValue: n })}
              className={`py-1.5 rounded-lg text-sm font-medium transition ${
                card.gradeValue === n
                  ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900'
                  : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700'
              }`}
            >
              {card.gradeScale === 'v' ? `V${n}` : `C${n}`}
            </button>
          ))}
        </div>
      </div>

      {/* Hold color */}
      <div className="mt-4">
        <Label>Hold color</Label>
        <div className="mt-2 flex flex-wrap gap-2.5">
          {HOLD_COLORS.map(({ hex, name }) => (
            <button
              key={hex}
              type="button"
              onClick={() => onChange({ holdColor: card.holdColor === hex ? null : hex })}
              aria-label={name}
              className={`w-8 h-8 rounded-full transition ${card.holdColor === hex ? 'ring-2 ring-offset-2 ring-stone-900 dark:ring-stone-100' : 'hover:scale-110'}`}
              style={{
                backgroundColor: hex,
                border: hex === '#F5F5F4' ? '1px solid #d6d3d1' : 'none',
              }}
            />
          ))}
        </div>
      </div>

      {/* Outcome */}
      <div className="mt-4">
        <Label>Outcome</Label>
        <div className="mt-1 grid grid-cols-3 gap-2">
          {OUTCOMES.map(([v, label]) => (
            <button
              key={v}
              type="button"
              onClick={() => onChange({ outcome: v })}
              className={`px-2 py-1.5 rounded-lg text-sm font-medium transition ${
                card.outcome === v
                  ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900'
                  : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Attempts */}
      <div className="mt-4">
        <Label>Attempts</Label>
        <div className="mt-1 grid grid-cols-5 gap-2">
          {ATTEMPTS.map((a) => (
            <button
              key={a}
              type="button"
              onClick={() => onChange({ attempts: a })}
              className={`px-2 py-1.5 rounded-lg text-sm font-medium transition ${
                card.attempts === a
                  ? 'bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900'
                  : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700'
              }`}
            >
              {a}
            </button>
          ))}
        </div>
      </div>

      {/* Notes */}
      <div className="mt-4">
        <Label suffix="(optional)">Notes</Label>
        <textarea
          value={card.notes}
          onChange={(e) => onChange({ notes: e.target.value })}
          maxLength={2000}
          rows={2}
          placeholder="Beta, thoughts, etc."
          className="mt-1 w-full px-3 py-2 border border-stone-300 dark:border-stone-700 rounded-lg text-sm text-stone-900 dark:text-stone-100 bg-white dark:bg-stone-800 focus:outline-none focus:ring-2 focus:ring-stone-900"
        />
      </div>

      {/* Gym */}
      <div className="mt-4">
        <Label>Gym</Label>
        {gyms.length === 0 ? (
          <div className="mt-1 text-xs text-stone-400 dark:text-stone-500">Loading gyms…</div>
        ) : (
          <button
            type="button"
            onClick={onGymOpen}
            className="mt-1 w-full px-3 py-2 border border-stone-300 dark:border-stone-700 rounded-lg text-left focus:outline-none focus:ring-2 focus:ring-stone-900 bg-white dark:bg-stone-900"
          >
            {(() => {
              const sel = gyms.find((g) => String(g.id) === card.gymId)
              return sel ? (
                <>
                  <div className="text-sm text-stone-900 dark:text-stone-100">{sel.name}</div>
                  {sel.city && (
                    <div className="text-xs text-stone-400 dark:text-stone-500">
                      {sel.city}{sel.country ? `, ${sel.country}` : ''}
                    </div>
                  )}
                </>
              ) : (
                <div className="text-sm text-stone-400 dark:text-stone-500">Select a gym</div>
              )
            })()}
          </button>
        )}
      </div>

      {(localError || card.error) && (
        <p className="mt-3 text-sm text-red-600 dark:text-red-400">{localError || card.error}</p>
      )}
    </div>
  )
}
