// Lightweight inline poker glossary tooltips for beginners.
// Highlights known jargon terms (whole word, case-insensitive, first occurrence per block)
// with a subtle amber dotted underline. Clicking/tapping pins the tooltip (click outside
// closes it); hovering works too on desktop. Pure React nodes — zero HTML injection.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

type TermDef = {
  id: string
  /** Regex source fragment (without outer capturing group); longest patterns placed first. */
  pattern: string
}

// Sorted longest-first so compound terms ("frappe sa range", "value mince", "check-raise", …)
// always win over shorter substrings ("range", "value", "raise").
const TERMS: TermDef[] = [
  { id: 'hitRange', pattern: '(?:frappe|touche)\\s+(?:sa|la|son|ta|notre)\\s+range|hits?\\s+(?:their|the|your|his|her)\\s+range|conecta\\s+con\\s+(?:su|el|tu)\\s+rango' },
  { id: 'cotesImplicites', pattern: 'cotes?\\s+implicites?|implied\\s+odds|odds\\s+impl[ií]citas' },
  { id: 'potControl', pattern: 'contr[oô]le\\s+du\\s+pot|pot\\s+control|control\\s+del\\s+bote' },
  { id: 'foldEquity', pattern: 'fold\\s+equity' },
  { id: 'thinValue', pattern: 'value\\s+mince|thin\\s+value|valor\\s+fino' },
  { id: 'checkRaise', pattern: 'check[\\s/-]raise' },
  { id: 'checkBack', pattern: 'check[\\s/-]back' },
  { id: 'checkFold', pattern: 'check[\\s/-]fold' },
  { id: 'checkCall', pattern: 'check[\\s/-]call' },
  { id: 'bluffCatch', pattern: 'bluff[\\s-]catch(?:er)?' },
  { id: 'semiBluff', pattern: 'semi[\\s-]bluffs?|semifarol(?:es)?' },
  { id: 'jamOrFold', pattern: 'jam[\\s-]or[\\s-]fold|jams?|shoves?' },
  { id: 'donkLead', pattern: 'donk\\s+lead|donk(?:\\s+bet)?' },
  { id: 'setMine', pattern: 'set[\\s-]min(?:er|ing|ear|e)' },
  { id: 'topPair', pattern: 'top\\s+paire?|top\\s+pair|pareja\\s+m[aá]xima' },
  { id: 'underpair', pattern: 'sous[\\s-]paire|underpair' },
  { id: 'overpair', pattern: 'over[\\s-]?paires?|overpairs?' },
  { id: 'valueBet', pattern: 'value[\\s-]bet(?:s|ter|ting)?|value' },
  { id: 'fiveBet', pattern: '5[\\s-]bet(?:s|teur|tor|ting)?' },
  { id: 'fourBet', pattern: '4[\\s-]bet(?:s|teur|tor|ting)?' },
  { id: 'threeBet', pattern: '3[\\s-]bet(?:s|teur|tor|ting)?' },
  { id: 'cBet', pattern: 'c[\\s-]bet(?:s|ter|ting)?' },
  { id: 'barrel', pattern: '(?:[23][\\s-])?barrels?' },
  { id: 'slowplay', pattern: 'slow[\\s-]?play(?:er|ing)?|pi[eè]ges?|trap' },
  { id: 'polarize', pattern: 'polaris(?:e|er|ée|é|es)|polariz(?:e|ed|es|o|ar)' },
  { id: 'overcard', pattern: 'overcards?' },
  { id: 'blocker', pattern: 'bloqueurs?|blockers?|bloqueador(?:es)?' },
  { id: 'multiway', pattern: 'multi[\\s-]?way' },
  { id: 'showdown', pattern: 'abattage|showdown' },
  { id: 'backdoor', pattern: 'backdoor' },
  { id: 'runout', pattern: 'run[\\s-]?outs?' },
  { id: 'squeeze', pattern: 'squeezes?' },
  { id: 'capped', pattern: 'plafonn[eé]es?|cap[eé]es?|capped|limitad[oa]s?' },
  { id: 'kicker', pattern: 'kickers?' },
  { id: 'solver', pattern: 'solvers?' },
  { id: 'ranges', pattern: 'ranges?|rangos?' },
  { id: 'equity', pattern: '[eé]quit[eé]|equity' },
  { id: 'limp', pattern: 'limpeurs?|limpers?|limps?' },
  { id: 'float', pattern: 'floats?|floater' },
  { id: 'brick', pattern: 'briques?|bricks?|ladrillos?' },
  { id: 'board', pattern: 'boards?' },
  { id: 'nuts', pattern: 'nuts' },
  { id: 'outs', pattern: 'outs' },
  { id: 'gto', pattern: 'GTO' },
  { id: 'spr', pattern: 'SPR' },
  { id: 'icm', pattern: 'ICM' },
  { id: 'ev', pattern: 'EV' },
]

