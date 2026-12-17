import { useState } from 'react'

const READINGS = [1284, 1931, 2047, 3608]

export default function Odometer({
  duration = 900,
  stagger = 70,
  size = 84,
}) {
  const [index, setIndex] = useState(0)
  const digits = String(READINGS[index]).split('').map(Number)

  return (
    <button
      onClick={() => setIndex((i) => (i + 1) % READINGS.length)}
      aria-label={`读数 ${READINGS[index]}，点一下换一个`}
      className="flex overflow-hidden px-3 font-semibold tabular-nums tracking-[-.04em] text-[#F1F3F5]"
      style={{ fontSize: size, height: size * 1.1, lineHeight: 1.1 }}
    >
      {digits.map((digit, i) => (
        <span
          key={i}
          className="block"
          style={{
            transform: `translateY(${-digit * 10}%)`,
            transition: `transform ${duration}ms cubic-bezier(.16, 1, .3, 1) ${i * stagger}ms`,
            height: '1000%',
          }}
        >
          {Array.from({ length: 10 }, (_, n) => (
            <span key={n} className="block h-[10%]">{n}</span>
          ))}
        </span>
      ))}
    </button>
  )
}
