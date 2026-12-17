import { useRef, useState } from 'react'

export default function MagneticButton({
  strength = 0.4,
  range = 120,
  settle = 520,
  radius = 14,
}) {
  const field = useRef(null)
  const [pull, setPull] = useState([0, 0])

  const track = (e) => {
    const box = field.current.getBoundingClientRect()
    const unit = field.current.offsetWidth / box.width
    const x = (e.clientX - box.left - box.width / 2) * unit
    const y = (e.clientY - box.top - box.height / 2) * unit
    setPull(Math.hypot(x, y) < range ? [x * strength, y * strength] : [0, 0])
  }
  const attached = pull[0] !== 0 || pull[1] !== 0

  return (
    <div
      ref={field}
      onPointerMove={track}
      onPointerLeave={() => setPull([0, 0])}
      className="grid h-[240px] w-[360px] place-items-center"
    >
      <button
        className="h-14 bg-[#F1F3F5] px-8 text-[17px] font-semibold text-[#121315]"
        style={{
          borderRadius: radius,
          transform: `translate(${pull[0]}px, ${pull[1]}px)`,
          transition: attached
            ? 'transform 120ms ease-out'
            : `transform ${settle}ms cubic-bezier(.2, 1.6, .35, 1)`,
        }}
      >
        <span
          className="inline-block transition-transform duration-200"
          style={{ transform: `translate(${pull[0] * 0.3}px, ${pull[1] * 0.3}px)` }}
        >
          收进暗房
        </span>
      </button>
    </div>
  )
}
