import { useEffect, useRef, useState } from 'react'
import { HOLD_COLORS, OUTCOMES, ATTEMPTS, GRADE_RANGES } from '../lib/postFieldOptions'
import { makeThumbnail } from '../lib/draftStorage'
import { getImageAspectRatio } from '../lib/imageAspect'
import { analyse, sampleAt, buildMaskCanvas, DEFAULT_TOLERANCE } from '../lib/holdHighlight'
import Label from './Label'

// ── Canvas helpers (route-highlight lasso tool) ────────────────────────────────

function drawImageCover(ctx, img, W, H) {
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  const scale = Math.max(W / img.naturalWidth, H / img.naturalHeight)
  const srcW = W / scale
  const srcH = H / scale
  const srcX = (img.naturalWidth - srcW) / 2
  const srcY = (img.naturalHeight - srcH) / 2
  ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, W, H)
}

function buildOverlay(W, H, points) {
  const maskCanvas = document.createElement('canvas')
  maskCanvas.width = W
  maskCanvas.height = H
  const mCtx = maskCanvas.getContext('2d')
  const blur = Math.round(Math.min(W, H) * 0.025)
  mCtx.filter = `blur(${blur}px)`
  mCtx.fillStyle = 'white'
  mCtx.beginPath()
  points.forEach((pt, i) => (i === 0 ? mCtx.moveTo(pt.x, pt.y) : mCtx.lineTo(pt.x, pt.y)))
  mCtx.closePath()
  mCtx.fill()
  mCtx.filter = 'none'

  const oCanvas = document.createElement('canvas')
  oCanvas.width = W
  oCanvas.height = H
  const oCtx = oCanvas.getContext('2d')
  oCtx.fillStyle = 'rgba(0,0,0,0.65)'
  oCtx.fillRect(0, 0, W, H)
  oCtx.globalCompositeOperation = 'destination-out'
  oCtx.drawImage(maskCanvas, 0, 0)
  return oCanvas
}

function renderFrame(canvas, img, points, overlay = null) {
  if (!canvas || !img) return
  const { width: W, height: H } = canvas
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, W, H)
  drawImageCover(ctx, img, W, H)
  if (overlay) ctx.drawImage(overlay, 0, 0)
  if (points.length < 2) return
  ctx.save()
  ctx.strokeStyle = 'rgba(255,255,255,0.88)'
  ctx.lineWidth = 2
  ctx.setLineDash([5, 4])
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.shadowColor = 'rgba(0,0,0,0.6)'
  ctx.shadowBlur = 3
  ctx.beginPath()
  points.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)))
  if (overlay) ctx.closePath()
  ctx.stroke()
  ctx.restore()
}

function getCanvasPoint(e, canvas) {
  const rect = canvas.getBoundingClientRect()
  const src = e.touches ? e.touches[0] : e
  return {
    x: Math.max(0, Math.min(canvas.width, (src.clientX - rect.left) * (canvas.width / rect.width))),
    y: Math.max(0, Math.min(canvas.height, (src.clientY - rect.top) * (canvas.height / rect.height))),
  }
}

// ── Component ─────────────────────────────────────────────────────────────────

