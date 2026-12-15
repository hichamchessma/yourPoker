# yourPoker — guide de contribution (humain & agent)

Application d'entraînement au poker (Texas Hold'em) : bots IA, coach d'équité/GTO, cash + tournois MTT.
**Stack** : Electron 28 + React 18 + TypeScript 5 + Vite 5, déployée en **PWA sur Vercel**. i18n FR/EN/ES.

---

## ⛔ Règle d'or — TOUJOURS valider avant de livrer

Vite **ne typecheck pas**. Lance ces trois étapes, dans l'ordre, après toute modif de logique :

```bash
npm run check          # typecheck + i18n:lint + les bancs + le fuzzer  ← le raccourci
npm run build:web      # vite build — vérifie que ça bundle (à lancer à part)
```

`npm run check` enchaîne :
- **`npm run typecheck`** — `tsconfig.web.json` (le renderer) **ET** `tsconfig.tools.json` (les bancs
  dans `tools/` + la fonction serveur `api/`). Vite ne typecheck RIEN.
- **`npm run i18n:lint`** — parité stricte FR/EN/ES. ⚠️ **Ce n'est plus optionnel** : les locales sont
  chargées à la demande et il n'y a plus de fallback croisé (cf. i18n ci-dessous), donc une clé
  manquante dans UNE langue s'affiche brute à l'écran. Le linter EST la garantie.
- **`npm run bench`** — le fuzzer d'invariants (1 000 mains, ~45 s) + les deux bancs de non-régression.

---

## 🧪 Les bancs de non-régression — le filet de sécurité

Le moteur et le coach ont chacun un banc d'invariants. **Ils doivent rester verts.** Si tu changes une
règle exprès, mets le banc à jour dans le même commit (ne le contourne jamais).

| Banc | Fichier | Couvre | Commande |
|------|---------|--------|----------|
| **Coach** (358) | `tools/coach-bench.ts` | sizings par texture, décisions, ranges préflop, jams, lecture des tailles, exploit, **cohérence bots ⇄ estimateur**, vs-4bet / 5-bet tapis, **parité contexte live ⇄ replay**, initiative, boards dangereux, équité vs ranges réelles, niveaux de bots, 4-bet par niveau, dynamique live, profils masqués, simulation, sizing exact (squeeze / all-in), pastilles, protection multiway, récréatifs probables, arrondi équité/cote, mise river retardée, top paire multiway (c-bet / value river), **mode 🔥 PRO EXPLOIT** (profiler + déviations + accumulation iso/resteal/SPR/c-bet/turn/3-barrel/over-fold + parité), **Live Range HUD** (notation concise ≤ 6 familles, bloc broadway compressé `AK(o)Q(2o)J(3o)T(4o)`, connecteurs / gappers suited en diagonale, familles postflop sur le board, ATC ≥ 95 %, 3 lignes max, iso-raise vs limpers par position, open/iso : suited connectors devant les offsuit moyens), **opens par position** (charts UTG ≈ 12 % … BTN ≈ 44 %, pas de A2s / A8s UTG) | `npm run bench:coach` |
| **Moteur** (118) | `tools/engine-bench.ts` | évaluateur de mains, side-pots, distribution des gains, résolution des mises + **règle de réouverture**, équité exacte du runout all-in (`allInEquity` / `eval7`), **bots préflop : AK/QQ+ jamais foldés vs 3-bet/4-bet tapis (≤ 120 BB) + call-off à la cote du pot** | `npm run bench:engine` |
| **Fuzzer d'invariants** (1 000 mains, ~45 s, DANS `check`) | `tools/coach-invariants.ts` | 1 000 mains jouées (500 Barrel Mastery + 500 Marrakech, héros qui suit le coach ou dévie) + bancs dédiés ; 7 règles vérifiées à chaque décision : passage multiway → HU, doublette basse, outs exacts (recomptés indépendamment) + STATION, board couleur sans bloqueur, JJ/TT sous une overcard sur flop sec, panneaux synchronisés (encadré turn ⇄ action, aucun texte copié d'une street à l'autre, Decision Map), mix 30/30/20/20 Barrel Mastery. Rapport règle par règle, code 1 si anomalie (`HANDS=…`, `SEED=…`) | `npm run bench:fuzz` |
| **PRO vs GTO** (hors `check`, ~2 min) | `tools/pro-bench.ts` | 100 MTT coach GTO vs 100 MTT coach 🔥 PRO EXPLOIT contre un pool STATION / NIT / REG / MANIAC : ITM, tables finales, stack au niveau 8, red line (`N=…`, `ITERS=…`, `STRICT=1` → code 1 si PRO < GTO) | `npm run bench:pro` |
| **Divergence PRO/GTO** (hors `check`, ~20 s) | `tools/pro-divergence.ts` | mains cash 9-max, styles des bots CACHÉS (profiler en direct) : % de décisions préflop / postflop où PRO ≠ GTO, VPIP / PFR / AF (`HANDS=…`, `BREAKDOWN=1` par spot) | `npm run bench:diverge` |
> ⚠️ `bench:pro` : à 100 MTT l'ITM bruite de ±4 pts — conclure à partir de `N=1000` (±1,3 pt).

