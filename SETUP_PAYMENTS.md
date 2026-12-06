# Activer les paiements (Stripe) — guide

Tout le code est déjà là et **inerte**. Pour encaisser : créer 2 Payment Links, 1 webhook,
coller quelques clés dans Vercel et lancer un SQL. ~20-30 min. Aucune ligne de code à écrire.

## 1) Base de données (Supabase) — 2 min
1. Supabase → ton projet → **SQL Editor** → **New query**.
2. Colle le contenu de [`supabase/schema.sql`](supabase/schema.sql) → **Run** (idempotent).
   (Table `subscriptions` + RLS : chaque user ne lit que sa ligne, seul le serveur écrit.)

## 2) Stripe — le produit et les 2 Payment Links — ~10 min
1. **Product catalog → + Add product** « YourPoker — MEMBRE PRO » avec **2 prix récurrents** :
   - **14,99 €** / mois
   - **89 €** / an
2. **Payment Links → + New** : un lien pour le prix mensuel, un pour l'annuel.
   - Onglet *After payment* : redirige vers `https://your-poker.vercel.app/pricing`.
3. Copie les **2 URLs** (`https://buy.stripe.com/...`).

L'app ajoute elle-même `?client_reference_id=<id du compte>&prefilled_email=<email>` :
le visiteur doit être **connecté** avant de payer (sinon il est envoyé sur /auth d'abord).

## 3) Webhook Stripe — ~5 min
1. **Developers → Webhooks → + Add endpoint**.
2. **URL** : `https://your-poker.vercel.app/api/stripe-webhook`
3. **Events** : `checkout.session.completed`, `customer.subscription.updated`,
   `customer.subscription.deleted`.
4. Copie le **Signing secret** (`whsec_...`).

## 4) Clés dans Vercel — ~5 min
Vercel → projet `your-poker` → **Settings → Environment Variables** (Production) :

| Name | Value |
|---|---|
| `VITE_STRIPE_CHECKOUT_MONTHLY` | Payment Link **mensuel** (étape 2) |
| `VITE_STRIPE_CHECKOUT_YEARLY` | Payment Link **annuel** (étape 2) |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` (étape 3) |
| `SUPABASE_URL` | même valeur que `VITE_SUPABASE_URL` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Settings → API → **service_role** (⚠️ SECRET) |
| `STRIPE_SECRET_KEY` *(optionnel)* | clé restreinte « Subscriptions : Read » — plan et date de fin exacts dès le paiement |

Puis **Redeploy** : les `VITE_...` sont figées au build.

## 5) Tester — 2 min
1. Stripe en **mode test** (Payment Links + webhook de test, carte `4242 4242 4242 4242`).
2. Connecté sur le site → **S'abonner** → paiement → retour sur l'app.
3. Le webhook écrit `status=active` dans `subscriptions` → au rechargement, 👑 **MEMBRE PRO**.

---

### Comment ça marche
- `checkout.session.completed` relie l'abonnement `sub_...` au compte (`client_reference_id`)
  et le stocke dans la colonne `ls_subscription_id`.
- `customer.subscription.updated` : renouvellement (nouvelle date de fin), annulation en fin de
  période (`cancelled` → PRO jusqu'à la date payée), carte refusée (PRO gardé pendant les relances).
- `customer.subscription.deleted` → `expired` (définitif : un ancien événement arrivé en retard
  ne peut pas le ressusciter).
- Signature vérifiée avec `crypto` (HMAC-SHA256 de `t.corps`, fenêtre de 5 min) : `api/_stripe.ts`,
  testé par le banc coach (section AA).
- L'app lit ce statut au login (`refreshProFromServer`) → `isPro` vient du **serveur**.
