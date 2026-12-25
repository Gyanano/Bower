import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

const TEXT = {
  zh: { title: '营业收入', from: '区间起点', to: '区间终点', days: (n) => `${n} 天`, tag: 'zh-CN', sign: '¥' },
  en: { title: 'Revenue', from: 'Span start', to: 'Span end', days: (n) => `${n} days`, tag: 'en-US', sign: '$' },
  ja: { title: '売上高', from: '区間の始点', to: '区間の終点', days: (n) => `${n}日間`, tag: 'ja-JP', sign: '¥' },
}

const WIDTH = 344
const HEIGHT = 124
const LAST = 132
const EDGE = 5 // room for the end dots
const FIRST_DAY = Date.UTC(2026, 0, 5)

// 133 days of revenue: a slow climb, a spring dip and day-to-day noise.
const DATA = Array.from({ length: LAST + 1 }, (_, i) => {
  const noise = Math.sin(i * 12.9898) * 43758.5453
  return 41000 + i * 190 + 5200 * Math.sin(i / 11 - 0.6) - 9000 * Math.exp(-(((i - 71) / 9) ** 2)) + ((noise - Math.floor(noise)) - 0.5) * 2600
})
const LOW = Math.min(...DATA)
const HIGH = Math.max(...DATA)

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const xOf = (i) => EDGE + (i / LAST) * (WIDTH - EDGE * 2)
const valueAt = (i) => {
  const k = clamp(Math.floor(i), 0, LAST - 1)
  return DATA[k] + (DATA[k + 1] - DATA[k]) * (i - k)
}
const yOf = (value) => 8 + (1 - (value - LOW) / (HIGH - LOW)) * (HEIGHT - 16)
const LINE = DATA.map((v, i) => `${i ? 'L' : 'M'}${xOf(i).toFixed(1)} ${yOf(v).toFixed(1)}`).join('')

const ink = (percent) => `color-mix(in srgb, currentColor ${percent}%, transparent)`
const calm = (el) =>
  Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) || getComputedStyle(el).transitionProperty === 'none'

