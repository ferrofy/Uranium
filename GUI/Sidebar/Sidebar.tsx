import { useState, type CSSProperties } from 'react'
import { FileText, FolderPlus, PanelLeft, Plus, SquarePen } from 'lucide-react'
import { useWorkspace } from '../Common/workspace'
import { hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import { StatusDot } from '../Common/StatusDot'
import { SidebarProjectList } from './SidebarProjectList'
import './sidebar.css'

interface SidebarProps {
  onCollapse: () => void
  onOpenInstructions?: () => void
}

export function Sidebar({ onCollapse, onOpenInstructions }: SidebarProps) {
  const { state, project, startNewChat, addProject, setRoute } = useWorkspace()
  const [closedIds, setClosedIds] = useState<string[]>([])

  function toggleExpand(projectId: string) {
    setClosedIds((prev) =>
      prev.includes(projectId) ? prev.filter((id) => id !== projectId) : [...prev, projectId],
    )
  }

  const providerCounts = new Map<string, number>()
  for (const agent of state.agents) {
    const id = resolveProvider(agent.provider).id
    providerCounts.set(id, (providerCounts.get(id) || 0) + 1)
  }

  return (
    <aside className="u-sidebar">
      <div className="u-side-brand">
        <img src="./uranium.png" width={26} height={26} alt="Uranium" />
        <strong>Uranium</strong>
        <button type="button" className="u-icon-btn" aria-label="Collapse sidebar" onClick={onCollapse}>
          <PanelLeft size={15} />
        </button>
      </div>

      <div className="u-side-primary">
        <button
          type="button"
          className="u-side-nav-btn"
          onClick={() => startNewChat(project?.id)}
        >
          <SquarePen size={14} />
          <span>New Chat</span>
        </button>
        <button
          type="button"
          className="u-side-nav-btn"
          onClick={addProject}
        >
          <FolderPlus size={14} />
          <span>New Project</span>
        </button>
        <button
          type="button"
          className="u-side-nav-btn"
          onClick={() => onOpenInstructions?.()}
        >
          <FileText size={14} />
          <span>Instructions</span>
        </button>
      </div>

      <div className="u-side-divider" />

      <div className="u-side-scroll">
        <div className="u-side-section">
          <span>Projects & History</span>
          <button type="button" className="u-icon-btn" aria-label="Add project" onClick={addProject}>
            <Plus size={13} />
          </button>
        </div>

        <SidebarProjectList
          projects={state.projects}
          closedIds={closedIds}
          onToggleExpand={toggleExpand}
        />
      </div>

      <div className="u-side-agents">
        <div className="u-side-agents-head">
          <span>Agents</span>
          <button type="button" className="u-icon-btn" aria-label="Open Agent Health" onClick={() => setRoute('health')}>
            <Plus size={12} />
          </button>
        </div>
        <div className="u-side-agent-dots">
          {state.agents.map((agent) => {
            const meta = resolveProvider(agent.provider)
            const color = normalizeHexColor(agent.color, meta.color)
            const suffix = (providerCounts.get(meta.id) || 0) > 1
              ? agent.agentFolder?.match(/\d+$/)?.[0] || agent.agentKey.match(/\d+$/)?.[0] || ''
              : ''
            const label = suffix ? `${meta.shortName} ${suffix}` : meta.shortName
            const isRetrying = agent.status === 'retrying'
            const dotColor = isRetrying ? '#f59e0b' : color
            return (
              <button
                key={agent.agentKey}
                type="button"
                className="u-side-agent-pill"
                style={
                  {
                    '--agent-accent': color,
                    borderColor: hexToRgba(color, 0.34),
                    background: hexToRgba(color, 0.08),
                  } as CSSProperties
                }
                title={`${agent.agentKey}${agent.runtime === 'wsl' ? ' · WSL' : ''} · ${isRetrying ? 'Retrying' : agent.connected ? 'Signed in' : 'Signed out'}`}
                onClick={() => setRoute('health')}
              >
                <StatusDot
                  color={dotColor}
                  active={agent.connected || agent.status === 'running' || isRetrying}
                  pulse={agent.status === 'running' || isRetrying}
                  size={6}
                />
                <span>{label}</span>
              </button>
            )
          })}
        </div>
      </div>
    </aside>
  )
}
