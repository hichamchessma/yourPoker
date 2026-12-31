import { resolve } from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { buildStamp } from './scripts/buildStamp'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  envDir: resolve(__dirname, '.'),
  define: buildStamp,
  plugins: [
    react(),
    // PWA — makes the web build installable ("Add to Home Screen") with offline
    // caching. Only affects the web (browser) build; the Electron build uses
    // electron.vite.config.ts and never loads this plugin. autoUpdate + skipWaiting
    // keep installs fresh on every deploy (no stale-cache lock-in).
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.ico'],
      manifest: {
        name: 'PokerBrio — Elite Poker Coaching',
        short_name: 'PokerBrio',
        description: 'Coach poker IA en temps réel : cash games, tournois MTT, ranges GTO & Exploit et analyse de mains.',
        lang: 'fr',
        theme_color: '#0a1120',
        background_color: '#05070e',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      },
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        globPatterns: ['**/*.{js,css,html,webp,png,svg,woff2,ttf}'],
        // The "Angry Coach" images are large (~3.6 MB) and only needed when the alarm
        // fires → keep them OUT of the install precache; the browser fetches + caches
        // them on demand. Everything else (cards, fonts, bundles) stays offline-ready.
        globIgnores: ['**/assets/cards/enervement*.png', '**/assets/hero/*.webp', '**/og-image*.png'],   // landing hero photos & share previews: never precached
        navigateFallbackDenylist: [/^\/api\//, /^\/guides\//, /^\/glossaire-poker\.html$/, /^\/poker-glossary\.html$/, /^\/glosario-poker\.html$/, /^\/sitemap\.xml$/, /^\/robots\.txt$/, /^\/llms\.txt$/],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024
      }
    })
  ],
  css: {
    postcss: resolve(__dirname, 'postcss.config.js')
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/renderer/src'),
      '@renderer': resolve(__dirname, 'src/renderer/src')
    }
  },
  // Web (browser) build target — a standalone static SPA. HashRouter means no server
  // rewrites are needed, so the output deploys as-is to any static host (Vercel/Netlify).
  build: {
    outDir: resolve(__dirname, 'dist-web'),
    emptyOutDir: true,
    // Split the long-lived vendor libraries out of the app bundle: they change far
    // less often than our code, so a redeploy no longer invalidates ~400 KB of
    // React/framer/supabase in every visitor's cache.
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          motion: ['framer-motion'],
          supabase: ['@supabase/supabase-js'],
          i18n: ['i18next', 'react-i18next']
        }
      }
    }
  },
  server: {
    port: 5173
  }
})
