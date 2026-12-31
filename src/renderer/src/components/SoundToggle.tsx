import { useState, useRef, useEffect } from 'react'
import { Volume2, VolumeX } from 'lucide-react'
import { useSoundStore } from '../store/soundStore'
import { playSound } from '../lib/sound'

// Mute toggle + volume slider (hover, focus or tap-accessible). Drop it in any header.
export default function SoundToggle({ className = '' }: { className?: string }) {
  const { muted, volume, toggleMute, setVolume } = useSoundStore()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  return (
    <div ref={wrapRef} className={`relative ${className}`}
      onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)} onBlur={e => { if (!wrapRef.current?.contains(e.relatedTarget as Node)) setOpen(false) }}>
      <button
        type="button"
        onClick={() => { const wasMuted = muted; toggleMute(); if (wasMuted) playSound('chips') }}
        aria-label={muted ? 'Unmute audio' : 'Mute audio'}
        aria-pressed={muted}
        title={muted ? 'Unmute' : 'Mute'}
        className="p-2 rounded-lg hover:bg-white/10 transition-colors text-white/60 hover:text-white/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-300/60"
      >
        {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
      </button>
      {open && !muted && (
        <div className="absolute top-full right-0 mt-1 p-2 rounded-lg bg-black/85 border border-white/10 backdrop-blur z-50">
          <input
            type="range" min={0} max={1} step={0.05} value={volume}
            aria-label="Volume"
            onChange={e => { setVolume(Number(e.target.value)); }}
            onMouseUp={() => playSound('chips')}
            onTouchEnd={() => playSound('chips')}
            className="w-24 accent-[#c9a227] cursor-pointer"
          />
        </div>
      )}
    </div>
  )
}
