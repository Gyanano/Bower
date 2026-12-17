import { useEffect, useRef } from 'react'

const TILES = ['#F1F3F5', '#2B56F5', '#FF5237', '#F1F3F5', '#1FA88A', '#8A9098', '#F1F3F5']
const GAP = 9

export default function MagnifyDock({
  grow = 0.9,
  spread = 58,
  base = 34,
}) {
  const bar = useRef(null)
  const tiles = useRef([])
  const frame = useRef(0)
  const pointerX = useRef(null)
  const geometry = useRef(null)
  const active = useRef(false)

  const reduceMotion = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  useEffect(() => {
    const clearGeometry = () => {
      geometry.current = null
    }
    window.addEventListener('resize', clearGeometry)
    window.addEventListener('scroll', clearGeometry, true)
    return () => {
      window.removeEventListener('resize', clearGeometry)
      window.removeEventListener('scroll', clearGeometry, true)
      if (frame.current) cancelAnimationFrame(frame.current)
    }
  }, [])

  const flush = () => {
    frame.current = 0
    if (pointerX.current === null || !geometry.current) return
    const box = geometry.current
    const x = (pointerX.current - box.left - box.width / 2) * box.unit
    const reduce = reduceMotion()
    for (let i = 0; i < TILES.length; i += 1) {
      const el = tiles.current[i]
      if (!el) continue
      if (!active.current) el.style.transition = reduce ? 'none' : 'transform 70ms ease-out'
      const center = (i - (TILES.length - 1) / 2) * (base + GAP)
      const scale = 1 + grow * Math.exp(-(((center - x) / spread) ** 2))
      const transform = `translateY(0px) scale(${scale})`
      if (el.style.transform !== transform) el.style.transform = transform
      const z = scale > 1.02 ? String(Math.round(scale * 100)) : '0'
      if (el.style.zIndex !== z) el.style.zIndex = z
    }
    active.current = true
  }

  const track = (e) => {
    pointerX.current = e.clientX
    if (!geometry.current && bar.current) {
      const box = bar.current.getBoundingClientRect()
      if (box.width) {
        geometry.current = {
          left: box.left,
          width: box.width,
          unit: bar.current.offsetWidth / box.width,
        }
      }
    }
    if (!frame.current) frame.current = requestAnimationFrame(flush)
  }

  const leave = () => {
    pointerX.current = null
    geometry.current = null
    if (frame.current) {
      cancelAnimationFrame(frame.current)
      frame.current = 0
    }
    const resetTransition = reduceMotion() ? 'none' : 'transform 260ms ease-out'
    for (let i = 0; i < TILES.length; i += 1) {
      const el = tiles.current[i]
      if (!el) continue
      el.style.transition = resetTransition
      el.style.transform = 'translateY(0px) scale(1)'
      el.style.zIndex = '0'
    }
    active.current = false
  }

  return (
    <div
      ref={bar}
      onPointerMove={track}
      onPointerLeave={leave}
      className="flex items-end rounded-[18px] bg-[#25282C] px-[11px] pb-[11px]"
      style={{ height: base + 22, gap: GAP, overflow: 'visible' }}
    >
      {TILES.map((color, i) => (
        <span
          key={i}
          className="relative block shrink-0"
          style={{ width: base, height: base, flex: `0 0 ${base}px` }}
        >
          <button
            ref={(el) => {
              tiles.current[i] = el
            }}
            type="button"
            aria-label={`应用 ${i + 1}`}
            className="absolute inset-0 z-0 block h-full w-full [transform:translateY(0px)_scale(1)]"
            style={{
              borderRadius: base * 0.25,
              background: color,
              transformOrigin: 'center bottom',
              transition: 'transform 260ms ease-out',
              willChange: 'transform',
            }}
          />
        </span>
      ))}
    </div>
  )
}
