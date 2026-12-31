// ─────────────────────────────────────────────────────────────────────────────
// The ONE place for the legal identity of the service (mentions légales, CGV, privacy, contact).
// Every `[À COMPLÉTER …]` value MUST be filled by the owner before going live — they are
// deliberately obvious so a forgotten one is visible on /legal/* instead of silently wrong.
// Pure constants: no React, no i18n (the pages translate the surrounding text).
// ─────────────────────────────────────────────────────────────────────────────

import { BRAND } from './brand'

export const LEGAL = {
  /** Brand / service name shown in the documents. */
  serviceName: BRAND.name,
  /** Publisher (éditeur). Status stays generic until the owner fills the real identity. */
  publisherName: 'Hicham AMMOR EI',
  publisherStatus: 'Entrepreneur individuel (EI), France',
  publisherAddress: '2 rue d\'Alembert, 95100 Argenteuil, France',
  siret: '989 487 269 00015',
  vatNumber: 'TVA non applicable, art. 293 B du CGI',
  /** Directeur de la publication — by default the publisher himself. */
  publicationDirector: 'Hicham AMMOR',
  supportEmail: (import.meta.env.VITE_SUPPORT_EMAIL as string | undefined) || BRAND.email,
  /** Expected first answer delay, in business days. */
  responseDays: 3,
  /** Médiateur de la consommation (mandatory for B2C in France, art. L612-1 C. conso). */
  mediatorName: '[À COMPLÉTER : nom du médiateur de la consommation]',
  mediatorUrl: '[À COMPLÉTER : site web du médiateur]',
  host: {
    name: 'Vercel Inc.',
    address: '440 N Barranca Ave #4133, Covina, CA 91723, USA',
    url: 'https://vercel.com',
  },
  processors: {
    storage: { name: 'Supabase Inc.', role: 'database & authentication', url: 'https://supabase.com/privacy' },
    payments: { name: 'Stripe Payments Europe Ltd.', role: 'payments', url: 'https://stripe.com/privacy' },
    hosting: { name: 'Vercel Inc.', role: 'hosting', url: 'https://vercel.com/legal/privacy-policy' },
    alerts: { name: 'Telegram FZ-LLC', role: 'operational admin notifications (signup / checkout / PRO)', url: 'https://telegram.org/privacy' },
  },
  /** CNIL — the French data-protection authority (complaints). */
  cnilUrl: 'https://www.cnil.fr/fr/plaintes',
  /** EU online dispute resolution platform. */
  odrUrl: 'https://ec.europa.eu/consumers/odr',
  /** Date of the current version of every legal document (ISO). */
  lastUpdated: '2026-12-27',
} as const

/** The four public documents served by pages/LegalPage.tsx at /legal/<doc>. */
export const LEGAL_DOCS = ['mentions', 'cgv', 'privacy', 'contact'] as const
export type LegalDoc = (typeof LEGAL_DOCS)[number]

export function isLegalDoc(x: string | undefined): x is LegalDoc {
  return !!x && (LEGAL_DOCS as readonly string[]).includes(x)
}

/** Interpolation values shared by every legal i18n string (t(key, legalVars())). */
export function legalVars(): Record<string, string | number> {
  return {
    service: LEGAL.serviceName,
    site: typeof window !== 'undefined' ? window.location.origin : '',
    publisher: LEGAL.publisherName,
    status: LEGAL.publisherStatus,
    address: LEGAL.publisherAddress,
    siret: LEGAL.siret,
    vat: LEGAL.vatNumber,
    director: LEGAL.publicationDirector,
    email: LEGAL.supportEmail,
    days: LEGAL.responseDays,
    mediator: LEGAL.mediatorName,
    mediatorUrl: LEGAL.mediatorUrl,
    hostName: LEGAL.host.name,
    hostAddress: LEGAL.host.address,
    hostUrl: LEGAL.host.url,
    storage: LEGAL.processors.storage.name,
    payments: LEGAL.processors.payments.name,
    cnil: LEGAL.cnilUrl,
    odr: LEGAL.odrUrl,
  }
}
