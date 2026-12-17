import { useState } from 'react'

const LEVELS = [0.18, 0.46, 0.72, 1]

export default function TickRing({
  ticks = 60,
  sweep = 700,
  length = 16,
}) {
  const [level, setLevel] = useState(0)
  const value = LEVELS[level]

  return (
    <button
      onClick={() => setLevel((n) => (n + 1) % LEVELS.length)}
      aria-label={`进度 ${Math.round(value * 100)}%`}
      className="relative grid h-[184px] w-[184px] place-items-center"
    >
      <svg viewBox="0 0 184 184" className="absolute inset-0">
        {Array.from({ length: ticks }, (_, i) => {
          const on = i / ticks < value
          return (
            <line
              key={i}
              x1="92" x2="92" y1="6" y2={6 + length}
              stroke={on ? '#F1F3F5' : '#33373C'}
              strokeWidth="2.2"
              transform={`rotate(${(i / ticks) * 360} 92 92)`}
              style={{ transition: `stroke 160ms linear ${(i / ticks) * sweep}ms` }}
            />
          )
        })}
      </svg>
      <span className="text-[40px] font-semibold tabular-nums tracking-[-.04em] text-[#F1F3F5]">
        {Math.round(value * 100)}
      </span>
    </button>
  )
}
