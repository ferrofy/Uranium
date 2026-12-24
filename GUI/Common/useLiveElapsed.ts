import { useEffect, useRef, useState } from 'react'

export function useLiveElapsed(baseMs: number, running: boolean): number {
  const safeBase = Number.isFinite(baseMs) ? Math.max(0, baseMs) : 0
  const startRef = useRef<number | null>(null)
  const [extraMs, setExtraMs] = useState(0)

  useEffect(() => {
    if (!running) {
      startRef.current = null
      setExtraMs(0)
      return
    }
    startRef.current = Date.now()
    setExtraMs(0)
    const timer = window.setInterval(() => {
      if (startRef.current !== null) {
        setExtraMs(Math.max(0, Date.now() - startRef.current))
      }
    }, 500)
    return () => window.clearInterval(timer)
  }, [safeBase, running])

  return safeBase + (running ? extraMs : 0)
}
