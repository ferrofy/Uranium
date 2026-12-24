import { useState } from 'react'
import { ipcCall } from '../Common/ipc'
import { getErrorMessage } from '../Common/format'
import { Activity, Clock, PanelLeft, Plus, Power, SlidersHorizontal } from 'lucide-react'
import { useWorkspace } from '../Common/workspace'
import { formatDuration } from '../Common/format'
import { useLiveElapsed } from '../Common/useLiveElapsed'
import { WindowControls } from './WindowControls'
import './header.css'

interface HeaderProps {
  sidebarCollapsed: boolean
  onExpandSidebar: () => void
}

export function Header({ sidebarCollapsed, onExpandSidebar }: HeaderProps) {
  const { project, chat, route, setRoute, startNewChat, state, refreshState, notify } = useWorkspace()
  const [wslBusy, setWslBusy] = useState(false)
  const paused = state.wslPaused
  async function toggleWsl() {
    if (wslBusy) return
    setWslBusy(true)
    try {
      const result = await ipcCall(paused ? 'startWsl' : 'stopWsl')
      if (result !== false) {
        await refreshState()
        notify(paused ? 'WSL checks resumed.' : 'WSL stopped.')
      }
    } catch (error) {
      notify(getErrorMessage(error))
    } finally {
      setWslBusy(false)
    }
  }
  const isLive = chat?.status === 'running' || (chat?.activeAgents?.length || 0) > 0
  const elapsedMs = useLiveElapsed(chat?.totalDurationMs || 0, isLive)

  const titleLabel =
    route === 'health'
      ? 'Agent Health'
      : route === 'onboarding'
        ? 'Setup'
        : chat?.title || 'New Chat'

  return (
    <header className="u-header">
      {sidebarCollapsed && (
        <>
          <button
            type="button"
            className="u-icon-btn u-header-expand-btn"
            aria-label="Show sidebar"
            onClick={onExpandSidebar}
          >
            <PanelLeft size={16} />
          </button>
          <div className="u-header-brand">
            <img src="./uranium.png" width={22} height={22} alt="Uranium" />
            <strong>Uranium</strong>
          </div>
        </>
      )}

      <div className="u-header-crumbs">
        {project && route === 'workspace' && (
          <>
            <span key={project.id} className="u-header-project u-clip">{project.name}</span>
            <span className="u-header-sep">/</span>
          </>
        )}
        <span key={`${route}-${titleLabel}`} className="u-header-chat u-clip">{titleLabel}</span>
      </div>

      {route === 'workspace' && chat && (
        <div className={`u-header-chip ${isLive ? 'live' : ''}`} title="Total chat time">
          <Clock size={12} />
          <span>{formatDuration(elapsedMs)}</span>
        </div>
      )}

      <div className="u-header-actions">
        <button
          type="button"
          className={'u-header-action ' + (paused ? 'u-start-wsl' : 'u-stop-wsl')}
          disabled={wslBusy}
          onClick={toggleWsl}
          title={paused ? 'Resume WSL agents' : 'Shut down all WSL distributions'}
          aria-label={paused ? 'Start WSL' : 'Stop WSL'}
        >
          <Power size={13} />
          <span>{wslBusy ? 'Please wait…' : paused ? 'Start WSL' : 'Stop WSL'}</span>
        </button>
        <button
          type="button"
          data-action="health"
          className={`u-header-action ${route === 'health' ? 'active' : ''}`}
          onClick={() => setRoute(route === 'health' ? 'workspace' : 'health')}
        >
          <Activity size={13} />
          <span>Agent Health</span>
        </button>
        <button
          type="button"
          data-action="setup"
          className={`u-header-action ${route === 'onboarding' ? 'active' : ''}`}
          onClick={() => setRoute(route === 'onboarding' ? 'workspace' : 'onboarding')}
        >
          <SlidersHorizontal size={13} />
          <span>Setup</span>
        </button>
        <button
          type="button"
          data-action="new"
          className="u-header-action"
          onClick={() => startNewChat(project?.id)}
        >
          <Plus size={13} />
          <span>New Chat</span>
        </button>
      </div>

      <WindowControls />
    </header>
  )
}
