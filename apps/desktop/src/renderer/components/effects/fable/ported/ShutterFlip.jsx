import { useState } from 'react'

export default function ShutterFlip({
  slats = 12,
  duration = 620,
  stagger = 32,
}) {
  const [turn, setTurn] = useState(0)
  const width = 336
  const w = width / slats

  const face = (word, i, back) => (
    <span
      className="absolute inset-0 overflow-hidden [backface-visibility:hidden]"
      style={{
        background: back ? '#F1F3F5' : '#FF4A1F',
        color: '#14100F',
        transform: back ? 'rotateY(180deg)' : 'none',
      }}
    >
      <span
        className="absolute inset-y-0 grid place-items-center text-[76px] font-semibold tracking-[-.05em]"
        style={{ left: -i * w, width }}
      >
        {word}
      </span>
    </span>
  )

  return (
    <button aria-label={turn % 2 ? 'Develop' : 'Expose'} onClick={() => setTurn((n) => n + 1)} className="flex h-[176px]" style={{ width }}>
      {Array.from({ length: slats }, (_, i) => (
        <span key={i} className="relative block h-full [perspective:700px]" style={{ width: w + 0.4 }}>
          <span
            className="absolute inset-0 block [transform-style:preserve-3d]"
            style={{
              transform: `rotateY(${turn * 180}deg)`,
              transition: `transform ${duration}ms cubic-bezier(.65, 0, .35, 1) ${i * stagger}ms`,
            }}
          >
            {face('Expose', i, false)}
            {face('Develop', i, true)}
          </span>
        </span>
      ))}
    </button>
  )
}
