import { useEffect, useState } from 'react'

const POOL = '01<>/{}[]=+*#%&'

export default function DecodeText({
  speed = 46,
  tail = 5,
  size = 26,
}) {
  const text = 'cubic-bezier(.32,.72,0,1)'
  const [round, setRound] = useState(0)
  const [head, setHead] = useState(0)

  useEffect(() => {
    const start = performance.now()
    let frame = 0
    const tick = (now) => {
      const next = (now - start) / speed
      setHead(next)
      if (next < text.length + tail) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [round, speed, tail])

  return (
    <button
      onClick={() => setRound((n) => n + 1)}
      className="whitespace-pre px-4 py-12 font-mono tracking-[-.02em] text-[#F1F3F5]"
      style={{ fontSize: size * 0.9 }}
    >
      {[...text].map((glyph, i) => {
        if (i < head - tail) return <span key={i}>{glyph}</span>
        if (i < head) return <span key={i} className="text-[#7D838B]">{POOL[(i * 7 + Math.floor(head * 3)) % POOL.length]}</span>
        return <span key={i}> </span>
      })}
    </button>
  )
}
