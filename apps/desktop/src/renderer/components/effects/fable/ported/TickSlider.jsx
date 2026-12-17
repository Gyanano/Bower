import { useLayoutEffect, useMemo, useRef, useState } from 'react'

const TEXT = {
  zh: {
    aria: "数值"
  },
  en: {
    aria: "Value"
  },
  ja: {
    aria: "値"
  }
}

const WIDTH = 320
const FLOOR = 12
const LIT = '#F1F3F5'
const DIM = '#454A50'

// Tick height in px. Ticks near the pointer rise; with the pointer away, ticks around the
// value rise half as much.
function heightOf(i, { ticks, lift, spread }, focus, hovering) {
  const gap = (i / (ticks - 1)) * WIDTH - focus
  return FLOOR + lift * Math.exp(-((gap / spread) ** 2)) * (hovering ? 1 : 0.5)
}

const clamp = (v) => Math.min(1, Math.max(0, v))

// Reduced motion: the OS setting, or a page rule that switches transitions off for this element.
function calm(el) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return true
  return getComputedStyle(el).transitionProperty === 'none'
}

function TickSlider({
  locale = 'zh',
  ticks = 41,
  lift = 30,
  spread = 34,
}) {
  const t = TEXT[locale] ?? TEXT.zh
  const rail = useRef(null)
  const value = useRef(0.42)
  // { x, press } while the pointer is over the rail, otherwise null.
  const pointer = useRef(null)
  const frame = useRef(0)
  // Rail position on screen, measured once per hover; reading it every frame would force style work.
  const where = useRef(null)
  const hover = useRef(null)
  // Reduced-motion flag, checked once per hover or focus rather than on every frame.
  const still = useRef(undefined)
  const written = useRef([])
  // Animated tick heights and the time of the last frame; the frame loop eases them toward their targets.
  const heights = useRef([])
  const clock = useRef(0)
  const [shown, setShown] = useState(Math.round(value.current * 100))
  const config = { ticks, lift, spread }
  const settings = useRef(config)
  settings.current = config

  // Every tick keeps a fixed height and is scaled with transform, so moving the pointer never
  // triggers layout. Heights ease toward their targets (about 160 ms) and styles are written
  // only when they change. Returns true while any tick is still moving.
  const paint = (x, now, snap) => {
    const el = rail.current
    if (!el) return false
    const cfg = settings.current
    const top = FLOOR + cfg.lift
    const focus = x ?? value.current * WIDTH
    const bars = el.children
    const step = snap ? 1 : 1 - Math.exp(-Math.min(64, Math.max(0, now - clock.current)) / 45)
    clock.current = now
    let moving = false
    for (let i = 0; i < bars.length; i++) {
      const target = heightOf(i, cfg, focus, x !== null)
      let h = heights.current[i] ?? target
      h += (target - h) * step
      if (Math.abs(target - h) < 0.05) h = target
      else moving = true
      heights.current[i] = h
      const scale = `scaleY(${(h / top).toFixed(4)})`
      const color = i / (cfg.ticks - 1) <= value.current ? LIT : DIM
      const last = written.current[i] ?? (written.current[i] = [])
      if (last[0] !== scale) bars[i].style.transform = last[0] = scale
      if (last[1] !== color) bars[i].style.background = last[1] = color
    }
    return moving
  }

  const draw = (now) => {
    frame.current = 0
    const el = rail.current
    if (!el) return
    let x = null
    if (pointer.current) {
      if (!where.current) {
        const box = el.getBoundingClientRect()
        where.current = { left: box.left, width: box.width }
      }
      if (where.current.width) {
        const at = clamp((pointer.current.x - where.current.left) / where.current.width)
        x = at * WIDTH
        if (pointer.current.press) {
          value.current = at
          setShown(Math.round(at * 100))
        }
      }
    }
    hover.current = x
    still.current ??= calm(el)
    if (paint(x, now, still.current)) frame.current = requestAnimationFrame(draw)
  }
  const schedule = () => {
    if (frame.current) return
    clock.current = performance.now()
    frame.current = requestAnimationFrame(draw)
  }

  const track = (press) => (e) => {
    pointer.current = { x: e.clientX, press: press || e.buttons !== 0 }
    schedule()
  }
  const nudge = (e) => {
    const step = { ArrowLeft: -0.02, ArrowDown: -0.02, ArrowRight: 0.02, ArrowUp: 0.02 }[e.key]
    if (!step) return
    e.preventDefault()
    value.current = clamp(value.current + step)
    setShown(Math.round(value.current * 100))
    schedule()
  }

  // React renders the ticks only when a parameter changes; the frame loop handles the rest.
  const bars = useMemo(() => {
    const top = FLOOR + lift
    const focus = value.current * WIDTH
    return Array.from({ length: ticks }, (_, i) => (
      <i
        key={i}
        className="w-[2px] origin-bottom"
        style={{
          height: top,
          transform: `scaleY(${(heightOf(i, { ticks, lift, spread }, focus, false) / top).toFixed(4)})`,
          background: i / (ticks - 1) <= value.current ? LIT : DIM,
        }}
      />
    ))
  }, [ticks, lift, spread])

  // After a parameter change React has rewritten the tick styles, so repaint the live state.
  useLayoutEffect(() => {
    written.current = []
    heights.current = []
    paint(hover.current, performance.now(), true)
  }, [bars])
  useLayoutEffect(() => {
    const moved = () => {
      where.current = null
    }
    window.addEventListener('scroll', moved, { capture: true, passive: true })
    window.addEventListener('resize', moved)
    return () => {
      window.removeEventListener('scroll', moved, { capture: true })
      window.removeEventListener('resize', moved)
      cancelAnimationFrame(frame.current)
    }
  }, [])

  return (
    <div className="text-center">
      <output className="mb-4 block text-[34px] font-semibold tabular-nums tracking-[-.04em] text-[#F1F3F5]">{shown}</output>
      <div
        ref={rail}
        role="slider"
        tabIndex={0}
        aria-label={t.aria}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={shown}
        onKeyDown={nudge}
        onPointerEnter={() => {
          where.current = null
          still.current = undefined
        }}
        onFocus={() => {
          still.current = undefined
        }}
        onPointerDown={track(true)}
        onPointerMove={track(false)}
        onPointerUp={(e) => {
          // Desktop adaptation: release drag state on pointerup so keyboard nudges are not
          // overwritten by the stale pressed pointer position on the next animation frame.
          pointer.current = { x: e.clientX, press: false }
          schedule()
        }}
        onPointerCancel={() => {
          pointer.current = null
          schedule()
        }}
        onPointerLeave={() => {
          pointer.current = null
          schedule()
        }}
        className="flex h-[72px] cursor-ew-resize touch-none items-end justify-between focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-8 focus-visible:outline-[#F1F3F5]"
        style={{ width: WIDTH }}
      >
        {bars}
      </div>
    </div>
  )
}

export default TickSlider