// Explicit static calls so i18n-lint registers every glossary key as used.
function defOf(t: (k: string) => string, id: string): string {
  switch (id) {
    case 'squeeze': return t('glossary.squeeze')
    case 'ranges': return t('glossary.range')
    case 'hitRange': return t('glossary.hitRange')
    case 'capped': return t('glossary.capped')
    case 'nuts': return t('glossary.nuts')
    case 'potControl': return t('glossary.potControl')
    case 'semiBluff': return t('glossary.semiBluff')
    case 'bluffCatch': return t('glossary.bluffCatch')
    case 'threeBet': return t('glossary.threeBet')
    case 'fourBet': return t('glossary.fourBet')
    case 'fiveBet': return t('glossary.fiveBet')
    case 'cBet': return t('glossary.cbet')
    case 'barrel': return t('glossary.barrel')
    case 'donkLead': return t('glossary.donk')
    case 'spr': return t('glossary.spr')
    case 'icm': return t('glossary.icm')
    case 'setMine': return t('glossary.setMine')
    case 'valueBet': return t('glossary.value')
    case 'thinValue': return t('glossary.thinValue')
    case 'equity': return t('glossary.equity')
    case 'outs': return t('glossary.outs')
    case 'cotesImplicites': return t('glossary.impliedOdds')
    case 'foldEquity': return t('glossary.foldEquity')
    case 'polarize': return t('glossary.polarize')
    case 'limp': return t('glossary.limp')
    case 'jamOrFold': return t('glossary.jam')
    case 'multiway': return t('glossary.multiway')
    case 'showdown': return t('glossary.showdown')
    case 'checkRaise': return t('glossary.checkRaise')
    case 'checkBack': return t('glossary.checkBack')
    case 'checkFold': return t('glossary.checkFold')
    case 'checkCall': return t('glossary.checkCall')
    case 'gto': return t('glossary.gto')
    case 'ev': return t('glossary.ev')
    case 'overcard': return t('glossary.overcard')
    case 'blocker': return t('glossary.blocker')
    case 'solver': return t('glossary.solver')
    case 'kicker': return t('glossary.kicker')
    case 'underpair': return t('glossary.underpair')
    case 'topPair': return t('glossary.topPair')
    case 'overpair': return t('glossary.overpair')
    case 'slowplay': return t('glossary.slowplay')
    case 'float': return t('glossary.float')
    case 'brick': return t('glossary.brick')
    case 'runout': return t('glossary.runout')
    case 'board': return t('glossary.board')
    case 'backdoor': return t('glossary.backdoor')
    default: return ''
  }
}

// Unicode-aware word boundaries so French/Spanish accents ("équité", "capée") never break matching.
const COMBINED = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${TERMS.map(t => `(?<g_${t.id}>${t.pattern})`).join('|')})(?![\\p{L}\\p{N}])`,
  'giu',
)

function Term({ label, tip }: { label: string; tip: string }) {
  const ref = useRef<HTMLSpanElement | null>(null)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const [pinned, setPinned] = useState(false)
  const open = rect !== null

  const show = () => { if (ref.current) setRect(ref.current.getBoundingClientRect()) }
  const close = () => { setPinned(false); setRect(null) }

  useEffect(() => {
    if (!open) return
    const onScroll = () => close()
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  const posStyle = rect ? (() => {
    const w = 250
    const left = Math.max(10, Math.min(window.innerWidth - w - 10, rect.left + rect.width / 2 - w / 2))
    const spaceBelow = window.innerHeight - rect.bottom
    const showAbove = rect.top > 110 || rect.top >= spaceBelow
    return {
      left,
      width: w,
      ...(showAbove ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
    }
  })() : undefined

  return (
    <>
      <span
        ref={ref}
        role="button"
        tabIndex={0}
        onMouseEnter={show}
        onMouseLeave={() => { if (!pinned) setRect(null) }}
        onFocus={show}
        onBlur={() => { if (!pinned) setRect(null) }}
        onClick={e => {
          e.stopPropagation()
          if (pinned) close()
          else { setPinned(true); show() }
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault(); e.stopPropagation()
            if (pinned) close()
            else { setPinned(true); show() }
          } else if (e.key === 'Escape') {
            close()
          }
        }}
        className={`border-b border-dotted border-amber-300/75 text-inherit cursor-pointer rounded-sm px-[1px] transition-colors ${pinned ? 'bg-amber-300/20' : 'hover:bg-amber-300/15 focus:bg-amber-300/15'} focus:outline-none focus-visible:ring-1 focus-visible:ring-amber-300/60`}
      >
        {label}
      </span>
      {open && posStyle && createPortal(
        <div
          role="tooltip"
          style={posStyle}
          className="fixed z-[300] pointer-events-none rounded-xl border border-amber-400/50 bg-[#0a1020]/98 px-3 py-2 shadow-[0_12px_32px_rgba(0,0,0,0.82)] text-[11.5px] leading-snug text-white/92"
        >
          <p className="font-black text-amber-300 text-[10px] uppercase tracking-wider mb-0.5">{label}</p>
          <p>{tip}</p>
        </div>,
        document.body,
      )}
    </>
  )
}

/**
 * Renders text with subtle clickable/hoverable amber dotted underlines and short
 * beginner-friendly tooltips on the first occurrence of each poker term.
 * Pass a shared `seen` Set across sibling paragraphs in the same card to avoid repetition.
 */
export function GlossaryText({ text, seen }: { text: string; seen?: Set<string> }) {
  const { t } = useTranslation()
  if (!text) return null
  const used = seen ?? new Set<string>()
  const parts: ReactNode[] = []
  let last = 0
  COMBINED.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = COMBINED.exec(text)) !== null) {
    const groups = m.groups
    if (!groups) continue
    const termId = Object.keys(groups).find(k => groups[k] !== undefined)?.slice(2)
    if (!termId || used.has(termId)) continue
    used.add(termId)
    if (m.index > last) parts.push(text.slice(last, m.index))
    parts.push(<Term key={`${termId}-${m.index}`} label={m[0]} tip={defOf(t, termId)} />)
    last = m.index + m[0].length
  }
  if (parts.length === 0) return <>{text}</>
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}
