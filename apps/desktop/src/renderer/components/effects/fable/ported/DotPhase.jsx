export default function DotPhase({
  grid = 7,
  period = 1400,
  gap = 12,
  twist = 1,
}) {
  const middle = (grid - 1) / 2

  return (
    <div role="status" aria-label="加载中" className="grid" style={{ gridTemplateColumns: `repeat(${grid}, 12px)`, gap }}>
      <style>{`
        @keyframes dot-phase {
          0%, 100% { opacity: .16; transform: scale(.36) }
          50% { opacity: 1; transform: scale(1) }
        }
      `}</style>
      {Array.from({ length: grid * grid }, (_, i) => {
        const x = (i % grid) - middle
        const y = Math.floor(i / grid) - middle
        const phase = Math.hypot(x, y) / grid + (twist * Math.atan2(y, x)) / (Math.PI * 2)
        return (
          <span
            key={i}
            className="h-3 w-3 rounded-full bg-[#F1F3F5]"
            style={{ animation: `dot-phase ${period}ms ease-in-out ${-phase * period}ms infinite` }}
          />
        )
      })}
    </div>
  )
}