Un banc échoué **sort en code 1** et liste les invariants cassés. Les assertions utilisent des mains
franches (pas d'équités au ras du rasoir) pour ne pas flotter sur le bruit Monte-Carlo.

> Pourquoi un banc plutôt que tester en jouant : avant lui, les bugs (ex. la relance incomplète) étaient
> repérés en partie → 2e tour. Le banc les attrape **avant** de livrer.

---

## 🏗️ Architecture — où vit la logique

- **`src/renderer/src/lib/pokerEngine.ts`** — cœur PUR du moteur live : `bestHandScore` (évaluateur),
  `computeSidePots`, `resolveAction` (mise/relance + règle de réouverture). **Zéro dépendance React/i18n**
  → testable directement. `GamePage` **délègue** à ces fonctions : le banc teste donc le vrai code.
- **`src/renderer/src/pages/GamePage.tsx`** — orchestration du jeu **LIVE uniquement** (état React, file
  d'action, transitions de street, showdown, bots, sandbox « Revive »). La logique pure en a été
  **extraite** ; n'y ré-inline RIEN : ni math de mise (→ `resolveAction`), ni lecture de main
  (→ `madeStrength`), ni rejeu d'historique (→ `handCritique`).
- **`src/renderer/src/lib/handTypes.ts`** — vocabulaire partagé de l'historique (`Card`, `Phase`,
  `HandHistoryRecord`, `SessionEval`, `LeakKind`…). **Types purs** : les stores et les pages importent
  d'ici, jamais de `GamePage`.
- **`src/renderer/src/lib/spotContext.ts`** — LE contexte d'un spot du héros (`buildSpotContext`, à partir de
  `liveSnapshot` (table live) ou `snapshotFromRecord` (main enregistrée)) + les deux points d'entrée du coach
  `coachPreflopMap` / `coachPostflopAdvice`. Panneau coach, « Suivre le coach », « Juge mon coup » et rapport de
  session passent TOUS par là (même `inPosition` réel, ICM figé par main, `villainLoose`, `COACH_ITERS`) : **ne
  re-dérive jamais ces entrées ailleurs**, le banc vérifie la parité live ⇄ replay.
- **`src/renderer/src/lib/handCritique.ts`** — rejeu PUR d'une main enregistrée : `computeStepState`,
  `reconstructRanges`, `critiqueHeroMove` (le verdict « 👁 Juge mon coup ») et `evaluateSession`
  (le rapport de perf). Utilise le MÊME `getPostflopAdvice` que le coach live → les deux ne peuvent
  pas se contredire.
- **`src/renderer/src/components/HandHistoryModal.tsx`** — l'UI de replay, partagée par la table live,
  la page Historique et le rapport de simulation.
- **`src/renderer/src/lib/tableGeometry.ts`** — `betOffset`/`POT_POS`, partagés table live ⇄ replay.
- **`src/renderer/src/components/AllInShowdownOverlay.tsx`** + **`lib/allInEquity.ts`** — la cinématique all-in
  (cash + MTT, jamais scénario / Revive) : `GamePage.startCinematic` PRÉ-TIRE le board du vrai deck quand les mises
  sont closes, l'overlay joue le runout (équité exacte flop/turn, Monte-Carlo préflop), puis `finishCinematic` commit
  le board et appelle `showdown` **une seule fois** (fin OU « Passer »). Réglage : `store/fxStore.ts` (dock droit 🔥).
- **`src/renderer/src/lib/postflopAdvisor.ts`** — coach postflop (`getPostflopAdvice`), narration
  « Dans la tête d'un pro » (`buildPostflopStory`/`buildPreflopStory`), équité Monte-Carlo. Source de
  `Card`, `handCatLabel`.
