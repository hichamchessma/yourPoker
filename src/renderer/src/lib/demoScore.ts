// The landing demo's result (3 free hands, no account), kept on this browser. Tiny and engine-free
// on purpose: /auth reads it to greet the visitor with THEIR score without loading the coach.
export const DEMO_HANDS = 3
export const DEMO_LS_KEY = 'yourpoker_demo_v2'

export interface DemoHand { score: number; loss: number; net: number }

export function readDemo(): DemoHand[] {
  try {
    const r = JSON.parse(localStorage.getItem(DEMO_LS_KEY) || '[]')
    return Array.isArray(r) ? r.slice(0, DEMO_HANDS) : []
  } catch { return [] }
}
export function saveDemo(r: DemoHand[]): void {
  try { localStorage.setItem(DEMO_LS_KEY, JSON.stringify(r)) } catch { /* private mode */ }
}

/** The finished demo's report — average score /100 and BB given away — or null if not finished. */
export function demoSummary(): { score: number; loss: number } | null {
  const r = readDemo()
  if (r.length < DEMO_HANDS) return null
  return { score: Math.round(r.reduce((s, h) => s + h.score, 0) / r.length), loss: Math.round(r.reduce((s, h) => s + h.loss, 0) * 10) / 10 }
}
