import { useEffect, useMemo, useRef } from 'react'

const TILES = ['#F1F3F5', '#2B56F5', '#FF5237', '#F1F3F5', '#1FA88A', '#8A9098', '#F1F3F5']

const TEXT = {
  zh: {
    app: (n) => `应用 ${n}`
  },
  en: {
    app: (n) => `App ${n}`
  },
  ja: {
    app: (n) => `アプリ ${n}`
  }
}

// Widest the magnified dock may grow, in px. It keeps the dock inside a 400 px artboard.
const ROOM = 392
const GAP = 9
const PAD = 11
const SHELF_RADIUS = 18
// Springs for each tile's scale: quick and without overshoot while following the pointer,
// softer with a slight bounce when the pointer leaves.
const FOLLOW = { stiffness: 900, damping: 60 }
const SETTLE = { stiffness: 260, damping: 23 }

// Target scale of each tile for a pointer at x, in px from the centre of the resting dock.
function targetsAt(x, { grow, spread, pitch }) {
  return TILES.map((_, i) => {
    if (x === null) return 1
    const center = (i - (TILES.length - 1) / 2) * pitch
    return 1 + grow * Math.exp(-(((center - x) / spread) ** 2))
  })
}

// Lay the tiles out edge to edge from their current scales, so a growing tile pushes its
// neighbours instead of covering them. The row and the shelf stay centred.
function layout(scales, dock) {
  const widths = scales.map((s) => s * dock.size)
  const row = widths.reduce((sum, w) => sum + w, 0) + (TILES.length - 1) * dock.gap
  let left = -row / 2
  const tiles = widths.map((w, i) => {
    const center = left + w / 2
    left += w + dock.gap
    return `translateX(${center.toFixed(2)}px) scale(${scales[i].toFixed(4)})`
  })
  const edge = row / 2 + dock.pad
  return { tiles, shelf: [`translateX(${(-edge).toFixed(2)}px)`, `translateX(${edge.toFixed(2)}px)`] }
}

// Reduced motion: the OS setting, or a page rule that switches transitions off for this element.
function calm(el) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return true
  return getComputedStyle(el).transitionProperty === 'none'
}

