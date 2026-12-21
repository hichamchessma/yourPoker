import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { buildStamp } from './scripts/buildStamp'

/** The code names its public images '/assets/…': right on the web, but from file:// that is the root of the
 *  DISK. The desktop build makes them relative to index.html (one document, HashRouter: always right). */
const relativeAssets = {
  name: 'yourpoker:relative-assets',
  enforce: 'pre' as const,
  transform: (code: string, id: string): string | null =>
    /[\\/]src[\\/]renderer[\\/]src[\\/].*\.tsx?$/.test(id) ? code.replace(/(['"`(])\/assets\//g, '$1./assets/') : null
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    define: buildStamp,
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@': resolve('src/renderer/src')
      }
    },
    plugins: [relativeAssets, react()]
  }
})
