import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Download, ExternalLink, RotateCw, X } from 'lucide-react'
import { LoginActions } from '../Common/LoginActions'
import { Logo } from '../Common/Logo'
import { hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import type { AgentRecord, SystemCheckItem } from '../Common/types'

interface OnboardingRowProps {
  item: SystemCheckItem
  primaryAgent?: AgentRecord
  onDownload: (provider: SystemCheckItem['provider']) => Promise<void>
  onSignIn: (agentKey: string, method: 'system' | 'browser') => Promise<void>
  onCopyLink: (agentKey: string, start: boolean) => Promise<boolean>
  onCancelLogin: (agentKey: string) => Promise<void>
  onOpenLoginUrl: (agentKey: string) => Promise<void>
  onSubmitCode: (agentKey: string, code: string) => Promise<boolean>
  onCopy: (text: string) => void
}

export function OnboardingRow({
  item,
  primaryAgent,
  onDownload,
  onSignIn,
  onCopyLink,
  onCancelLogin,
  onOpenLoginUrl,
  onSubmitCode,
  onCopy,
}: OnboardingRowProps) {
  const [codeInput, setCodeInput] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [submittingCode, setSubmittingCode] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function runAction(fn: () => Promise<void>) {
    if (actionBusy) return
    setActionBusy(true)
    try {
      await fn()
    } finally {
      if (mountedRef.current) setActionBusy(false)
    }
  }

  async function submitCode() {
    const trimmed = codeInput.trim()
    if (!primaryAgent || !trimmed || submittingCode) return
    setSubmittingCode(true)
    try {
      const ok = await onSubmitCode(primaryAgent.agentKey, trimmed)
      if (ok && mountedRef.current) setCodeInput('')
    } finally {
      if (mountedRef.current) setSubmittingCode(false)
    }
  }

  const meta = resolveProvider(item.provider)
  const color = normalizeHexColor(item.color, meta.color)
  const connecting = !!primaryAgent?.connecting
  const connected = !!primaryAgent?.connected && !primaryAgent?.explicitLoggedOut
  const login = primaryAgent?.login
  const subtitle = item.installed
    ? primaryAgent?.accountLabel || primaryAgent?.identity || ''
    : 'Not installed'

  return (
    <div
      className="u-onboard-row"
      style={{
        borderLeftWidth: 3,
        borderLeftColor: color,
        background: `linear-gradient(90deg, ${hexToRgba(color, 0.08)} 0%, var(--surface) 45%)`,
      }}
    >
      <div className="u-onboard-top">
        <Logo provider={item.provider} size={28} />
        <div className="u-onboard-info">
          <div className="u-onboard-title">
            <strong>{item.name || meta.name}</strong>
            <span className={`u-pill ${item.installed ? 'yes' : 'no'}`}>
              {item.installed ? 'Installed' : 'Missing'}
            </span>
            {connected && (
              <span className="u-pill signed">
                <Check size={11} />
                Signed in
              </span>
            )}
          </div>
          {(subtitle || (connecting && login?.code)) && (
            <div className="u-onboard-meta">
              {subtitle && <span className="u-clip">{subtitle}</span>}
              {connecting && login?.code && (
                <button
                  type="button"
                  className="u-pill"
                  onClick={() => onCopy(login.code)}
                  title="Copy code"
                >
                  <span>{login.code}</span>
                  <Copy size={11} />
                </button>
              )}
            </div>
          )}
        </div>

        <div className="u-onboard-actions">
          {connected ? (
            <span className="u-pill yes">Ready</span>
          ) : !item.installed ? (
            <button
              type="button"
              className="u-btn u-login-btn"
              disabled={actionBusy}
              onClick={() => void runAction(() => onDownload(item.provider))}
            >
              <Download size={13} />
              <span>Download</span>
            </button>
          ) : connecting && primaryAgent ? (
            <>
              {login?.url && (
                <button
                  type="button"
                  className="u-btn u-btn-ghost u-login-btn"
                  disabled={actionBusy}
                  onClick={() => void runAction(() => onOpenLoginUrl(primaryAgent.agentKey))}
                >
                  <ExternalLink size={12} />
                  <span>Open</span>
                </button>
              )}
              <button
                type="button"
                className="u-btn u-login-btn"
                disabled={actionBusy}
                onClick={() => void runAction(() => onCancelLogin(primaryAgent.agentKey))}
              >
                <X size={12} />
                <span>Cancel</span>
              </button>
              <RotateCw size={14} className="u-spin" style={{ color }} />
            </>
          ) : null}
        </div>
      </div>

      {!connected && (
        <div className="u-onboard-login-row">
          <LoginActions
            agentKey={primaryAgent?.agentKey}
            accentColor={color}
            installed={item.installed}
            connecting={connecting || actionBusy}
            onSignIn={(agentKey, method) => {
              void runAction(() => onSignIn(agentKey, method))
            }}
            onCopyLink={onCopyLink}
          />
        </div>
      )}

      {connecting && login?.awaitingCode && primaryAgent && (
        <div className="u-login-code-row">
          <input
            placeholder="Verification code"
            value={codeInput}
            disabled={submittingCode}
            onChange={(e) => setCodeInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && codeInput.trim() && !submittingCode) {
                e.preventDefault()
                void submitCode()
              }
            }}
          />
          <button
            type="button"
            className="u-btn u-btn-primary"
            disabled={!codeInput.trim() || submittingCode}
            onClick={() => void submitCode()}
          >
            {submittingCode ? 'Submitting…' : 'Submit'}
          </button>
        </div>
      )}
    </div>
  )
}