- **`src/renderer/src/lib/preflopRanges.ts`** — ranges préflop (RFI/vs-open/squeeze/jams).
- **Opens préflop = charts par position** (`OPEN_CHARTS` / `openChartFor` dans `rangeEstimator.ts`) : un pot non ouvert SANS limper lit la
  chart (UTG ≈ 12 %, UTG+1 ≈ 14 %, MP ≈ 17 %, HJ ≈ 21 %, CO ≈ 29 %, BTN ≈ 44 %, SB = CO ; fish = une position plus large, `openShift`
  nit / maniac de la simulation). Iso, flats, 3-bets et limps restent sur l'échelle Chen. L'équité du coach (`rangeEquity`) prolonge
  l'échantillonnage tant que l'échantillon effectif est trop faible (ranges serrées multiway) — sinon elle sautait de 20 % à 54 %.
- **`src/renderer/src/lib/rangeEstimator.ts`** — Range Vision (estimation de la range adverse, lecture
  des tailles) **ET la lecture de main canonique** : `madeStrength` (avec la démotion « main 100 % board »,
  mémoïsée par board), `hasStrongDraw`, `preflopProbs`, `POS_BONUS`. Les bots live, les bots de
  simulation et les ranges affichées importent TOUS d'ici — ces fonctions ont déjà divergé une fois
  (tirage couleur fantôme, brelan du board compté comme value) : **ne les redéfinis jamais ailleurs**.
- **`src/renderer/src/lib/playerProfiler.ts`** — mode **EXPLOIT** : stats de session par siège (VPIP / PFR / limp /
  fold-to-c-bet / WTSD) + prior par niveau → archétype STATION / NIT / REG / MANIAC. Le snapshot porte les lectures
  (`exploit`), `spotContext` en tire `exploitPre` (déviations préflop, `exploitPreflop`) / `exploitPost` (cible
  postflop → règles dans `getPostflopAdvice`). Le mode et les profils sont figés sur chaque main (`coachMode`,
  `exploitProfiles`) → « Juge mon coup » raisonne pareil. Bascule `GTO | 🔥 PRO EXPLOIT` dans `fxStore`.
- **`src/renderer/src/lib/proExploitCoach.ts`** — la stratégie d'ACCUMULATION du mode PRO EXPLOIT, appliquée par-dessus
  le conseil de base dans `coachPostflopAdvice` / `coachPreflopMap` (préflop : `getExploitPreflopRange` réécrit TOUTE la
  range — open par profondeur/position, iso, défense vs open et vs 3-bet selon le profil — lue par le coach ET la grille 13×13,
  sous-titre via `coachPreflopPro` ; postflop : plan SPR,
  c-bet sec, stab IP, lecture de la turn, 3-barrel avec histoire, over-fold) — chaque déviation avec son « pourquoi ».
  « Juge mon coup » a un sélecteur GTO / 🔥 PRO (rejuge le même coup).
- **`src/renderer/src/lib/marrakechSim.ts`** + **`components/MarrakechTrainer.tsx`** — Hand Trainer « Marrakech Turbo Sim » :
  une main MTT Turbo COMPLÈTE à embranchements (16 archétypes pièges dont 4 MULTIWAY ~35 %, × 3 phases, 1 000+ spots) sur une
  table 8-max. Moteur de mises N joueurs (ordre de parole, réouverture, side pots). Pur : `startHand` / `heroOptions` / `judge`
  (GTO = charts `buildRangeMap`, PRO = `getExploitPreflopRange` + profil, MY RANGES = les ranges de « Customise My Ranges »,
  clé localStorage `yourpoker_handtrainer_ranges`) / `play` (chaque vilain répond avec ses vraies cartes selon son profil).
  Chaque décision préflop porte sa grille 13×13. Les clés `why` sont vérifiées dans les 3 langues par le banc (section X).
- **`src/renderer/src/lib/barrelMastery.ts`** + **`components/BarrelMasteryTrainer.tsx`** — Hand Trainer « Barrel Mastery » : la
  premium ratée (héros PFR, adversaires qui ont seulement payé, HU ~65 % / 3-way ~35 %), du flop à la river. Tourne SUR le moteur
  `marrakechSim` (`startBarrel` → `playWith` avec le juge `judgeBarrel`) ; `optimalPlan` rejoue la ligne optimale pour le
  diagnostic (1 / 2 / 3 barrels, check-back 3-way). Mini-table + journal partagés : `components/PokerMiniTable.tsx`.
  Bilan quantifié des deux trainers : `lib/handDebrief.ts` (gravité par décision, coût estimé en BB, alignement, erreur clé +
  réflexe) rendu par `DebriefSummary` / `SeverityBadge` (PokerMiniTable). Une raison déjà donnée sur une street précédente est
  réécrite autour de la nouvelle carte (`streetAware`, variantes `*_again`) — jamais copiée mot pour mot.
  Le lobby Hand Trainer = 4 piliers : Preflop Ranges (GTO / PRO / MY RANGES + éditeur) · Postflop Reflex (Spot Reading +
  Le bon coup) · Barrel Mastery (+ drill Turn Projection) · Marrakech Turbo Sim.
