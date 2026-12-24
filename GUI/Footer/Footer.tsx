import { type CSSProperties, useEffect, useState } from 'react'
import { ipcCall } from '../Common/ipc'
import { Cpu, Folder, MemoryStick } from 'lucide-react'
import { useWorkspace } from '../Common/workspace'
import { normalizeHexColor, resolveProvider } from '../Common/providers'
import { StatusDot } from '../Common/StatusDot'
import { VersionNotice } from './VersionNotice'
import './footer.css'

interface Usage {
  cpu: number | null
  ram: number | null
  used: number
  total: number
}

function SystemUsage() {
  const [usage, setUsage] = useState<Usage>()
  useEffect(() => {
    let stopped = false
    let timer = 0
    async function refresh() {
      const next = await ipcCall<Usage>('systemUsage').catch(() => undefined)
      if (stopped) return
      setUsage(next)
      timer = window.setTimeout(refresh, 2000)
    }
    void refresh()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [])
  const percent = (value?: number | null) => value == null ? '—' : value + '%'
  const gb = (value: number) => (value / 1073741824).toFixed(1)
  return (
    <div className="u-system-usage" aria-label="System usage">
      <span title="System CPU usage"><Cpu size={13}/> CPU <b>{percent(usage?.cpu)}</b></span>
      <span title={usage ? gb(usage.used) + ' of ' + gb(usage.total) + ' GiB used' : 'System RAM usage'}>
        <MemoryStick size={14}/> RAM <b>{percent(usage?.ram)}</b>
      </span>
    </div>
  )
}

export function Footer() {
  const { project, state, selectedAgents, setRoute } = useWorkspace()
  const activeCount = state.agents.filter((a) => a.connected || a.status === 'running').length
  const runningCount = state.agents.filter((a) => a.status === 'running').length
  const retryingCount = state.agents.filter((a) => a.status === 'retrying').length
  const statusTitle = retryingCount > 0
    ? `${activeCount}/${state.agents.length} active · ${retryingCount} retrying`
    : `${activeCount}/${state.agents.length} active`

  return (
    <footer className="u-footer">
      <div className="u-footer-left">
        <span
          className={`u-footer-path u-clip ${project?.path ? 'has-project' : ''}`}
          title={project?.path || ''}
        >
          <Folder size={12} />
          <span className="u-clip">{project?.path || 'No workspace'}</span>
        </span>
      </div>

      <div className="u-footer-right">
        <SystemUsage />
        <VersionNotice />
        <button
          type="button"
          className={`u-footer-agents ${retryingCount > 0 ? 'retrying' : runningCount > 0 ? 'live' : ''}`}
          title={statusTitle}
          onClick={() => setRoute('health')}
        >
          <span className="u-footer-dots">
            {(selectedAgents.length > 0 ? selectedAgents : state.agents).slice(0, 8).map((agent, index) => {
              const meta = resolveProvider(agent.provider)
              const active = agent.connected || agent.status === 'running' || agent.status === 'retrying'
              const dotColor = agent.status === 'retrying' ? '#f59e0b' : normalizeHexColor(agent.color, meta.color)
              return (
                <span
                  key={agent.agentKey}
                  className={`u-footer-dot-slot ${active ? '' : 'inactive'}`}
                  style={{ '--dot-i': index } as CSSProperties}
                >
                  <StatusDot
                    color={dotColor}
                    active={active}
                    pulse={agent.status === 'running' || agent.status === 'retrying'}
                    title={agent.agentKey}
                    size={6}
                  />
                </span>
              )
            })}
          </span>
          <span>
            {activeCount}/{state.agents.length}
            {retryingCount > 0 ? ` · ${retryingCount} retrying` : ''}
          </span>
        </button>
      </div>
    </footer>
  )
}
