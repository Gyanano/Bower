import { useEffect, useLayoutEffect, useRef, useState } from 'react'

const TEXT = {
  zh: {
    title: '附件',
    files: ['合同终稿.pdf', '春季画册.key', '访谈录音 03.m4a', '预算表.xlsx'],
    remove: (name) => `移除 ${name}`,
    undo: '撤销',
    add: '添加附件',
  },
  en: {
    title: 'Attachments',
    files: ['Final contract.pdf', 'Spring lookbook.key', 'Interview recording 03.m4a', 'Budget.xlsx'],
    remove: (name) => `Remove ${name}`,
    undo: 'Undo',
    add: 'Add attachment',
  },
  ja: {
    title: '添付ファイル',
    files: ['契約書 最終版.pdf', '春のルックブック.key', 'インタビュー録音 03.m4a', '予算表.xlsx'],
    remove: (name) => `${name} を外す`,
    undo: '元に戻す',
    add: 'ファイルを追加',
  },
}

const SIZES = [2.4, 86, 41, 0.3]
const ROW = 43
const EASE = 'cubic-bezier(.32, .72, 0, 1)'

const ink = (percent) => `color-mix(in srgb, currentColor ${percent}%, transparent)`
const calm = (el) =>
  Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) || getComputedStyle(el).transitionProperty === 'none'