export default function SpanMeasure({ locale = 'zh', step = 1, glide = 120, dim = 34, stroke = 2 }) {
  const t = TEXT[locale] ?? TEXT.zh
  const plot = useRef(null)
  const parts = useRef({})
  // `at` is what is drawn, `to` is where both ends are heading.
  const live = useRef({ at: [0, LAST], to: [0, LAST], id: 0, last: 0, drag: -1 })
  const [ends, setEnds] = useState([0, LAST])
  const part = (name) => (el) => { parts.current[name] = el }

  const words = useMemo(() => {
    const day = new Intl.DateTimeFormat(t.tag, { month: 'short', day: 'numeric', timeZone: 'UTC' })
    const month = new Intl.DateTimeFormat(t.tag, { month: 'short', timeZone: 'UTC' })
    const number = new Intl.NumberFormat(t.tag, { maximumFractionDigits: 0 })
    return {
      day: (i) => day.format(FIRST_DAY + i * 864e5),
      month: (i) => month.format(FIRST_DAY + i * 864e5),
      money: (v) => t.sign + number.format(Math.round(v / 10) * 10),
    }
  }, [t])

  const draw = useCallback(() => {
    const p = parts.current
    const a = Math.min(...live.current.at)
    const b = Math.max(...live.current.at)
    const [va, vb] = [valueAt(a), valueAt(b)]
    const [xa, xb, ya, yb] = [xOf(a), xOf(b), yOf(va), yOf(vb)].map((n) => n.toFixed(2))
    p.window.setAttribute('x', xa)
    p.window.setAttribute('width', Math.max(0, xb - xa))
    p.level.setAttribute('d', `M${xa} ${ya}H${xb}`)
    p.rise.setAttribute('d', `M${xb} ${ya}V${yb}`)
    // The dots shrink as they meet, so two ends never read as one blob.
    const dot = clamp((xb - xa) / 18, 0.6, 1)
    live.current.at.forEach((i, k) => {
      p[k].style.transform = `translate(${xOf(i).toFixed(2)}px, ${yOf(valueAt(i)).toFixed(2)}px)`
      p[k].lastChild.style.transform = `scale(${dot.toFixed(3)})`
    })
    // Figures follow the pointer, not the easing line: whole days, one amount per date.
    const first = Math.min(...live.current.to)
    const last = Math.max(...live.current.to)
    const change = (DATA[last] / DATA[first] - 1) * 100
    p.change.textContent = `${change < -0.05 ? '−' : change > 0.05 ? '+' : ''}${Math.abs(change).toFixed(1)}%`
    p.money.textContent = `${words.money(DATA[first])} → ${words.money(DATA[last])}`
    p.dates.textContent = `${words.day(first)} – ${words.day(last)}`
    p.days.textContent = t.days(last - first)
  }, [t, words])

  const move = (a, b) => {
    const m = live.current
    m.to = [a, b]
    setEnds((old) => (old[0] === a && old[1] === b ? old : [a, b]))
    if (!glide || calm(plot.current)) {
      m.at = [a, b]
      draw()
      return
    }
    if (m.id) return
    m.last = performance.now()
    const tick = (now) => {
      const k = 1 - Math.exp((-Math.min(64, now - m.last) * 3) / glide)
      m.last = now
      m.at = m.at.map((v, i) => (Math.abs(m.to[i] - v) < 0.02 ? m.to[i] : v + (m.to[i] - v) * k))
      m.id = m.at[0] === m.to[0] && m.at[1] === m.to[1] ? 0 : requestAnimationFrame(tick)
      draw()
    }
    m.id = requestAnimationFrame(tick)
  }

  const read = (e) => {
    const box = plot.current.getBoundingClientRect()
    return clamp((((e.clientX - box.left) / box.width) * WIDTH - EDGE) / (WIDTH - EDGE * 2), 0, 1) * LAST
  }
  const snap = (i) => (i > LAST - step / 2 ? LAST : clamp(Math.round(i / step) * step, 0, LAST))

  // Press near an end to adjust it, anywhere else to start a new span.
  const press = (e) => {
    if (e.button) return
    const m = live.current
    const i = read(e)
    const gap = m.to.map((end) => Math.abs(xOf(end) - xOf(i)))
    const near = gap[1] <= gap[0] ? 1 : 0
    m.drag = 1
    if (gap[near] < 14) m.drag = near
    else move(snap(i), snap(i))
    try {
      plot.current.setPointerCapture(e.pointerId)
    } catch {
      /* scripted pointers cannot be captured */
    }
  }
  const drag = (e) => {
    const m = live.current
    if (m.drag < 0) return
    const next = [...m.to]
    next[m.drag] = snap(read(e))
    move(...next)
  }
  // A press without a drag goes back to the whole period.
  const release = () => {
    const m = live.current
    if (m.drag < 0) return
    m.drag = -1
    const [a, b] = m.to
    if (a === b) {
      move(0, LAST)
    } else if (a > b) {
      m.at.reverse()
      move(b, a)
    }
  }
  const nudge = (k) => (e) => {
    const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key]
    if (e.key === 'Escape') move(0, LAST)
    if (!by) return
    e.preventDefault()
    const next = [...live.current.to]
    next[k] = snap(next[k] + by * step * (e.shiftKey ? 7 : 1))
    if (next[0] < next[1]) move(...next)
  }

  useLayoutEffect(draw, [draw])
  useEffect(() => () => cancelAnimationFrame(live.current.id), [])

  return (
    <div style={{ width: WIDTH }}>
      <div className="flex items-end justify-between">
        <div>
          <div className="text-[13px] leading-5" style={{ color: ink(62) }}>{t.title}</div>
          <output ref={part('change')} className="block text-[36px] font-semibold leading-[42px] tracking-[-.035em] tabular-nums" />
        </div>
        <div className="pb-1 text-right text-[13px] leading-5 tabular-nums">
          <div ref={part('money')} />
          <div style={{ color: ink(62) }}>
            <span ref={part('dates')} />
            <span ref={part('days')} className="ml-2.5" />
          </div>
        </div>
      </div>
      <div
        ref={plot}
        onPointerDown={press}
        onPointerMove={drag}
        onPointerUp={release}
        onPointerCancel={release}
        className="relative mt-3 cursor-crosshair touch-pan-y select-none"
        style={{ height: HEIGHT }}
      >
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="absolute inset-0 h-full w-full overflow-visible" fill="none" stroke="currentColor" aria-hidden>
          <clipPath id="span-measure-window">
            <rect ref={part('window')} y="-10" height={HEIGHT + 20} />
          </clipPath>
          <path d={LINE} strokeWidth={stroke * 0.75} strokeLinejoin="round" style={{ opacity: dim / 100 }} />
          <path ref={part('level')} strokeDasharray="2 4" style={{ opacity: 0.55 }} />
          <path ref={part('rise')} strokeWidth="1" />
          <path d={LINE} strokeWidth={stroke} strokeLinejoin="round" clipPath="url(#span-measure-window)" />
        </svg>
        {[0, 1].map((k) => (
          <div
            key={k}
            ref={part(k)}
            role="slider"
            tabIndex={0}
            aria-label={k ? t.to : t.from}
            aria-valuemin={0}
            aria-valuemax={LAST}
            aria-valuenow={ends[k]}
            aria-valuetext={`${words.day(ends[k])}, ${words.money(DATA[ends[k]])}`}
            onKeyDown={nudge(k)}
            className="group absolute left-0 top-0 -ml-[12px] -mt-[12px] grid h-6 w-6 cursor-ew-resize place-items-center rounded-full !outline-offset-[-2px]"
          >
            <i className="absolute inset-0 scale-50 rounded-full bg-current opacity-0 transition-[opacity,transform] duration-200 group-hover:scale-100 group-hover:opacity-20" />
            <i className="h-[10px] w-[10px] rounded-full bg-current" />
          </div>
        ))}
      </div>
      <div className="relative mt-2 h-4 text-[12px] leading-4" style={{ color: ink(56) }} aria-hidden>
        {[0, 27, 55, 86, 116].map((i) => (
          <span key={i} className={`absolute whitespace-nowrap ${i ? '-translate-x-1/2' : ''}`} style={{ left: i ? xOf(i) : 0 }}>{words.month(i)}</span>
        ))}
      </div>
    </div>
  )
}
