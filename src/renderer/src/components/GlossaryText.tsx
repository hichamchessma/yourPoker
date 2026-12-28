// Lightweight inline poker glossary tooltips for beginners.
// Highlights known jargon terms (whole word, case-insensitive, first occurrence per block)
// with a subtle dotted underline. Hovering (desktop) or tapping (mobile) shows a short
// plain-language definition from i18n (`glossary.*`). Pure React nodes — no HTML injection.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

type TermDef = {
  id: string
  /** Regex source fragment (without outer capturing group); longest patterns placed first. */
  pattern: string
}

// Sorted longest-first so compound terms ("check-raise", "semi-bluff", "fold equity", …)
// always win over shorter substrings ("raise", "bluff", "equity").
const TERMS: TermDef[] = [
  { id: 'cotesImplicites', pattern: 'cotes?\\s+implicites?|implied\\s+odds|odds\\s+impl[ií]citas' },
  { id: 'potControl', pattern: 'contr[oô]le\\s+du\\s+pot|pot\\s+control|control\\s+del\\s+bote' },
  { id: 'foldEquity', pattern: 'fold\\s+equity' },
  { id: 'checkRaise', pattern: 'check[\\s-]raise' },
  { id: 'checkBack', pattern: 'check[\\s-]back' },
  { id: 'bluffCatch', pattern: 'bluff[\\s-]catch(?:er)?' },
  { id: 'semiBluff', pattern: 'semi[\\s-]bluffs?|semifarol(?:es)?' },
  { id: 'jamOrFold', pattern: 'jam[\\s-]or[\\s-]fold|jams?|shoves?' },
  { id: 'donkLead', pattern: 'donk\\s+lead|donk(?:\\s+bet)?' },
  { id: 'setMine', pattern: 'set[\\s-]min(?:er|ing|ear|e)' },
  { id: 'valueBet', pattern: 'value[\\s-]bet(?:s|ter|ting)?|value' },
  { id: 'fiveBet', pattern: '5[\\s-]bet(?:s|teur|tor|ting)?' },
  { id: 'fourBet', pattern: '4[\\s-]bet(?:s|teur|tor|ting)?' },
  { id: 'threeBet', pattern: '3[\\s-]bet(?:s|teur|tor|ting)?' },
  { id: 'cBet', pattern: 'c[\\s-]bet(?:s|ter|ting)?' },
  { id: 'barrel', pattern: '(?:[23][\\s-])?barrels?' },
  { id: 'polarize', pattern: 'polaris(?:e|er|ée|é|es)|polariz(?:e|ed|es|o|ar)' },
  { id: 'multiway', pattern: 'multi[\\s-]?way' },
  { id: 'showdown', pattern: 'abattage|showdown' },
  { id: 'squeeze', pattern: 'squeezes?' },
  { id: 'capped', pattern: 'plafonn[eé]es?|cap[eé]es?|capped|limitad[oa]s?' },
  { id: 'ranges', pattern: 'ranges?|rangos?' },
  { id: 'equity', pattern: '[eé]quit[eé]|equity' },
  { id: 'limp', pattern: 'limpeurs?|limpers?|limps?' },
  { id: 'nuts', pattern: 'nuts' },
  { id: 'outs', pattern: 'outs' },
  { id: 'spr', pattern: 'SPR' },
  { id: 'icm', pattern: 'ICM' },
]

// Explicit static calls so i18n-lint registers every glossary key as used.
function defOf(t: (k: string) => string, id: string): string {
  switch (id) {
    case 'squeeze': return t('glossary.squeeze')
    case 'ranges': return t('glossary.range')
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
  const open = rect !== null

  const show = () => { if (ref.current) setRect(ref.current.getBoundingClientRect()) }
  const hide = () => setRect(null)

  useEffect(() => {
    if (!open) return
    const close = () => setRect(null)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  const posStyle = rect ? (() => {
    const w = 240
    const left = Math.max(10, Math.min(window.innerWidth - w - 10, rect.left + rect.width / 2 - w / 2))
    const showAbove = rect.top > 110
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
        tabIndex={0}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={e => { e.stopPropagation(); open ? hide() : show() }}
        className="border-b border-dotted border-amber-300/60 text-inherit cursor-help rounded-sm hover:bg-amber-300/15 focus:bg-amber-300/15 focus:outline-none transition-colors"
      >
        {label}
      </span>
      {open && posStyle && createPortal(
        <div
          role="tooltip"
          style={posStyle}
          className="fixed z-[300] pointer-events-none rounded-xl border border-amber-400/45 bg-[#0a1020]/98 px-3 py-2 shadow-[0_10px_30px_rgba(0,0,0,0.75)] text-[11.5px] leading-snug text-white/90"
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
 * Renders text with subtle dotted underlines and beginner-friendly hover/tap tooltips
 * for the first occurrence of each poker term. Pass a shared `seen` Set across sibling
 * paragraphs in the same card to avoid underlining the same word repeatedly.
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
