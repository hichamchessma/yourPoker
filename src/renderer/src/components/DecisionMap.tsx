import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { motion } from 'framer-motion'
import { ChevronRight, ChevronDown } from 'lucide-react'
import type { TFunction } from 'i18next'
import { TEXTURE_KEY, FAVOR_KEY, type TrainerSpot } from '../lib/spotTrainer'
import { deckCategories } from '../lib/turnProjection'

// "DECISION MAP" — the reasoning path of a spot as connected nodes (step badge + title +
// value), so the logic is memorised at a glance: preflop Position & stack → villain's
// action & profile → verdict → postflop plan; postflop texture → range advantage & SPR →
// action + size → turn scenarios. A row on wide screens, a column on narrow ones.
export interface MapNode { title: string; value: string; tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'gold' }

const TONE: Record<NonNullable<MapNode['tone']>, string> = {
  neutral: '#7cc4ec', good: '#4ade80', warn: '#fbbf24', bad: '#f87171', gold: '#f5c542',
}

export default function DecisionMap({ nodes, accent = '#00d4ff' }: { nodes: MapNode[]; accent?: string }) {
  const { t } = useTranslation()
  return (
    <div className="rounded-xl border border-white/10 bg-black/30 p-3 mt-3">
      <p className="text-[9px] uppercase tracking-[0.2em] font-black mb-2" style={{ color: accent }}>🧭 {t('dmap.title')}</p>
      <div className="flex flex-col md:flex-row md:items-stretch gap-1.5">
        {nodes.map((n, i) => (
          <Fragment key={i}>
            <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.08 }}
              className="flex-1 min-w-0 rounded-lg border px-2.5 py-2"
              style={{ borderColor: TONE[n.tone ?? 'neutral'] + '55', background: TONE[n.tone ?? 'neutral'] + '12' }}>
              <div className="flex items-center gap-1.5 mb-0.5">
                <span className="w-4 h-4 shrink-0 rounded-full text-[9px] font-black flex items-center justify-center"
                  style={{ background: TONE[n.tone ?? 'neutral'], color: '#05070f' }}>{i + 1}</span>
                <span className="text-[9px] uppercase tracking-wider font-bold text-white/50 leading-tight">{n.title}</span>
              </div>
              <p className="text-[11.5px] font-bold leading-snug" style={{ color: TONE[n.tone ?? 'neutral'] }}>{n.value}</p>
            </motion.div>
            {i < nodes.length - 1 && (
              <div className="flex items-center justify-center text-white/30 shrink-0">
                <ChevronDown size={14} className="md:hidden" /><ChevronRight size={14} className="hidden md:block" />
              </div>
            )}
          </Fragment>
        ))}
      </div>
    </div>
  )
}

/** Postflop map of a trainer spot: texture → range advantage & SPR → the line → turn scenarios
 *  (one favourable / brick / trap example card from the same classifier as Turn Projection). */
export function postflopMapNodes(spot: TrainerSpot, t: TFunction, line: string): MapNode[] {
  const hero = spot.seats.find(x => x.isHero)
  const spr = spot.pot > 0 && hero ? hero.stackBB / (spot.pot / spot.bb) : 0
  const cats = deckCategories([spot.hero.c1, spot.hero.c2], spot.board.slice(0, 3))
  const ex = (c: 'aggro' | 'neutral' | 'stop') => { const x = cats.find(d => d.cat === c); return x ? x.card.rank + x.card.suit : '—' }
  return [
    { title: t('dmap.texture'), value: t(TEXTURE_KEY[spot.texture]) },
    { title: t('dmap.rangeSpr'), value: `${t(FAVOR_KEY[spot.favor])} · SPR ${spr.toFixed(1)}`, tone: spot.favor === 'hero' ? 'good' : spot.favor === 'villain' ? 'bad' : 'warn' },
    { title: t('dmap.line'), value: line, tone: 'gold' },
    { title: t('dmap.turns'), value: `🟢 ${ex('aggro')} · 🟡 ${ex('neutral')} · 🔴 ${ex('stop')}` },
  ]
}