export default function UndoSeam({ locale = 'zh', wait = 5, seam = 28, close = 420 }) {
  const t = TEXT[locale] ?? TEXT.zh
  // kept, seam (removed, can be undone) or gone
  const [state, setState] = useState(() => SIZES.map(() => 'kept'))
  const root = useRef(null)
  const lines = useRef([])
  const undo = useRef([])
  const drop = useRef([])
  const left = useRef(SIZES.map(() => 0)) // share of the undo time left, 1 to 0
  const held = useRef(-1)
  const next = useRef(null)
  const hand = useRef({ x: 0, y: 0, at: 0 }) // where the pointer last was, and when it moved
  const guard = useRef(0) // no removals by pointer before this time
  const span = useRef(wait)
  span.current = wait

  const put = (i, to) => setState((all) => all.map((s, k) => (k === i ? to : s)))

  const remove = (i) => {
    left.current[i] = 1
    hold(-1)
    next.current = undo.current[i]
    put(i, 'seam')
  }
  const restore = (i) => {
    hold(-1)
    next.current = drop.current[i]
    put(i, 'kept')
  }
  // Focus follows the row once the target is no longer inert.
  useLayoutEffect(() => {
    next.current?.focus({ preventScroll: true })
    next.current = null
  }, [state])

  // Underlined exactly while its clock is stopped by the pointer.
  const hold = (i) => {
    held.current = i
    undo.current.forEach((el, k) => el?.toggleAttribute('data-held', k === i))
  }

  // The undo button opens under a resting pointer, so only a real movement counts as a hover.
  const track = (e) => {
    const h = hand.current
    if (Math.hypot(e.clientX - h.x, e.clientY - h.y) < 3) return
    hand.current = { x: e.clientX, y: e.clientY, at: performance.now() }
    hold(undo.current.findIndex((el) => el?.contains(e.target)))
  }

  // One clock for all open seams. It rests while an undo button is hovered or has keyboard focus,
  // and never closes a gap while the pointer is travelling over the list.
  const ticking = state.includes('seam')
  useEffect(() => {
    if (!ticking) return
    const still = calm(root.current)
    let last = performance.now()
    let id = requestAnimationFrame(function tick(now) {
      const step = Math.min(100, now - last) / 1000 / span.current
      last = now
      const busy = now - hand.current.at < 400
      const over = []
      state.forEach((s, i) => {
        if (s !== 'seam') return
        const paused = held.current === i || undo.current[i].matches(':focus-visible')
        if (!paused) left.current[i] = Math.max(0, left.current[i] - step)
        const share = still ? Math.ceil(left.current[i] * 5) / 5 : left.current[i]
        lines.current[i].style.transform = `scaleX(${share.toFixed(4)})`
        if (!left.current[i] && !busy) over.push(i)
      })
      // Closing a gap slides the next row's button under the pointer: ignore clicks aimed at Undo.
      if (over.length) guard.current = now + 800
      if (over.length) setState((all) => all.map((s, k) => (over.includes(k) && s === 'seam' ? 'gone' : s)))
      else id = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(id)
  }, [state, ticking])

  const count = state.filter((s) => s === 'kept').length
  const total = SIZES.reduce((sum, size, i) => sum + (state[i] === 'kept' ? size : 0), 0)
  const spare = state.indexOf('gone')

  // What leaves goes first; what replaces it follows.
  const fade = (on) => (on ? `opacity ${close * 0.45}ms ease-out ${close * 0.35}ms` : `opacity ${close * 0.3}ms ease-in`)

  return (
    <div ref={root} className="h-[242px] w-[336px]" onPointerMove={track} onPointerLeave={() => { hold(-1); hand.current.at = 0 }}>
      <div className="flex h-8 items-start justify-between text-[13px] leading-5">
        <span className="font-semibold">
          {t.title}
          <span className="ml-2 font-normal tabular-nums" style={{ color: ink(60) }}>{count}/{SIZES.length}</span>
        </span>
        <span aria-live="polite" className="tabular-nums" style={{ color: ink(60) }}>{total.toFixed(1)} MB</span>
      </div>
      <ul className="m-0 -mr-3 list-none p-0">
        {t.files.map((name, i) => {
          const kept = state[i] === 'kept'
          const open = state[i] === 'seam'
          // An open seam takes the place of the hairline below it.
          const above = state.slice(0, i).findLast((s) => s !== 'gone')
          return (
            <li
              key={i}
              className="relative overflow-clip"
              style={{ height: kept ? ROW : open ? seam : 0, transition: `height ${close}ms ${EASE}` }}
            >
              <i className="absolute left-0 right-3 top-0 h-px" style={{ background: ink(14), opacity: kept && above !== 'seam' ? 1 : 0, transition: `opacity ${close / 2}ms` }} />
              {/* The row keeps its height and stays centred, so the two edges close over it. */}
              <div
                inert={!kept}
                className="absolute left-0 right-3 top-1/2 flex items-center"
                style={{ height: ROW, marginTop: -ROW / 2, opacity: kept ? 1 : 0, transition: fade(kept) }}
              >
                <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{name}</span>
                <span className="ml-3 text-[13px] tabular-nums" style={{ color: ink(60) }}>{SIZES[i].toFixed(1)} MB</span>
                <button
                  ref={(el) => { drop.current[i] = el }}
                  type="button"
                  aria-label={t.remove(name)}
                  onClick={(e) => {
                    if (e.detail && performance.now() < guard.current) return
                    hand.current = { x: e.clientX, y: e.clientY, at: 0 }
                    remove(i)
                  }}
                  className="-mr-3 ml-1 grid h-10 w-10 cursor-pointer place-items-center rounded-full opacity-60 transition-opacity duration-150 hover:opacity-100 focus-visible:opacity-100 !outline-offset-[-5px]"
                >
                  <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden>
                    <path d="m4 4 8 8m0-8-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
              <div
                inert={!open}
                className="absolute left-0 right-3 top-1/2 flex items-center text-[12px]"
                style={{ height: seam, marginTop: -seam / 2, opacity: open ? 1 : 0, transition: fade(open) }}
              >
                <span className="w-[158px] truncate leading-4" style={{ color: ink(62) }}>{name}</span>
                {/* The time left to undo. Every line starts and ends at the same place. */}
                <span className="ml-3 h-px flex-1">
                  <i ref={(el) => { lines.current[i] = el }} className="block h-px origin-right bg-current" />
                </span>
                <button
                  ref={(el) => { undo.current[i] = el }}
                  type="button"
                  aria-label={`${t.undo} ${name}`}
                  onClick={(e) => e.detail < 2 && restore(i)}
                  className="-mr-3 h-full cursor-pointer whitespace-nowrap rounded-[4px] px-3 font-semibold leading-none underline-offset-4 data-held:underline !outline-offset-[-2px]"
                >
                  {t.undo}
                </button>
              </div>
            </li>
          )
        })}
      </ul>
      <div className="relative" style={{ opacity: spare < 0 ? 0 : 1, transition: fade(spare >= 0) }} inert={spare < 0}>
        <i className="absolute inset-x-0 top-0 h-px" style={{ background: ink(14), opacity: count || ticking ? 1 : 0 }} />
        <button
          type="button"
          onClick={() => put(spare, 'kept')}
          className="flex h-10 cursor-pointer items-center gap-2 rounded-[4px] pr-2 text-[13px] opacity-70 transition-opacity duration-150 hover:opacity-100"
        >
          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden>
            <path d="M8 2.5v11M2.5 8h11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          {t.add}
        </button>
      </div>
    </div>
  )
}
