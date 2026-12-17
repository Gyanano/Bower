import { useRef, useState } from 'react'

const TILES = ['#F1F3F5', '#2B56F5', '#FF5237', '#F1F3F5', '#1FA88A', '#8A9098', '#F1F3F5']

export default function MagnifyDock({
  grow = 0.9,
  spread = 58,
  base = 34,
}) {
  const bar = useRef(null)
  const [x, setX] = useState(null)

  const track = (e) => {
    const box = bar.current.getBoundingClientRect()
    setX((e.clientX - box.left - box.width / 2) * (bar.current.offsetWidth / box.width))
  }
  const sizeOf = (i) => {
    if (x === null) return base
    const center = (i - (TILES.length - 1) / 2) * (base + 9)
    return base * (1 + grow * Math.exp(-(((center - x) / spread) ** 2)))
  }

  return (
    <div
      ref={bar}
      onPointerMove={track}
      onPointerLeave={() => setX(null)}
      className="flex items-end gap-[9px] rounded-[18px] bg-[#25282C] px-[11px] pb-[11px]"
      style={{ height: base + 22 }}
    >
      {TILES.map((color, i) => (
        <button
          key={i}
          aria-label={`应用 ${i + 1}`}
          className="shrink-0"
          style={{
            width: sizeOf(i),
            height: sizeOf(i),
            borderRadius: sizeOf(i) * 0.25,
            background: color,
            transition: `width ${x === null ? 260 : 70}ms ease-out, height ${x === null ? 260 : 70}ms ease-out`,
          }}
        />
      ))}
    </div>
  )
}