function MagnifyDock({
  locale = 'zh',
  grow = 0.9,
  spread = 58,
  base = 34,
}) {
  const t = TEXT[locale] ?? TEXT.zh

  const dock = useMemo(() => {
    // If the widest magnified dock would not fit in ROOM, shrink the whole dock evenly,
    // like macOS does when the Dock reaches the edge of the screen.
    const rest = TILES.length * base + (TILES.length - 1) * GAP + 2 * PAD
    const probe = { grow, spread, pitch: base + GAP }
    let extra = 0
    for (let x = -rest / 2; x <= rest / 2; x += 1) {
      const sum = targetsAt(x, probe).reduce((total, s) => total + (s - 1) * base, 0)
      extra = Math.max(extra, sum)
    }
    const fit = Math.min(1, ROOM / (rest + extra))
    return {
      grow,
      size: base * fit,
      gap: GAP * fit,
      pad: PAD * fit,
      pitch: (base + GAP) * fit,
      spread: spread * fit,
      radius: SHELF_RADIUS * fit,
      rest: rest * fit,
      // Each shelf half is long enough to overlap the other at full magnification.
      half: ((rest + extra) * fit) / 2 + SHELF_RADIUS * fit,
    }
  }, [grow, spread, base])

  const root = useRef(null)
  const tiles = useRef([])
  const shelf = useRef([])
  const pointer = useRef(null)
  const frame = useRef(0)
  // Per hover: where the dock sits on screen and whether motion is reduced. Measuring once
  // avoids reading layout on every frame.
  const hover = useRef(null)
  const motion = useRef({
    dock,
    scales: TILES.map(() => 1),
    speeds: TILES.map(() => 0),
    clock: 0,
  })
  motion.current.dock = dock

  // One frame: step every spring toward its target, then write transforms straight to the DOM.
  // Only transform changes, so the dock is never laid out or repainted while it moves.
  const step = (now) => {
    frame.current = 0
    const el = root.current
    if (!el) return
    const m = motion.current
    let x = null
    if (pointer.current !== null) {
      if (!hover.current) {
        const box = el.getBoundingClientRect()
        hover.current = {
          mid: box.left + box.width / 2,
          unit: box.width ? el.offsetWidth / box.width : 0,
          still: calm(el),
        }
      }
      x = (pointer.current - hover.current.mid) * hover.current.unit
    }
    const targets = targetsAt(x, m.dock)
    const still = hover.current ? hover.current.still : (m.still ??= calm(el))
    const spring = x === null ? SETTLE : FOLLOW
    let elapsed = Math.min(64, Math.max(0, now - m.clock)) / 1000
    m.clock = now
    if (still) {
      targets.forEach((target, i) => {
        m.scales[i] = target
        m.speeds[i] = 0
      })
    } else {
      // Small fixed steps keep the spring stable when a frame arrives late.
      while (elapsed > 0) {
        const dt = Math.min(elapsed, 1 / 240)
        elapsed -= dt
        targets.forEach((target, i) => {
          m.speeds[i] += ((target - m.scales[i]) * spring.stiffness - m.speeds[i] * spring.damping) * dt
          m.scales[i] += m.speeds[i] * dt
        })
      }
    }
    let moving = false
    targets.forEach((target, i) => {
      if (Math.abs(target - m.scales[i]) < 0.0005 && Math.abs(m.speeds[i]) < 0.01) {
        m.scales[i] = target
        m.speeds[i] = 0
      } else moving = true
    })
    const { tiles: moves, shelf: edges } = layout(m.scales, m.dock)
    tiles.current.forEach((tile, i) => tile && (tile.style.transform = moves[i]))
    shelf.current.forEach((half, i) => half && (half.style.transform = edges[i]))
    if (moving) frame.current = requestAnimationFrame(step)
  }
  const wake = () => {
    if (frame.current) return
    motion.current.clock = performance.now()
    frame.current = requestAnimationFrame(step)
  }

  // New parameters: React has written the resting layout, so redraw the live state over it.
  useEffect(() => {
    hover.current = null
    wake()
  }, [dock])
  useEffect(() => {
    const moved = () => {
      hover.current = null
    }
    window.addEventListener('scroll', moved, { capture: true, passive: true })
    window.addEventListener('resize', moved)
    return () => {
      window.removeEventListener('scroll', moved, { capture: true })
      window.removeEventListener('resize', moved)
      cancelAnimationFrame(frame.current)
    }
  }, [])

  const rest = layout(TILES.map(() => 1), dock)
  // Keep the hover measurement on leave: the settle animation still needs its reduced-motion flag.
  const leave = () => {
    pointer.current = null
    wake()
  }

  return (
    <div
      ref={root}
      onPointerEnter={() => {
        hover.current = null
        motion.current.still = undefined
      }}
      onPointerMove={(e) => {
        pointer.current = e.clientX
        wake()
      }}
      onPointerLeave={leave}
      onPointerCancel={leave}
      className="relative shrink-0"
      style={{ width: dock.rest, height: dock.size + dock.pad * 2 }}
    >
      {[0, 1].map((i) => (
        <span
          key={i}
          ref={(el) => {
            shelf.current[i] = el
          }}
          aria-hidden="true"
          className="absolute bottom-0 bg-[#25282C]"
          style={{
            left: '50%',
            marginLeft: i ? -dock.half : 0,
            width: dock.half,
            height: dock.size + dock.pad * 2,
            borderRadius: dock.radius,
            transform: rest.shelf[i],
            willChange: 'transform',
          }}
        />
      ))}
      {TILES.map((color, i) => (
        <button
          key={i}
          ref={(el) => {
            tiles.current[i] = el
          }}
          type="button"
          aria-label={t.app(i + 1)}
          className="absolute origin-bottom"
          style={{
            left: '50%',
            bottom: dock.pad,
            width: dock.size,
            height: dock.size,
            marginLeft: -dock.size / 2,
            borderRadius: dock.size * 0.25,
            background: color,
            transform: rest.tiles[i],
            willChange: 'transform',
          }}
        />
      ))}
    </div>
  )
}

export default MagnifyDock
