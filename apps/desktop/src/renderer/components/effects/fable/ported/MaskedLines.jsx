import { useEffect, useState } from 'react'

export default function MaskedLines({
  duration = 820,
  stagger = 90,
  tilt = 6,
  size = 40,
}) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const id = setTimeout(() => setShown(true), 60)
    return () => clearTimeout(id)
  }, [])
  const replay = () => {
    setShown(false)
    setTimeout(() => setShown(true), 320)
  }

  return (
    <button onClick={replay} className="px-4 py-8 text-left font-semibold tracking-[-.02em] text-[#F1F3F5]" style={{ fontSize: size, lineHeight: 1.18 }}>
      {['先看见', '再挑出来', '最后带走'].map((line, i) => (
        <span key={line} className="block overflow-hidden">
          <span
            className="block origin-top-left"
            style={{
              transform: shown ? 'none' : `translateY(108%) rotate(${tilt}deg)`,
              transition: shown
                ? `transform ${duration}ms cubic-bezier(.16, 1, .3, 1) ${i * stagger}ms`
                : 'transform 260ms cubic-bezier(.7, 0, .84, 0)',
            }}
          >
            {line}
          </span>
        </span>
      ))}
    </button>
  )
}
