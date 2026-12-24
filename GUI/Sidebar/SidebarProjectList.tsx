import { Folder, FolderOpen, History, MessageSquare, Pencil, Plus, RotateCw, Trash2 } from 'lucide-react'
import { useWorkspace } from '../Common/workspace'
import type { ProjectRecord } from '../Common/types'

interface SidebarProjectListProps {
  projects: ProjectRecord[]
  closedIds: string[]
  onToggleExpand: (projectId: string) => void
}

function isNoProjectItem(proj: ProjectRecord): boolean {
  return proj.id === 'no-project' || Boolean(proj.isNoProject)
}

export function SidebarProjectList({
  projects,
  closedIds,
  onToggleExpand,
}: SidebarProjectListProps) {
  const {
    project: activeProject,
    chat: activeChat,
    route,
    selectProject,
    selectChat,
    startNewChat,
    openRenameChat,
    openDeleteChat,
  } = useWorkspace()

  if (!projects.length) {
    return <div className="u-side-empty">No projects yet</div>
  }

  const ordered = [
    ...projects.filter((p) => !isNoProjectItem(p)),
    ...projects.filter((p) => isNoProjectItem(p)),
  ]

  return (
    <>
      {ordered.map((proj) => {
        const isNoProj = isNoProjectItem(proj)
        const isOpen = !closedIds.includes(proj.id)
        const isActiveProj = route === 'workspace' && activeProject?.id === proj.id
        return (
          <div className="u-proj-group" key={proj.id}>
            <div className={`u-proj-row ${isActiveProj ? 'active' : ''}`}>
              <button
                type="button"
                className={`u-proj-btn ${isActiveProj ? 'active' : ''}`}
                title={isNoProj ? 'History only' : proj.path}
                onClick={() => {
                  if (isActiveProj) {
                    onToggleExpand(proj.id)
                  } else {
                    selectProject(proj.id)
                  }
                }}
              >
                {isNoProj ? (
                  <History size={14} />
                ) : isOpen ? (
                  <FolderOpen size={14} />
                ) : (
                  <Folder size={14} />
                )}
                <span className="u-clip">{proj.name}</span>
              </button>
              <button
                type="button"
                className="u-icon-btn"
                title={`New chat in ${proj.name}`}
                aria-label={`New chat in ${proj.name}`}
                onClick={() => startNewChat(proj.id)}
              >
                <Plus size={13} />
              </button>
            </div>

            {isOpen && (
              <div className="u-chat-list">
                {proj.chats.length === 0 ? (
                  <div className="u-side-empty u-chat-empty">No chats yet</div>
                ) : (
                  proj.chats.map((item) => {
                    const isSelected =
                      route === 'workspace' &&
                      activeProject?.id === proj.id &&
                      activeChat?.chatId === item.chatId
                    const isRunning = item.status === 'running' || (item.activeAgents?.length || 0) > 0
                    const targetChat = {
                      ...item,
                      projectId: item.projectId || proj.id,
                      projectName: item.projectName || proj.name,
                    }
                    return (
                      <div className={`u-chat-row ${isSelected ? 'active' : ''}`} key={item.chatId}>
                        <button
                          type="button"
                          className={`u-chat-btn ${isSelected ? 'active' : ''}`}
                          title={`History/${targetChat.projectName}/${targetChat.title}`}
                          onClick={() => selectChat(proj.id, targetChat.chatId)}
                        >
                          {isRunning ? (
                            <RotateCw size={12} className="u-spin" />
                          ) : (
                            <MessageSquare size={12} />
                          )}
                          <span className="u-clip">{targetChat.title}</span>
                        </button>
                        <div className="u-chat-row-actions">
                          <button
                            type="button"
                            className="u-chat-mini-btn"
                            aria-label={`Rename ${targetChat.title}`}
                            onClick={() => openRenameChat(targetChat)}
                          >
                            <Pencil size={11} />
                          </button>
                          {!isRunning && (
                            <button
                              type="button"
                              className="u-chat-mini-btn danger"
                              aria-label={`Delete ${targetChat.title}`}
                              onClick={() => openDeleteChat(targetChat)}
                            >
                              <Trash2 size={11} />
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}
