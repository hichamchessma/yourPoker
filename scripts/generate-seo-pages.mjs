// Generates static, pre-rendered SEO HTML pages directly inside src/renderer/public/
// (served by Vercel BEFORE SPA rewrites so Googlebot indexes full content with zero JS).
// Pulls glossary definitions straight from src/renderer/src/i18n/locales/*.json (no duplication).
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const LOCALES_DIR = path.join(ROOT, 'src/renderer/src/i18n/locales')
const PUBLIC_DIR = path.join(ROOT, 'src/renderer/public')
const GUIDES_DIR = path.join(PUBLIC_DIR, 'guides')
const TODAY = new Date().toISOString().slice(0, 10)

fs.mkdirSync(GUIDES_DIR, { recursive: true })

const fr = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'fr.json'), 'utf8'))
const en = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'en.json'), 'utf8'))
const es = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'es.json'), 'utf8'))

const esc = s => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')

// Human-readable headings for each glossary key per locale
const TERM_LABELS = {
  fr: {
    squeeze: 'Squeeze', range: 'Range', capped: 'Range capée / plafonnée', nuts: 'Nuts',
    potControl: 'Contrôle du pot', semiBluff: 'Semi-bluff', bluffCatch: 'Bluff-catch',
    threeBet: '3-bet', fourBet: '4-bet', fiveBet: '5-bet', cbet: 'C-bet',
    barrel: 'Barrel (2e / 3e barrel)', donk: 'Donk bet / Donk lead', spr: 'SPR (Stack-to-Pot Ratio)',
    icm: 'ICM (Independent Chip Model)', setMine: 'Set-miner', value: 'Value / Value bet',
    equity: 'Équité', outs: 'Outs', impliedOdds: 'Cotes implicites (Implied Odds)',
    foldEquity: 'Fold equity', polarize: 'Polariser / Range polarisée', limp: 'Limp / Limper',
    jam: 'Jam / Shove (All-in)', multiway: 'Multiway', showdown: 'Abattage (Showdown)',
    checkRaise: 'Check-raise', checkBack: 'Check back', hitRange: 'Frapper sa range',
    gto: 'GTO (Game Theory Optimal)', ev: 'EV (Espérance de gain)', overcard: 'Overcard',
    blocker: 'Bloqueur (Blocker)', solver: 'Solver', kicker: 'Kicker',
    underpair: 'Sous-paire (Underpair)', topPair: 'Top paire', overpair: 'Overpaire',
    thinValue: 'Value mince (Thin value)', slowplay: 'Slowplay / Piège (Trap)',
    float: 'Float', brick: 'Brique (Brick)', checkFold: 'Check-fold', checkCall: 'Check-call',
    runout: 'Runout', board: 'Board (Tableau)', backdoor: 'Backdoor',
  },
  en: {
    squeeze: 'Squeeze', range: 'Range', capped: 'Capped range', nuts: 'Nuts',
    potControl: 'Pot control', semiBluff: 'Semi-bluff', bluffCatch: 'Bluff-catch',
    threeBet: '3-bet', fourBet: '4-bet', fiveBet: '5-bet', cbet: 'C-bet',
    barrel: 'Barrel (2nd / 3rd barrel)', donk: 'Donk bet / Donk lead', spr: 'SPR (Stack-to-Pot Ratio)',
    icm: 'ICM (Independent Chip Model)', setMine: 'Set-mining', value: 'Value / Value bet',
    equity: 'Equity', outs: 'Outs', impliedOdds: 'Implied odds',
    foldEquity: 'Fold equity', polarize: 'Polarized range', limp: 'Limp',
    jam: 'Jam / Shove (All-in)', multiway: 'Multiway', showdown: 'Showdown',
    checkRaise: 'Check-raise', checkBack: 'Check back', hitRange: 'Hit their range',
    gto: 'GTO (Game Theory Optimal)', ev: 'EV (Expected Value)', overcard: 'Overcard',
    blocker: 'Blocker', solver: 'Solver', kicker: 'Kicker',
    underpair: 'Underpair', topPair: 'Top pair', overpair: 'Overpair',
    thinValue: 'Thin value', slowplay: 'Slowplay / Trap',
    float: 'Float', brick: 'Brick', checkFold: 'Check-fold', checkCall: 'Check-call',
    runout: 'Runout', board: 'Board', backdoor: 'Backdoor',
  },
  es: {
    squeeze: 'Squeeze', range: 'Rango (Range)', capped: 'Rango limitado (Capped)', nuts: 'Nuts',
    potControl: 'Control del bote', semiBluff: 'Semifarol (Semi-bluff)', bluffCatch: 'Bluff-catch',
    threeBet: '3-bet', fourBet: '4-bet', fiveBet: '5-bet', cbet: 'C-bet',
    barrel: 'Barrel', donk: 'Donk bet', spr: 'SPR (Stack-to-Pot Ratio)',
    icm: 'ICM (Independent Chip Model)', setMine: 'Set-mining', value: 'Valor (Value bet)',
    equity: 'Equity', outs: 'Outs', impliedOdds: 'Odds implícitas',
    foldEquity: 'Fold equity', polarize: 'Rango polarizado', limp: 'Limp',
    jam: 'Jam / Shove (All-in)', multiway: 'Multiway', showdown: 'Showdown',
    checkRaise: 'Check-raise', checkBack: 'Check back', hitRange: 'Conecta con su rango',
    gto: 'GTO (Game Theory Optimal)', ev: 'EV (Valor esperado)', overcard: 'Overcard',
    blocker: 'Bloqueador (Blocker)', solver: 'Solver', kicker: 'Kicker',
    underpair: 'Underpair', topPair: 'Pareja máxima (Top pair)', overpair: 'Overpair',
    thinValue: 'Valor fino (Thin value)', slowplay: 'Slowplay / Trampa',
    float: 'Float', brick: 'Ladrillo (Brick)', checkFold: 'Check-fold', checkCall: 'Check-call',
    runout: 'Runout', board: 'Board', backdoor: 'Backdoor',
  },
}

const STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:radial-gradient(120% 80% at 50% 0%,#0f2238 0%,#070d18 52%,#04070e 100%);color:#f1f5f9;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.65;min-height:100vh}
a{color:#f5e19a;text-decoration:none}
a:hover{text-decoration:underline}
header{position:sticky;top:0;z-index:10;background:rgba(5,9,18,.92);backdrop-filter:blur(8px);border-bottom:1px solid rgba(212,175,55,.22)}
.bar{max-width:960px;margin:0 auto;padding:12px 20px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.brand{font-weight:900;letter-spacing:.08em;color:#f5e19a;font-size:18px;display:flex;align-items:center;gap:8px}
.cta{background:linear-gradient(135deg,#f5e19a,#c9a227);color:#141004;font-weight:800;padding:8px 16px;border-radius:999px;font-size:13px;white-space:nowrap}
.cta:hover{text-decoration:none;filter:brightness(1.08)}
main{max-width:960px;margin:0 auto;padding:36px 20px 64px}
h1{font-size:clamp(28px,4vw,40px);line-height:1.15;margin:0 0 12px;color:#fff}
h2{font-size:21px;margin:32px 0 12px;color:#f5e19a}
.lead{font-size:17px;color:#cbd5e1;max-width:740px;margin:0 0 24px}
.navlinks{display:flex;flex-wrap:wrap;gap:10px;margin:16px 0 28px;font-size:13px}
.pill{border:1px solid rgba(212,175,55,.3);background:rgba(212,175,55,.08);padding:5px 12px;border-radius:999px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:14px}
.card{background:rgba(10,16,30,.78);border:1px solid rgba(255,255,255,.09);border-radius:14px;padding:16px 18px}
.card dt{font-weight:800;color:#f5e19a;font-size:15px;margin-bottom:4px}
.card dd{margin:0;color:#cbd5e1;font-size:14px}
.article{background:rgba(10,16,30,.78);border:1px solid rgba(212,175,55,.18);border-radius:16px;padding:26px 28px}
.article table{width:100%;border-collapse:collapse;margin:16px 0;font-size:14px}
.article th,.article td{border:1px solid rgba(255,255,255,.1);padding:10px 12px;text-align:left}
.article th{color:#f5e19a;background:rgba(212,175,55,.08)}
.callout{border-left:3px solid #d4af37;background:rgba(212,175,55,.08);padding:14px 16px;border-radius:0 10px 10px 0;margin:20px 0}
footer{border-top:1px solid rgba(255,255,255,.08);padding:24px 20px;text-align:center;font-size:13px;color:#94a3b8}
`

function pageShell({ lang, title, description, canonical, ogImage, hreflangs = [], jsonLd, body, ctaLabel, footerNote }) {
  const altTags = hreflangs.map(h => `  <link rel="alternate" hreflang="${h.lang}" href="${h.url}" />`).join('\n')
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  <meta name="robots" content="index, follow, max-image-preview:large" />
  <link rel="canonical" href="${canonical}" />
${altTags}
  <link rel="icon" href="/favicon.ico" sizes="32x32" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="PokerBrio" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:url" content="${canonical}" />
  <meta property="og:image" content="${ogImage}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <meta name="twitter:image" content="${ogImage}" />
  <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
  <style>${STYLE}</style>
</head>
<body>
  <header>
    <div class="bar">
      <a class="brand" href="/">♠ POKERBRIO</a>
      <a class="cta" href="/auth">${esc(ctaLabel)}</a>
    </div>
  </header>
  <main>
${body}
  </main>
  <footer>
    <p>${esc(footerNote)}</p>
    <p><a href="/">PokerBrio</a> · <a href="/pricing">Tarifs / Pricing</a> · <a href="/glossaire-poker.html">FR</a> · <a href="/poker-glossary.html">EN</a> · <a href="/glosario-poker.html">ES</a></p>
  </footer>
</body>
</html>
`
}

const glossaryAlternates = [
  { lang: 'fr', url: 'https://pokerbrio.com/glossaire-poker.html' },
  { lang: 'en', url: 'https://pokerbrio.com/poker-glossary.html' },
  { lang: 'es', url: 'https://pokerbrio.com/glosario-poker.html' },
  { lang: 'x-default', url: 'https://pokerbrio.com/glossaire-poker.html' },
]

function buildGlossary(locale, data, cfg) {
  const entries = Object.entries(data.glossary)
  const labels = TERM_LABELS[locale]
  const cards = entries.map(([k, def]) =>
    `      <div class="card" id="${esc(k)}"><dt>${esc(labels[k] ?? k)}</dt><dd>${esc(def)}</dd></div>`
  ).join('\n')
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'DefinedTermSet',
    name: cfg.h1,
    description: cfg.description,
    url: cfg.canonical,
    inLanguage: locale,
    hasDefinedTerm: entries.map(([k, def]) => ({
      '@type': 'DefinedTerm',
      name: labels[k] ?? k,
      description: def,
      url: `${cfg.canonical}#${k}`,
    })),
  }
  const body = `    <h1>${esc(cfg.h1)}</h1>
    <p class="lead">${esc(cfg.lead)}</p>
    <div class="navlinks">
      <a class="pill" href="/guides/cotes-du-pot.html">${esc(cfg.g1)}</a>
      <a class="pill" href="/guides/ranges-preflop.html">${esc(cfg.g2)}</a>
      <a class="pill" href="/guides/strategie-gto-exploit.html">${esc(cfg.g3)}</a>
      <a class="pill" href="/pricing">${esc(cfg.pricing)}</a>
    </div>
    <dl class="grid">
${cards}
    </dl>
    <div class="callout">
      <p><strong>${esc(cfg.ctaTitle)}</strong> — ${esc(cfg.ctaDesc)} <a href="/auth">${esc(cfg.ctaLabel)} →</a></p>
    </div>`
  const html = pageShell({
    lang: locale,
    title: cfg.title,
    description: cfg.description,
    canonical: cfg.canonical,
    ogImage: cfg.ogImage,
    hreflangs: glossaryAlternates,
    jsonLd,
    body,
    ctaLabel: cfg.ctaLabel,
    footerNote: cfg.footerNote,
  })
  fs.writeFileSync(path.join(PUBLIC_DIR, cfg.file), html, 'utf8')
}

buildGlossary('fr', fr, {
  file: 'glossaire-poker.html',
  canonical: 'https://pokerbrio.com/glossaire-poker.html',
  ogImage: 'https://pokerbrio.com/og-image-fr.png',
  title: 'Glossaire Poker : 47 Termes Essentiels Expliqués Simplement | PokerBrio',
  h1: 'Glossaire Poker : les 47 termes essentiels',
  description: 'Définitions claires et rapides du jargon poker Texas Hold’em : range, barrel, squeeze, GTO, EV, outs, SPR, ICM, bloqueur, overcard et cotes implicites.',
  lead: 'Range, squeeze, barrel, EV, bloqueur… Tous les mots techniques du Texas Hold’em expliqués en une phrase simple, directement utilisés dans le coach temps réel PokerBrio.',
  g1: 'Guide : Cotes du pot', g2: 'Guide : Ranges préflop', g3: 'Guide : GTO vs Exploit', pricing: 'Tarifs',
  ctaTitle: 'Apprends en jouant', ctaDesc: 'Chaque terme est cliquable directement en partie dans le coach IA PokerBrio.',
  ctaLabel: 'Essayer gratuitement',
  footerNote: 'PokerBrio — Coaching et entraînement poker sans argent réel.',
})

buildGlossary('en', en, {
  file: 'poker-glossary.html',
  canonical: 'https://pokerbrio.com/poker-glossary.html',
  ogImage: 'https://pokerbrio.com/og-image.png',
  title: 'Poker Glossary: 47 Essential Terms Explained Simply | PokerBrio',
  h1: 'Poker Glossary: 47 Essential Terms',
  description: 'Simple one-sentence explanations for Texas Hold’em jargon: range, barrel, squeeze, GTO, EV, outs, SPR, ICM, blockers, overcards, and implied odds.',
  lead: 'Range, squeeze, barrel, EV, blockers — every essential Texas Hold’em term explained clearly in one sentence, built right into the PokerBrio AI coach.',
  g1: 'Guide: Pot odds (FR)', g2: 'Guide: Preflop ranges (FR)', g3: 'Guide: GTO vs Exploit (FR)', pricing: 'Pricing',
  ctaTitle: 'Learn by playing', ctaDesc: 'Every term is clickable live inside the PokerBrio AI poker coach.',
  ctaLabel: 'Try free',
  footerNote: 'PokerBrio — Poker coaching and training, not real-money gambling.',
})

buildGlossary('es', es, {
  file: 'glosario-poker.html',
  canonical: 'https://pokerbrio.com/glosario-poker.html',
  ogImage: 'https://pokerbrio.com/og-image-es.png',
  title: 'Glosario de Póker: 47 Términos Esenciales Explicados | PokerBrio',
  h1: 'Glosario de Póker: 47 términos esenciales',
  description: 'Definiciones simples del vocabulario de Texas Hold’em: rango, barrel, squeeze, GTO, EV, outs, SPR, ICM, bloqueador, overcard y odds implícitas.',
  lead: 'Rango, squeeze, barrel, EV, bloqueadores: todos los conceptos esenciales del Texas Hold’em explicados en una frase clara.',
  g1: 'Guía: Odds del bote (FR)', g2: 'Guía: Rangos preflop (FR)', g3: 'Guía: GTO vs Exploit (FR)', pricing: 'Precios',
  ctaTitle: 'Aprende jugando', ctaDesc: 'Cada término tiene explicación interactiva dentro del coach IA PokerBrio.',
  ctaLabel: 'Probar gratis',
  footerNote: 'PokerBrio — Entrenamiento de póker sin dinero real.',
})

const guides = [
  {
    file: 'guides/cotes-du-pot.html',
    canonical: 'https://pokerbrio.com/guides/cotes-du-pot.html',
    title: 'Cotes du Pot au Poker : Calcul Simple, Règle du 2 et 4 & Exemples | PokerBrio',
    h1: 'Comprendre et calculer les cotes du pot au poker',
    description: 'Apprends à calculer la cote du pot (pot odds), compter tes outs et comparer ton équité avec la règle du 2 et 4 pour savoir quand payer ou passer.',
    body: `
      <div class="navlinks">
        <a class="pill" href="/glossaire-poker.html">← Glossaire Poker</a>
        <a class="pill" href="/guides/ranges-preflop.html">Ranges préflop</a>
        <a class="pill" href="/guides/strategie-gto-exploit.html">GTO vs Exploit</a>
      </div>
      <article class="article">
        <h1>Comprendre et calculer les cotes du pot au poker</h1>
        <p class="lead">Savoir si un call est rentable ne se fait pas au feeling : il suffit de comparer le <strong>prix payé (cote du pot)</strong> à tes <strong>chances de gagner (équité)</strong>.</p>
        <h2>1. La formule simple de la cote du pot</h2>
        <p><strong>Cote du pot = Mise à payer ÷ (Pot total après ton call)</strong></p>
        <table>
          <thead><tr><th>Mise adverse</th><th>Cote du pot à battre</th><th>Équité minimale</th></tr></thead>
          <tbody>
            <tr><td>¼ du pot</td><td>25 % ÷ 150 %</td><td><strong>16,7 %</strong></td></tr>
            <tr><td>⅓ du pot</td><td>33 % ÷ 167 %</td><td><strong>20 %</strong></td></tr>
            <tr><td>½ du pot</td><td>50 % ÷ 200 %</td><td><strong>25 %</strong></td></tr>
            <tr><td>⅔ du pot</td><td>67 % ÷ 233 %</td><td><strong>29 %</strong></td></tr>
            <tr><td>Pot entier</td><td>100 % ÷ 300 %</td><td><strong>33,3 %</strong></td></tr>
          </tbody>
        </table>
        <h2>2. La règle du 2 et du 4 (compter son équité vite)</h2>
        <ul>
          <li><strong>Au flop</strong> (2 cartes à venir) : multiplie tes <strong>outs × 4</strong> pour estimer ton équité approximative.</li>
          <li><strong>À la turn</strong> (1 carte à venir) : multiplie tes <strong>outs × 2</strong>.</li>
        </ul>
        <p>Exemple : tu as un <strong>tirage couleur</strong> (9 outs). Au flop : <code>9 × 4 ≈ 36 %</code>. Si ton adversaire mise ½ pot (cote 25 %), payer est largement rentable !</p>
        <div class="callout">
          <strong>Entraîne-toi en direct :</strong> le coach PokerBrio affiche automatiquement ton équité, tes outs en cartes et la cote exacte à chaque main. <a href="/auth">Essayer gratuitement →</a>
        </div>
      </article>`,
  },
  {
    file: 'guides/ranges-preflop.html',
    canonical: 'https://pokerbrio.com/guides/ranges-preflop.html',
    title: 'Ranges Préflop au Poker : Guide par Position (UTG, HJ, CO, BTN, SB, BB) | PokerBrio',
    h1: 'Maîtriser les ranges préflop par position',
    description: 'Pourquoi jouer en position est décisif au Texas Hold’em : ouvertures RFI, 3-bet, squeeze et défense de blinde expliqués clairement.',
    body: `
      <div class="navlinks">
        <a class="pill" href="/glossaire-poker.html">← Glossaire Poker</a>
        <a class="pill" href="/guides/cotes-du-pot.html">Cotes du pot</a>
        <a class="pill" href="/guides/strategie-gto-exploit.html">GTO vs Exploit</a>
      </div>
      <article class="article">
        <h1>Maîtriser les ranges préflop par position</h1>
        <p class="lead">Au poker, <strong>la même main ne se joue pas pareil</strong> UTG (premier à parler) et au BTN (dernier à parler). Raisonner en <em>range</em> transforme immédiatement tes résultats.</p>
        <h2>Pourquoi resserrer en début de parole ?</h2>
        <table>
          <thead><tr><th>Position</th><th>Pourcentage d’open indicatif</th><th>Principe clé</th></tr></thead>
          <tbody>
            <tr><td><strong>UTG</strong></td><td>~13–15 %</td><td>Mains solides : paires, gros broadways, As assortis forts.</td></tr>
            <tr><td><strong>HJ / CO</strong></td><td>~22–30 %</td><td>Ajoute les connecteurs assortis et plus de Rois/Dames assortis.</td></tr>
            <tr><td><strong>BTN</strong></td><td>~42–48 %</td><td>Position maximale postflop : range large et pression sur les blindes.</td></tr>
            <tr><td><strong>SB / BB</strong></td><td>Défense &amp; 3-bet</td><td>Moins de calls passifs OOP, privilégie les 3-bets ou folds propres.</td></tr>
          </tbody>
        </table>
        <h2>Open, 3-bet et Squeeze</h2>
        <ul>
          <li><strong>Open (RFI)</strong> : tu es le premier à relancer pour prendre l’initiative.</li>
          <li><strong>3-bet</strong> : tu sur-relances une ouverture pour isoler en valeur ou polariser en bluff.</li>
          <li><strong>Squeeze</strong> : tu sur-relances après un open <em>et</em> au moins un caller pour punir des ranges souvent capées.</li>
        </ul>
        <div class="callout">
          <strong>Visualise chaque range 13×13 :</strong> PokerBrio affiche ta matrice de range préflop ET la range estimée de tes adversaires main par main. <a href="/auth">Tester sur PokerBrio →</a>
        </div>
      </article>`,
  },
  {
    file: 'guides/strategie-gto-exploit.html',
    canonical: 'https://pokerbrio.com/guides/strategie-gto-exploit.html',
    title: 'Stratégie Poker GTO vs Exploit : Quand Dévier pour Gagner Plus | PokerBrio',
    h1: 'GTO vs Exploit : la combinaison gagnante',
    description: 'Découvre la différence entre le jeu GTO (équilibré) et le jeu Exploit (adapté aux erreurs adverses) face aux profils station, nit, reg et maniac.',
    body: `
      <div class="navlinks">
        <a class="pill" href="/glossaire-poker.html">← Glossaire Poker</a>
        <a class="pill" href="/guides/cotes-du-pot.html">Cotes du pot</a>
        <a class="pill" href="/guides/ranges-preflop.html">Ranges préflop</a>
      </div>
      <article class="article">
        <h1>GTO vs Exploit : la combinaison gagnante</h1>
        <p class="lead">Le <strong>GTO</strong> est ton bouclier théorique. L’<strong>Exploit</strong> est ton épée contre les erreurs réelles des humains à table.</p>
        <h2>Les 4 profils adverses à exploiter</h2>
        <table>
          <thead><tr><th>Profil</th><th>Erreur typique</th><th>Adaptation Exploit</th></tr></thead>
          <tbody>
            <tr><td><strong>Station (Calling station)</strong></td><td>Paie beaucoup trop souvent.</td><td>Miser plus gros en value, ne presque jamais bluffer.</td></tr>
            <tr><td><strong>Nit</strong></td><td>Trop serré, fold trop face à l’agression.</td><td>Voler les pots / bluffer davantage, respecter ses grosses relances.</td></tr>
            <tr><td><strong>Maniac</strong></td><td>Bluffe et sur-relance de façon excessive.</td><td>Élargir les bluff-catchs et le laisser s’empaler en value.</td></tr>
            <tr><td><strong>Reg</strong></td><td>Équilibré et discipliné.</td><td>Rester proche de la ligne GTO et cibler les petits déséquilibres.</td></tr>
          </tbody>
        </table>
        <div class="callout">
          <strong>Passe de GTO à Pro Exploit en 1 clic :</strong> compare instantanément les deux recommandations sur chaque main avec PokerBrio. <a href="/auth">Essayer gratuitement →</a>
        </div>
      </article>`,
  },
]

for (const g of guides) {
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: g.h1,
    description: g.description,
    url: g.canonical,
    inLanguage: 'fr',
    dateModified: TODAY,
    publisher: { '@type': 'Organization', name: 'PokerBrio', logo: { '@type': 'ImageObject', url: 'https://pokerbrio.com/pwa-512x512.png' } },
  }
  const html = pageShell({
    lang: 'fr',
    title: g.title,
    description: g.description,
    canonical: g.canonical,
    ogImage: 'https://pokerbrio.com/og-image-fr.png',
    jsonLd,
    body: g.body,
    ctaLabel: 'Essayer gratuitement',
    footerNote: 'PokerBrio — Coaching et entraînement poker sans argent réel.',
  })
  fs.writeFileSync(path.join(PUBLIC_DIR, g.file), html, 'utf8')
}

// Generate comprehensive sitemap.xml with hreflang alternates for the glossary
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml">
  <url>
    <loc>https://pokerbrio.com/</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>https://pokerbrio.com/welcome</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>https://pokerbrio.com/guest</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>https://pokerbrio.com/pricing</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>https://pokerbrio.com/glossaire-poker.html</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.9</priority>
    <xhtml:link rel="alternate" hreflang="fr" href="https://pokerbrio.com/glossaire-poker.html" />
    <xhtml:link rel="alternate" hreflang="en" href="https://pokerbrio.com/poker-glossary.html" />
    <xhtml:link rel="alternate" hreflang="es" href="https://pokerbrio.com/glosario-poker.html" />
    <xhtml:link rel="alternate" hreflang="x-default" href="https://pokerbrio.com/glossaire-poker.html" />
  </url>
  <url>
    <loc>https://pokerbrio.com/poker-glossary.html</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.8</priority>
    <xhtml:link rel="alternate" hreflang="fr" href="https://pokerbrio.com/glossaire-poker.html" />
    <xhtml:link rel="alternate" hreflang="en" href="https://pokerbrio.com/poker-glossary.html" />
    <xhtml:link rel="alternate" hreflang="es" href="https://pokerbrio.com/glosario-poker.html" />
    <xhtml:link rel="alternate" hreflang="x-default" href="https://pokerbrio.com/glossaire-poker.html" />
  </url>
  <url>
    <loc>https://pokerbrio.com/glosario-poker.html</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.8</priority>
    <xhtml:link rel="alternate" hreflang="fr" href="https://pokerbrio.com/glossaire-poker.html" />
    <xhtml:link rel="alternate" hreflang="en" href="https://pokerbrio.com/poker-glossary.html" />
    <xhtml:link rel="alternate" hreflang="es" href="https://pokerbrio.com/glosario-poker.html" />
    <xhtml:link rel="alternate" hreflang="x-default" href="https://pokerbrio.com/glossaire-poker.html" />
  </url>
  <url>
    <loc>https://pokerbrio.com/guides/cotes-du-pot.html</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.85</priority>
  </url>
  <url>
    <loc>https://pokerbrio.com/guides/ranges-preflop.html</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.85</priority>
  </url>
  <url>
    <loc>https://pokerbrio.com/guides/strategie-gto-exploit.html</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.85</priority>
  </url>
</urlset>
`
fs.writeFileSync(path.join(PUBLIC_DIR, 'sitemap.xml'), sitemap, 'utf8')
console.log('✅ Generated 3 glossary pages, 3 French SEO guides, and sitemap.xml')