// Renders the create-mode field set (photo/lasso, grade, hold color, outcome,
// attempts, notes, gym trigger) for one post. Fully controlled
// via `card`/`onChange` so a batch composer can mount one instance per card.
export default function PostFields({
  card,
  onChange,
  gyms,
  onGymOpen,
}) {
  const [localError, setLocalError] = useState(null)
  // Photo editing mode: 'lasso' draws around the route, 'color' (experimental)
  // taps holds to keep everything of that colour. Either bakes into the photo.
  const [mode, setMode] = useState(null)
  const lassoActive = mode === 'lasso'
  const colorActive = mode === 'color'
  const [lassoApplied, setLassoApplied] = useState(false)
  const [tolerance, setTolerance] = useState(DEFAULT_TOLERANCE)
  const [sampleCount, setSampleCount] = useState(0)
  const samplesRef = useRef([])
  const analysisRef = useRef(null)

  const canvasRef = useRef(null)
  const imgRef = useRef(null)
  const originalFileRef = useRef(card.photoFile ?? null)
  const originalUrlRef = useRef(card.photoPreviewUrl ?? null)
  const originalAspectRatioRef = useRef(card.photoAspectRatio ?? 1)
  const isDrawingRef = useRef(false)
  const pointsRef = useRef([])
  const onChangeRef = useRef(onChange)

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  const gradeMin = GRADE_RANGES[card.gradeScale].min
  const gradeMax = GRADE_RANGES[card.gradeScale].max

  // Load the image into the canvas when an editing mode activates. Lasso
  // starts from the original; colour mode starts from whatever is showing,
  // so a lasso drawn first is kept and the colour pass refines inside it.
  useEffect(() => {
    if (!mode) return
    const canvas = canvasRef.current
    const source = mode === 'color' ? (card.photoPreviewUrl || originalUrlRef.current) : originalUrlRef.current
    if (!canvas || !source) return

    const img = new window.Image()
    img.onload = () => {
      imgRef.current = img
      analysisRef.current = mode === 'color' ? analyse(img) : null
      samplesRef.current = []
      setSampleCount(0)
      requestAnimationFrame(() => {
        const c = canvasRef.current
        if (!c) return
        c.width = c.offsetWidth || 400
        c.height = c.offsetHeight || 400
        renderFrame(c, img, [])
      })
    }
    img.src = source
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the preview URL is read once, on entering a mode
  }, [mode])

  // Render the current image with an overlay at up to 1200px and hand the
  // result to the card as its photo. `makeOverlay(width, height)` builds the
  // overlay at the output size.
  function bake(canvas, makeOverlay) {
    const img = imgRef.current
    const canvasRatio = canvas.width / canvas.height
    const maxDim = 1200
    const outW = canvasRatio >= 1
      ? Math.min(img.naturalWidth, maxDim)
      : Math.min(img.naturalHeight, maxDim) * canvasRatio
    const outH = outW / canvasRatio
    const hiResCanvas = document.createElement('canvas')
    hiResCanvas.width = outW
    hiResCanvas.height = outH
    const hiResCtx = hiResCanvas.getContext('2d')
    drawImageCover(hiResCtx, img, outW, outH)
    hiResCtx.drawImage(makeOverlay(outW, outH), 0, 0)
    hiResCanvas.toBlob((blob) => {
      if (!blob) return
      const file = new File([blob], 'photo.jpg', { type: 'image/jpeg' })
      const url = URL.createObjectURL(blob)
      setLassoApplied(true)
      setMode(null)
      onChangeRef.current({ photoFile: file, photoPreviewUrl: url })
      makeThumbnail(file).then((thumb) => {
        if (thumb) onChangeRef.current({ photoThumbDataUrl: thumb })
      })
    }, 'image/jpeg', 0.95)
  }

  // Colour mode: the overlay for the current samples/tolerance, at any size.
  // The mask is computed once at working size and scaled; the canvas draws
  // the photo with object-fit: cover, so the mask is scaled the same way.
  function colorOverlayFor(width, height) {
    const img = imgRef.current
    const mask = buildMaskCanvas(analysisRef.current, samplesRef.current, tolerance)
    const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight)
    const drawnW = img.naturalWidth * scale
    const drawnH = img.naturalHeight * scale
    const overlay = document.createElement('canvas')
    overlay.width = width
    overlay.height = height
    const context = overlay.getContext('2d')
    context.fillStyle = 'rgba(0,0,0,0.65)'
    context.fillRect(0, 0, width, height)
    context.globalCompositeOperation = 'destination-out'
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.drawImage(mask, (width - drawnW) / 2, (height - drawnH) / 2, drawnW, drawnH)
    return overlay
  }

  function renderColorPreview() {
    const canvas = canvasRef.current
    if (!canvas || !imgRef.current || !analysisRef.current) return
    const overlay = samplesRef.current.length ? colorOverlayFor(canvas.width, canvas.height) : null
    renderFrame(canvas, imgRef.current, [], overlay)
  }

  // Colour mode: a tap samples the hold under the finger.
  useEffect(() => {
    if (!colorActive) return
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
      const end = e.changedTouches ? getCanvasPoint({ clientX: e.changedTouches[0].clientX, clientY: e.changedTouches[0].clientY }, canvas) : getCanvasPoint(e, canvas)
      const moved = Math.hypot(end.x - start.x, end.y - start.y)
      start = null
      if (moved > 8 || !imgRef.current || !analysisRef.current) return
      // Canvas point -> fraction of the drawn (cover-fitted) image.
      const img = imgRef.current
      const scale = Math.max(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight)
      const offsetX = (canvas.width - img.naturalWidth * scale) / 2
      const offsetY = (canvas.height - img.naturalHeight * scale) / 2
      const fx = (end.x - offsetX) / (img.naturalWidth * scale)
      const fy = (end.y - offsetY) / (img.naturalHeight * scale)
      if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return
      samplesRef.current = [...samplesRef.current, sampleAt(analysisRef.current, fx, fy)]
      setSampleCount(samplesRef.current.length)
      renderColorPreview()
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handlers read refs; re-bound per mode only
  }, [colorActive])

  // Re-render the colour preview when tolerance changes.
  useEffect(() => {
    if (colorActive) renderColorPreview()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- renderColorPreview reads refs
  }, [tolerance, colorActive])

  function undoLastSample() {
    samplesRef.current = samplesRef.current.slice(0, -1)
    setSampleCount(samplesRef.current.length)
    renderColorPreview()
  }

  function applyColorHighlight() {
    const canvas = canvasRef.current
    if (!canvas || !samplesRef.current.length) return
    bake(canvas, (outW, outH) => colorOverlayFor(outW, outH))
  }

  // Attach drawing event listeners (non-passive touch so we can preventDefault)
  useEffect(() => {
    if (!lassoActive) return
    const canvas = canvasRef.current
    if (!canvas) return

    const onStart = (e) => {
      e.preventDefault()
      e.stopPropagation()
      isDrawingRef.current = true
      pointsRef.current = [getCanvasPoint(e, canvas)]
      renderFrame(canvas, imgRef.current, pointsRef.current)
    }

    const onMove = (e) => {
      if (!isDrawingRef.current) return
      e.preventDefault()
      e.stopPropagation()
      pointsRef.current.push(getCanvasPoint(e, canvas))
      renderFrame(canvas, imgRef.current, pointsRef.current)
    }

    const onEnd = (e) => {
      if (!isDrawingRef.current) return
      e.preventDefault()
      e.stopPropagation()
      isDrawingRef.current = false
      const points = pointsRef.current
      if (points.length < 8) {
        renderFrame(canvas, imgRef.current, [])
        return
      }
      const overlay = buildOverlay(canvas.width, canvas.height, points)
      renderFrame(canvas, imgRef.current, points, overlay)
      bake(canvas, (outW, outH) => {
        const scaleX = outW / canvas.width
        const scaleY = outH / canvas.height
        return buildOverlay(outW, outH, points.map((pt) => ({ x: pt.x * scaleX, y: pt.y * scaleY })))
      })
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
  }, [lassoActive])

  function handleClearLasso() {
    setLassoApplied(false)
    setMode(null)
    pointsRef.current = []
    onChange({
      photoFile: originalFileRef.current,
      photoPreviewUrl: originalUrlRef.current,
      photoAspectRatio: originalAspectRatioRef.current,
    })
    if (originalFileRef.current) {
      makeThumbnail(originalFileRef.current).then((thumb) => {
        if (thumb) onChange({ photoThumbDataUrl: thumb })
      })
    }
  }

  function handlePhotoChange(e) {
    const f = e.target.files[0]
    if (!f) return
    if (f.size > 20 * 1024 * 1024) {
      setLocalError('Photo must be under 20 MB')
      return
    }
    setLocalError(null)
    const url = URL.createObjectURL(f)
    originalFileRef.current = f
    originalUrlRef.current = url
    setMode(null)
    setLassoApplied(false)
    pointsRef.current = []
    onChange({ photoFile: f, photoPreviewUrl: url, needsPhotoReattach: false, photoAspectRatio: 1 })
    getImageAspectRatio(f).then((ratio) => {
      originalAspectRatioRef.current = ratio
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

  return (
    <div>
      {/* Photo — reattach prompt (post-restore), upload+lasso, or empty placeholder */}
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
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handlePhotoChange}
              className="hidden"
            />
          </label>
        ) : !card.photoPreviewUrl ? (
          <label className="flex w-full h-full items-center justify-center cursor-pointer hover:bg-stone-200 dark:hover:bg-stone-700 transition">
            <div className="text-stone-500 dark:text-stone-400 text-sm text-center">
              <span className="text-2xl">＋</span>
              <div>Add photo</div>
            </div>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handlePhotoChange}
              className="hidden"
            />
          </label>
        ) : !mode ? (
          <>
            <img src={card.photoPreviewUrl} alt="preview" className="w-full h-full object-contain" />
            <div
              className="absolute bottom-0 inset-x-0 flex items-center justify-between px-3 py-2.5"
              style={{ background: 'linear-gradient(to top, rgba(0,0,0,0.5) 0%, transparent 100%)' }}
            >
              {!lassoApplied ? (
                <span className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMode('lasso')}
                    className="flex items-center gap-1.5 text-white text-xs font-medium bg-white/20 hover:bg-white/30 backdrop-blur-sm rounded-full px-3 py-1.5 transition"
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
                    </svg>
                    Draw route
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('color')}
                    className="flex items-center gap-1.5 text-white text-xs font-medium bg-white/20 hover:bg-white/30 backdrop-blur-sm rounded-full px-3 py-1.5 transition"
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="3" /><circle cx="12" cy="12" r="9" />
                    </svg>
                    Tap holds
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={handleClearLasso}
                  className="flex items-center gap-1.5 text-white text-xs font-medium bg-white/20 hover:bg-white/30 backdrop-blur-sm rounded-full px-3 py-1.5 transition"
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-3.51"/>
                  </svg>
                  Redraw
                </button>
              )}
              <label className="cursor-pointer text-white text-xs font-medium bg-white/20 hover:bg-white/30 backdrop-blur-sm rounded-full px-3 py-1.5 transition">
                Change
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handlePhotoChange}
                  className="hidden"
                />
              </label>
            </div>
          </>
        ) : (
          <>
            <canvas
              ref={canvasRef}
              className="block w-full h-full"
              style={{ touchAction: 'none', cursor: 'crosshair' }}
            />
            <div
              className="absolute bottom-0 inset-x-0 flex items-center justify-between px-3 py-2.5 pointer-events-none"
              style={{ background: 'linear-gradient(to top, rgba(0,0,0,0.5) 0%, transparent 100%)' }}
            >
              {lassoActive ? (
                <span className="text-white/90 text-xs font-medium">Draw around your route</span>
              ) : (
                <span className="pointer-events-auto flex items-center gap-2 min-w-0">
                  <span className="text-white/90 text-xs font-medium whitespace-nowrap">
                    {sampleCount ? `${sampleCount} colour${sampleCount > 1 ? 's' : ''}` : 'Tap a hold'}
                  </span>
                  {sampleCount > 0 && (
                    <input
                      type="range"
                      min="0.6"
                      max="1.6"
                      step="0.05"
                      value={tolerance}
                      onChange={(e) => setTolerance(Number(e.target.value))}
                      aria-label="Colour tolerance"
                      className="w-20 accent-white"
                    />
                  )}
                </span>
              )}
              <span className="pointer-events-auto flex items-center gap-1.5">
                {colorActive && sampleCount > 0 && (
                  <>
                    <button type="button" onClick={undoLastSample} className="text-white text-xs font-medium bg-white/20 hover:bg-white/30 backdrop-blur-sm rounded-full px-3 py-1.5 transition">
                      Undo
                    </button>
                    <button type="button" onClick={applyColorHighlight} className="text-stone-900 text-xs font-semibold bg-white/90 hover:bg-white rounded-full px-3 py-1.5 transition">
                      Done
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setMode(null)}
                  className="text-white text-xs font-medium bg-white/20 hover:bg-white/30 backdrop-blur-sm rounded-full px-3 py-1.5 transition"
                >
                  Cancel
                </button>
              </span>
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
