import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, RotateCw, Terminal } from 'lucide-react'
import { copyProviderLoginUrl, copyToClipboard, ipcCall } from '../Common/ipc'
import { getErrorMessage } from '../Common/format'
import { COMING_SOON_LABEL, PROVIDERS, resolveProvider, type WireProviderId } from '../Common/providers'
import { useWorkspace } from '../Common/workspace'
import { DEFAULT_WSL_DISTRO, type SystemCheckItem, type WslStatus } from '../Common/types'
import { OnboardingRow } from './OnboardingRow'
import './onboarding.css'

const linuxCli = { agy: 'agy', codex: 'codex', github: 'copilot', kiro: 'kiro-cli' }

interface WslStatusView extends WslStatus {
  workspaceAccessible?: boolean
  wslWorkspacePath?: string
  ready?: boolean
  distroExists?: boolean
  setupHint?: string
  isRoot?: boolean
  cli?: { nativeLinux: boolean; error?: string }
}

export function OnboardingView() {
  const { state, refreshState, setRoute, notify } = useWorkspace()
  const [checking, setChecking] = useState(false)
  const [continuing, setContinuing] = useState(false)
  const [wslStatus, setWslStatus] = useState<WslStatusView | null>((state.wsl as WslStatusView) ?? null)
  const [wslProvider, setWslProvider] = useState<WireProviderId>('agy')
  const [verification, setVerification] = useState('')
  const [checkingWsl, setCheckingWsl] = useState(false)
  const [wslError, setWslError] = useState('')
  const [wslLoggingIn, setWslLoggingIn] = useState(false)
  const mountedRef = useRef(true)
  const wslReqRef = useRef(0)

  const targetDistro =
    state.workspaceSettings?.defaultWslDistro ||
    state.workspaceSettings?.wslDistro ||
    state.wsl?.distro ||
    DEFAULT_WSL_DISTRO

  const wslReady = Boolean(
    !state.wslPaused && wslStatus?.available && wslStatus.ready !== false && wslStatus.distroExists !== false &&
      (!wslStatus.cli || wslStatus.cli.nativeLinux),
  )
  const wslAgent = state.agents.find((a) =>
    a.provider === wslProvider && a.runtime === 'wsl' &&
    (a.wslDistro || DEFAULT_WSL_DISTRO).toLowerCase() === targetDistro.toLowerCase(),
  )

  const fetchWslStatus = useCallback(async (distro: string) => {
    const reqId = ++wslReqRef.current
    setWslStatus(null)
    if (state.wslPaused) {
      setCheckingWsl(false)
      setWslError('WSL is stopped. Choose Start WSL in the header.')
      return
    }
    setCheckingWsl(true)
    setWslError('')
    try {
      const res = await ipcCall<WslStatusView>('wslStatus', { distro, cliName: linuxCli[wslProvider], workspacePath: 'A:\\', probe: true })
      if (!mountedRef.current || reqId !== wslReqRef.current) return
      if (res && typeof res === 'object') {
        setWslStatus(res)
      } else {
        setWslError('Unable to check WSL status.')
      }
    } catch (err) {
      if (!mountedRef.current || reqId !== wslReqRef.current) return
      setWslError(getErrorMessage(err))
    } finally {
      if (mountedRef.current && reqId === wslReqRef.current) {
        setCheckingWsl(false)
      }
    }
  }, [wslProvider, state.wslPaused])

  useEffect(() => {
    mountedRef.current = true
    void fetchWslStatus(targetDistro)
    return () => {
      mountedRef.current = false
    }
  }, [fetchWslStatus, targetDistro])

  async function handleWslLogin(copy = false) {
    if (wslLoggingIn || checkingWsl || !wslReady) return
    setWslLoggingIn(true)
    setWslError('')
    try {
      const agent = wslAgent ?? (await ipcCall<{ agent: { agentKey: string } }>('createAgent', {
        provider: wslProvider, runtime: 'wsl', wslDistro: targetDistro,
      })).agent
      await refreshState()
      if (copy) {
        const link = await copyProviderLoginUrl(agent.agentKey, true)
        if (!link.live || !link.copied) throw new Error('Could not copy the WSL sign-in link.')
        notify('WSL login link copied. Finish signing in with your second account.')
      } else {
        const result = await ipcCall<{ launched: boolean }>('wslLogin', {
          agentKey: agent.agentKey, distro: targetDistro, provider: wslProvider, interactive: true,
        })
        if (!result.launched) throw new Error('Could not start the WSL terminal.')
        notify('Finish ' + resolveProvider(wslProvider).name + ' login in WSL, then choose Re-check.')
      }
    } catch (err) {
      if (!mountedRef.current) return
      const msg = getErrorMessage(err)
      setWslError(msg)
      notify(msg)
    } finally {
      if (mountedRef.current) setWslLoggingIn(false)
    }
  }

  const checkItems: SystemCheckItem[] =
    state.systemCheck.length > 0
      ? state.systemCheck
      : PROVIDERS.map((p) => {
          const agent = state.agents.find((a) => resolveProvider(a.provider).id === p.id)
          return {
            provider: p.wireId,
            name: p.name,
            color: p.color,
            authMethod: p.signInMethod,
            installed: !!agent?.installed,
            downloadUrl: p.defaultDownloadUrl,
          }
        })

  async function rescan() {
    if (checking || continuing) return
    setChecking(true)
    try {
      await ipcCall('refresh')
      await Promise.all([refreshState(), fetchWslStatus(targetDistro)])
    } catch (err) {
      if (mountedRef.current) notify(getErrorMessage(err))
    } finally {
      if (mountedRef.current) setChecking(false)
    }
  }

  async function finishOnboarding() {
    if (continuing || checking) return
    setContinuing(true)
    try {
      await ipcCall('completeOnboarding')
      await refreshState()
      if (mountedRef.current) setRoute('workspace')
    } catch (err) {
      if (mountedRef.current) notify(getErrorMessage(err))
    } finally {
      if (mountedRef.current) setContinuing(false)
    }
  }

  async function copyText(text: string) {
    const ok = await copyToClipboard(text)
    if (mountedRef.current) notify(ok ? 'Code copied.' : 'Copy failed.')
  }

  async function handleCopyLink(agentKey: string, start: boolean): Promise<boolean> {
    try {
      const res = await copyProviderLoginUrl(agentKey, start)
      if (res?.copied) {
        if (res.live || start) await refreshState()
        if (mountedRef.current) notify('Link copied.')
        return true
      }
      if (mountedRef.current) notify('Copy failed.')
      return false
    } catch (err) {
      if (mountedRef.current) notify(getErrorMessage(err))
      return false
    }
  }

  async function handleSubmitCode(agentKey: string, code: string): Promise<boolean> {
    try {
      await ipcCall('submitLoginCode', { agentKey, code })
      await refreshState()
      return true
    } catch (err) {
      if (mountedRef.current) notify(getErrorMessage(err))
      return false
    }
  }

  const wslNote =
    wslError ||
    wslStatus?.error ||
    wslStatus?.cli?.error ||
    wslStatus?.message ||
    (wslStatus?.isRoot ? 'WSL runs as root. Use a regular Linux user for your agent.' : '') ||
    (!wslReady && wslStatus?.setupHint ? wslStatus.setupHint : '')

  const wslBadgeLabel =
    checkingWsl && !wslStatus
      ? 'Checking…'
      : wslReady
        ? wslAgent?.connected ? 'Signed in' : 'Ready'
        : wslStatus?.cli && wslStatus.ready
          ? 'Install ' + linuxCli[wslProvider]
        : wslStatus?.distroExists === false
          ? 'Missing'
          : 'Offline'

  return (
    <section className="u-onboard">
      <div className="u-onboard-shell">
        <div className="u-onboard-head">
          <img src="./uranium.png" alt="Uranium" />
          <h1>Welcome to Uranium</h1>
          <p>Account 1 runs on Windows. Use the WSL panel below for Account 2.</p>
        </div>

        <div className="u-onboard-grid">
          {checkItems.map((item) => {
            const meta = resolveProvider(item.provider)
            const primaryAgent = state.agents.find(
              (a) => resolveProvider(a.provider).id === meta.id && a.runtime !== 'wsl',
            )
            return (
              <OnboardingRow
                key={item.provider}
                item={item}
                primaryAgent={primaryAgent}
                onDownload={(provider) =>
                  ipcCall('openDownload', { provider }).then(() => {}).catch((err) => notify(getErrorMessage(err)))
                }
                onSignIn={(agentKey, method) =>
                  ipcCall('signIn', { agentKey, method })
                    .then(() => refreshState())
                    .catch((err) => notify(getErrorMessage(err)))
                }
                onCopyLink={handleCopyLink}
                onCancelLogin={(agentKey) =>
                  ipcCall('cancelLogin', { agentKey }).then(() => {}).catch((err) => notify(getErrorMessage(err)))
                }
                onOpenLoginUrl={(agentKey) =>
                  ipcCall('openLoginUrl', { agentKey }).then(() => {}).catch((err) => notify(getErrorMessage(err)))
                }
                onSubmitCode={handleSubmitCode}
                onCopy={copyText}
              />
            )
          })}
        </div>

        <div className="u-wsl-card">
          <div className="u-wsl-card-top">
            <div className="u-wsl-card-meta">
              <Terminal size={15} />
              <strong>Account 2 · WSL</strong>
              <select
                aria-label="Account 2 provider"
                value={wslProvider}
                disabled={wslLoggingIn}
                onChange={(e) => {
                  setWslStatus(null)
                  setVerification('')
                  setWslProvider(e.target.value as WireProviderId)
                }}
              >
                {PROVIDERS.map(p => <option key={p.wireId} value={p.wireId}>{p.name}</option>)}
              </select>
              <span className="u-pill">{wslStatus?.distro || targetDistro}</span>
              <span className={`u-pill ${wslReady ? 'yes' : 'no'}`}>{wslBadgeLabel}</span>
            </div>
            <div className="u-wsl-actions">
              {wslAgent?.connecting && (
                <button type="button" className="u-btn" onClick={() => ipcCall('cancelLogin', { agentKey: wslAgent.agentKey }).catch(e => notify(getErrorMessage(e)))}>
                  Cancel
                </button>
              )}
              <button type="button" className="u-btn" disabled={wslLoggingIn || checkingWsl || !wslReady}
                onClick={() => void handleWslLogin(true)}>
                Copy Link
              </button>
              <button
                type="button"
                className="u-btn u-login-btn"
                disabled={wslLoggingIn || checkingWsl || !wslReady || wslAgent?.connecting}
                onClick={() => void handleWslLogin()}
              >
                <span>{wslLoggingIn ? 'Opening…' : 'Account 2 Login'}</span>
              </button>
            </div>
          </div>
          {wslAgent?.connecting && (
            <div className="u-wsl-actions">
              <span>Finish sign-in for {resolveProvider(wslProvider).name} in WSL.</span>
              {wslAgent.login?.code && <button type="button" className="u-btn" title="Copy code" onClick={() => copyText(wslAgent.login!.code)}>{wslAgent.login.code}</button>}
              {wslAgent.login?.awaitingCode && <>
                <input aria-label="WSL verification code" placeholder="Verification code" value={verification} onChange={e => setVerification(e.target.value)}/>
                <button type="button" className="u-btn" disabled={!verification.trim()} onClick={async () => {
                  if (await handleSubmitCode(wslAgent.agentKey, verification.trim())) setVerification('')
                }}>Submit</button>
              </>}
            </div>
          )}
          {wslStatus?.wslWorkspacePath && (
            <div className="u-wsl-mount">
              {wslStatus.workspaceAccessible ? 'A: available at /mnt/a' : 'A: unavailable. Check /mnt/a before choosing a project on that drive.'}
            </div>
          )}
          {wslNote && (
            <div className="u-wsl-card-error" role="status">
              {wslNote}
            </div>
          )}
        </div>

        <div className="u-coming-soon">
          <span>{state.comingSoon?.label || COMING_SOON_LABEL}</span>
          <span className="u-pill">Planned</span>
        </div>

        <div className="u-onboard-foot">
          <button type="button" className="u-btn" disabled={checking || continuing} onClick={rescan}>
            <RotateCw size={14} className={checking ? 'u-spin' : ''} />
            <span>Re-check</span>
          </button>
          <button
            type="button"
            className="u-btn u-btn-primary"
            disabled={continuing || checking}
            onClick={finishOnboarding}
          >
            <span>{continuing ? 'Continuing…' : 'Continue'}</span>
            <ArrowRight size={14} />
          </button>
        </div>
      </div>
    </section>
  )
}