- **`src/renderer/src/lib/freemium.ts`** — les droits GRATUIT vs MEMBRE PRO (purs, section AA du banc) : 8 mains par jour, Hand Trainer ET table live confondus
  (minuit local ; table live : `liveHandUse` — 1 main cash = 1 crédit, inscription MTT = 1 crédit, un tournoi commencé n'est jamais coupé, branché dans `GamePage.startHand` via `tryLiveHand`) dont 2 d'essai Barrel Mastery / Marrakech, 🔥 PRO EXPLOIT réservé au PRO, éditeur My Ranges = 1 chart,
  série de jours, `PRICE` (14,99 €/mois · 89 €/an). Compteurs : `store/usageStore.ts` (`tryStartHand(module)` à CHAQUE nouveau
  spot ; localStorage + miroir Supabase `daily_usage` dont les compteurs ne font que monter). Modale unique `UpgradeModal`
  (montée dans AppLayout, ouverte via `store/upgradeStore`). `isPro` = la ligne `subscriptions` côté serveur (webhook Stripe `api/stripe-webhook.ts`, logique pure `api/_stripe.ts` testée en AA,
  ou grant admin SQL) — plus AUCUN déblocage côté client. La grille tarifaire `PricingCards` est partagée landing ⇄ app.
- **Lancement & conformité** (section AA du banc) : pages publiques `/legal/:doc` (`pages/LegalPage.tsx`, identité de l'éditeur dans
  `lib/legalInfo.ts` — placeholders `[À COMPLÉTER]`), case CGV + renonciation L221-28 obligatoire avant Stripe (`CheckoutConsent`,
  dans `PricingCards` / `UpgradeModal`), suppression de compte `api/delete-account.ts` (pur : `api/_account.ts`, annule l'abonnement
  Stripe d'abord), portail client `api/create-portal-session.ts` (pur : `api/_portal.ts`) via `ManageSubscriptionButton`.
  Entonnoir `lib/analytics.ts` (`track`, règles pures dans `analyticsCore.ts`) : Plausible sans cookie, PostHog / Pixel Meta
  UNIQUEMENT après consentement (`lib/consent.ts`, `CookieConsent`) ; Sentry CDN si `VITE_SENTRY_DSN` (`lib/monitoring.ts`).
  Tout est no-op tant que les variables d'env ne sont pas posées.
- **Back-office `/admin`** (`pages/AdminPage.tsx`, section AA) : la page se masque seulement ; la SÉCURITÉ est dans `api/admin.ts`
  (jeton Supabase vérifié + e-mail == `ADMIN_EMAIL`, sinon 401/403 — logique pure `api/_admin.ts`). Utilisateurs (PRO offert /
  prolongé `plan='admin'`, révocation qui annule d'abord un abonnement Stripe vivant, suppression via `api/_accountOps.ts`
  `purgeAccount` = le MÊME chemin que « Supprimer mon compte ») + éditeur de tables en liste blanche (`EDITABLE_TABLES`, clés immuables).
- **`src/renderer/src/lib/rangeHud.ts`** — Live Range HUD (pur, section AB du banc) : `hudLabel` / `hudStep` transforment chaque action
  engageante en une ligne « Open · pct % : 77+, ATs+, KJs+ » (préflop : ≤ 6 familles les plus grosses, ≤ 90 car. ; postflop : familles sur le board `boardCats`, ex. « Top paire (9x) 30 % ») lue dans la range Range Vision ; `GamePage.trackRange` empile les lignes par
  siège et fait popper une bulle 3 s (bouton 🎯 du dock droit, `yourpoker_range_hud`), survol = bulle (grisée « Couché » si couché après
  avoir investi). Fold sans investissement = rien.
- **`src/renderer/src/lib/simEngine.ts`** — moteur de SIMULATION séparé (Monte-Carlo équité/tournois),
  pur lui aussi. À ne pas confondre avec le moteur live (GamePage/pokerEngine).
- **`src/renderer/src/components/RangeAssistant.tsx`** — le panneau coach (onglets Range / 🧠 histoire).

⚠️ **Deux moteurs distincts** : le moteur LIVE (`GamePage` + `pokerEngine`) joue les mains réelles ;
`simEngine` ne sert qu'aux probas. Un bug de jeu live se corrige dans `pokerEngine`/`GamePage`.

---

## 🌍 i18n — parité obligatoire (et locales à la demande)

Trois locales : `src/renderer/src/i18n/locales/{fr,en,es}.json`. **Toute** clé ajoutée doit exister dans
les **trois**. Vérifie avec `npm run i18n:lint` (inclus dans `npm run check`).

⚠️ **Chargement à la demande** : seule la locale du visiteur est téléchargée (les 3 pesaient 236 Ko dans
le chemin critique), et `fallbackLng` = la locale détectée elle-même. **Il n'y a donc plus de repli vers
l'anglais** : une clé absente s'affiche brute. Pour changer de langue, utilise `setLanguage(code)`
exporté par `i18n/index.ts` (il charge le bundle AVANT de basculer) — jamais `i18n.changeLanguage`
directement. `main.tsx` attend `i18nReady` avant de monter React. Garde le moteur (`pokerEngine`, `simEngine`) **sans i18n** :
la traduction se fait dans les composants/coach (ex. `bestHandScore` rend une catégorie, `GamePage` la
traduit via `handCatLabel`).

---

## ☁️ Persistance — local d'abord, cloud en miroir

`localStorage` reste la source de vérité (instantané, hors-ligne, déconnecté) ; Supabase est un **miroir**
pour rendre le COMPTE portable (changer de téléphone sans perdre sa progression). Tables dans
`supabase/schema.sql` (`subscriptions` en écriture serveur seule, `sessions` + `perf_scores` écrites par
le client sous RLS `auth.uid() = user_id`). **Après toute modif du schéma : relancer le SQL dans Supabase**
(il est idempotent). Tout appel cloud est fire-and-forget et no-op si Supabase n'est pas configuré ou si
personne n'est connecté → l'app doit se comporter à l'identique hors-ligne.

Les replays sont plafonnés dans le cloud (20 mains/session, 30 sessions/joueur) : c'est le gros morceau
et le moins coûteux à perdre. Les scores de perf, minuscules, sont synchronisés intégralement.

## 📱 Web ⇄ Electron ⇄ mobile

- **Router** : `BrowserRouter` sur le web (URLs propres, partageables, indexables — `vercel.json` réécrit
  tout vers `index.html`), `HashRouter` sur Electron (`file://`). Voir `main.tsx`.
- **Code-splitting** : seules landing/auth/lobby sont eager ; tout le reste est en `React.lazy`. Ne
  ré-importe pas statiquement une page lourde dans le shell, ça annulerait le découpage.
- **Mobile** : la table se joue dans les **deux orientations**. Paysage : `compactTable` pilote le scaling.
  Portrait (`portraitTable` = portrait et largeur < 768) : ovale vertical, sièges en U (`portraitSeatPos`), barre
  d'action « une main » (FOLD / CALL / RAISE + panneau de sizing), outils du dock dans un popover (⋮). Les setups
  cash / MTT s'empilent en portrait ; le replay (`HandHistoryModal`) a aussi son ovale vertical
  (`replayPortraitPos`) + onglets Table / Journal. Plus aucun écran « tourne ton téléphone ».
  `globals.css` neutralise `backdrop-filter` sur pointeur grossier, fige `text-size-adjust` (iOS
  gonfle le texte en paysage) et gère les safe-areas (`.safe-pb` / `.safe-px`).

## 🚀 Rituel de déploiement (vers la PWA Vercel)

Le travail se fait sur la branche `feat/poker-game-engine`. `main` est déployée par Vercel.

```bash
# 1. valider (cf. règle d'or)
npm run check && npm run build:web
# 2. commit sur la branche de feature
git add -A && git commit -m "..."
# 3. fast-forward main + push (déclenche le déploiement)
git checkout main && git merge --ff-only feat/poker-game-engine && git push origin main
git checkout feat/poker-game-engine
```

**Format de commit** : `type(scope): résumé` (ex. `fix(game): ...`, `feat(coach): ...`). Corps explicatif
si non trivial. Terminer par :

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

Ne commit/push **que** si demandé. Ne jamais `--no-verify`.

---

## ✅ Checklist avant de livrer

- [ ] `npm run check` vert (typecheck + i18n + les 2 bancs + le fuzzer)
- [ ] `npm run build:web` vert
- [ ] si tu as touché au démarrage (i18n, router, auth) : **smoke test navigateur** — la landing doit
      s'afficher, le sélecteur de langue basculer, et une partie reprendre après un rechargement
- [ ] banc mis à jour si tu as changé une règle exprès
- [ ] commit `type(scope):` + `Co-Authored-By`
