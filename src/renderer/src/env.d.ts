/// <reference types="vite/client" />

interface Window {
  api: {
    minimizeWindow: () => void
    maximizeWindow: () => void
    closeWindow: () => void
    openExternal: (url: string) => Promise<void>
    onAuthDeepLink: (callback: (url: string) => void) => () => void
  }
}

// Build stamp shown under the menu (see `define` in the vite configs).
declare const __APP_VERSION__: string
declare const __BUILD_ID__: string
