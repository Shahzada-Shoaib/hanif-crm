import { useCallback, useEffect, useRef } from 'react'

const tones = {
  message: [660, 880],
  reminder: [784, 1046],
}

export function useChime(kind: keyof typeof tones) {
  const audio = useRef<AudioContext | null>(null)
  const pending = useRef(false)

  const play = useCallback(() => {
    const ctx = audio.current
    if (!ctx || ctx.state !== 'running') {
      pending.current = kind === 'reminder'
      return
    }
    pending.current = false
    const short = kind === 'message'
    tones[kind].forEach((frequency, index) => {
      const start = ctx.currentTime + index * (short ? 0.11 : 0.18)
      const end = start + (short ? 0.16 : 0.62)
      const tone = ctx.createOscillator()
      const volume = ctx.createGain()
      tone.frequency.value = frequency
      volume.gain.setValueAtTime(0, start)
      volume.gain.linearRampToValueAtTime(short ? 0.12 : 0.16, start + 0.015)
      volume.gain.exponentialRampToValueAtTime(0.0001, end)
      tone.connect(volume).connect(ctx.destination)
      tone.start(start)
      tone.stop(end)
    })
  }, [kind])

  useEffect(() => {
    function unlock() {
      if (!window.AudioContext || audio.current?.state === 'running') return
      audio.current ??= new AudioContext()
      void audio.current.resume().then(() => {
        if (pending.current) play()
      }).catch(() => { /* Retry on the next interaction. */ })
    }
    window.addEventListener('click', unlock, true)
    window.addEventListener('keydown', unlock, true)
    return () => {
      window.removeEventListener('click', unlock, true)
      window.removeEventListener('keydown', unlock, true)
      void audio.current?.close()
      audio.current = null
    }
  }, [play])

  return { play, pending }
}
