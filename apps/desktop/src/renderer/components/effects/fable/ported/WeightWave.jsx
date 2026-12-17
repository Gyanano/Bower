import { useRef, useState } from 'react'

// 需要可变字重字体。字宽不随字重变化的字体（如 Host Grotesk）不会抖动。
export default function WeightWave({
  peak = 800,
  rest = 300,
  spread = 64,
  size = 64,
}) {
  const row = useRef(null)
  // 每个字离指针多远。指针不在上面时是 null
  const [gaps, setGaps] = useState(null)

  const track = (e) => {
    const box = row.current.getBoundingClientRect()
    const x = (e.clientX - box.left) * (row.current.offsetWidth / box.width)
    setGaps([...row.current.children].map((glyph) => glyph.offsetLeft + glyph.offsetWidth / 2 - x))
  }
  const weightAt = (i) => (gaps ? rest + (peak - rest) * Math.exp(-((gaps[i] / spread) ** 2)) : rest)

  return (
    <div onPointerMove={track} onPointerLeave={() => setGaps(null)} className="px-4 py-16">
      <div ref={row} className="relative flex tracking-[-.03em] text-[#F1F3F5]" style={{ fontSize: size, lineHeight: 1 }}>
        {[...'Darkroom'].map((glyph, i) => (
          <span
            key={i}
            style={{
              fontWeight: Math.round(weightAt(i)),
              transition: `font-weight ${gaps ? 90 : 480}ms ease-out`,
            }}
          >
            {glyph}
          </span>
        ))}
      </div>
    </div>
  )
}
