import { useEffect, useRef, useState } from 'react'
import { Check, Globe, Link2, Monitor, RotateCw } from 'lucide-react'
import { hexToRgba } from './providers'

interface LoginActionsProps {
  agentKey?: string
  accentColor: string
  installed: boolean
  connecting: boolean
  onSignIn: (agentKey: string, method: 'system' | 'browser') => void
  onCopyLink: (agentKey: string, start: boolean) => Promise<boolean>
}

export function LoginActions({
  agentKey,
  accentColor,
  installed,
  connecting,
  onSignIn,
  onCopyLink,
}: LoginActionsProps) {
  const [copying, setCopying] = useState(false)
  const [copied, setCopied] = useState(false)
  const timerRef = useRef(0)
  const copyingRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      window.clearTimeout(timerRef.current)
    }
  }, [])

  useEffect(() => {
    window.clearTimeout(timerRef.current)
    setCopied(false)
  }, [agentKey])

  async function handleCopy() {
    if (!agentKey || copyingRef.current) return
    copyingRef.current = true
    setCopying(true)
    try {
      const ok = await onCopyLink(agentKey, installed && !connecting)
      if (ok && mountedRef.current) {
        setCopied(true)
        window.clearTimeout(timerRef.current)
        timerRef.current = window.setTimeout(() => {
          if (mountedRef.current) setCopied(false)
        }, 2000)
      }
    } finally {
      copyingRef.current = false
      if (mountedRef.current) setCopying(false)
    }
  }

  const loginDisabled = !agentKey || !installed || connecting

  return (
    <div className="u-login-actions">
      <button
        type="button"
        className="u-btn u-login-btn"
        disabled={loginDisabled}
        style={!loginDisabled ? { borderColor: hexToRgba(accentColor, 0.36) } : undefined}
        onClick={() => agentKey && onSignIn(agentKey, 'system')}
      >
        <Monitor size={12} />
        <span>System Login</span>
      </button>
      <button
        type="button"
        className="u-btn u-login-btn"
        disabled={loginDisabled}
        style={!loginDisabled ? { borderColor: hexToRgba(accentColor, 0.36) } : undefined}
        onClick={() => agentKey && onSignIn(agentKey, 'browser')}
      >
        <Globe size={12} />
        <span>Browser Login</span>
      </button>
      <button
        type="button"
        className={`u-btn u-login-btn ${copied ? 'copied' : ''}`}
        disabled={!agentKey || copying}
        onClick={handleCopy}
      >
        {copying ? (
          <RotateCw size={12} className="u-spin" />
        ) : copied ? (
          <Check size={12} />
        ) : (
          <Link2 size={12} />
        )}
        <span>{copied ? 'Copied' : 'Copy Link'}</span>
      </button>
    </div>
  )
}
