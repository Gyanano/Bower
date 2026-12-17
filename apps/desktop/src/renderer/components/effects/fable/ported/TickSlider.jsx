import { useRef, useState } from 'react'

export default function TickSlider({
  ticks = 41,
  lift = 30,
  spread = 34,
}) {
  const rail = useRef(null)
  const [value, setValue] = useState(0.42)
  const [x, setX] = useState(null)
  const width = 320

  const track = (e) => {
    const box = rail.current.getBoundingClientRect()
    const at = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width))
    setX(at * width)
    if (e.buttons || e.type === 'pointerdown') setValue(at)
  }
  const nudge = (e) => {
    const step = { ArrowLeft: -0.02, ArrowDown: -0.02, ArrowRight: 0.02, ArrowUp: 0.02 }[e.key]
    if (!step) return
    e.preventDefault()
    setValue((v) => Math.min(1, Math.max(0, v + step)))
  }
  const rise = (i) => {
    const focus = x ?? value * width
    const gap = (i / (ticks - 1)) * width - focus
    return 12 + lift * Math.exp(-((gap / spread) ** 2)) * (x === null ? 0.5 : 1)
  }

  return (
    <div className="text-center">
      <output className="mb-4 block text-[34px] font-semibold tabular-nums tracking-[-.04em] text-[#F1F3F5]">{Math.round(value * 100)}</output>
      <div
        ref={rail}
        role="slider"
        tabIndex={0}
        aria-label="数值"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value * 100)}
        onKeyDown={nudge}
        onPointerDown={track}
        onPointerMove={track}
        onPointerLeave={() => setX(null)}
        className="flex h-[72px] cursor-ew-resize touch-none items-end justify-between focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-8 focus-visible:outline-[#F1F3F5]"
        style={{ width }}
      >
        {Array.from({ length: ticks }, (_, i) => (
          <i
            key={i}
            className="w-[2px]"
            style={{
              height: rise(i),
              background: i / (ticks - 1) <= value ? '#F1F3F5' : '#454A50',
              transition: 'height 160ms ease-out',
            }}
          />
        ))}
      </div>
    </div>
  )
}
