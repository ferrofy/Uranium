import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ChevronUp,
  Lock,
  MessageSquare,
  MessagesSquare,
  Square,
} from 'lucide-react'
import { ipcCall } from '../Common/ipc'
import { formatChatPrompt, getErrorMessage } from '../Common/format'
import { useWorkspace } from '../Common/workspace'
import type {
  AgentRecord,
  ChatDetail,
  ChatDraft,
  ChatMessage,
  ChatSummary,
} from '../Common/types'
import { AgentHealthStrip } from '../AgentHealth/AgentHealthStrip'
import { SearchBox } from '../SearchBox/SearchBox'
import { LiveActivityStrip } from './LiveActivityStrip'
import { MessageCard } from './MessageCard'
import { CommunicationTab } from './CommunicationTab'
import { AgentsPvtTab } from './AgentsPvtTab'
import { WorkTab } from './WorkTab'
import './chatView.css'

type ChatTab = 'chat' | 'comm' | 'pvt' | 'work'

interface ChatViewProps {
  chat: ChatSummary
  agentsHidden?: boolean
  onToggleAgentsHidden?: () => void
  onEditAgent?: (agent: AgentRecord) => void
  draftKey?: string
  draft?: ChatDraft
  onDraftChange?: (patch: Partial<ChatDraft>) => void
  onDraftClear?: () => void
}

export function ChatView(props: ChatViewProps) {
  return <ChatSession key={JSON.stringify([props.chat.projectId, props.chat.chatId])} {...props} />
}

function ChatSession({
  chat,
  agentsHidden,
  onToggleAgentsHidden,
  onEditAgent,
  draftKey,
  draft,
  onDraftChange,
  onDraftClear,
}: ChatViewProps) {
  const { state, notify, refreshState, getDraft } = useWorkspace()
  const resolvedDraftKey = draftKey || chat.chatId
  const activeDraft = draft ?? getDraft(resolvedDraftKey)
  const draftPreview =
    activeDraft.mode === 'individual'
      ? Object.values(activeDraft.promptsByAgent || {})
          .find((val) => typeof val === 'string' && val.trim().length > 0)
          ?.trim()
          .replace(/\s+/g, ' ') || ''
      : (activeDraft.prompt || '').trim().replace(/\s+/g, ' ')
  const [tab, setTab] = useState<ChatTab>('chat')
  const [detail, setDetail] = useState<ChatDetail | null>(null)
  const [readError, setReadError] = useState('')
  const [reload, setReload] = useState(0)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const isRunning = chat.status === 'running' || (chat.activeAgents?.length || 0) > 0
  const messages: ChatMessage[] = Array.isArray(detail?.messages) ? detail.messages : []
  const hasActivity = isRunning || messages.length > 0 || (chat.messageCount || 0) > 0
  const [composerExpanded, setComposerExpanded] = useState(() => !hasActivity)

  const prevHasActivityRef = useRef(hasActivity)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const scrollPositions = useRef<Partial<Record<ChatTab, number>>>({})
  const activeKeys = chat.activeAgents?.join(',') || ''
  const workByAgent = useMemo(
    () => new Map((detail?.work || []).map((item) => [item.agentKey || item.agentId, item])),
    [detail?.work],
  )

  useEffect(() => {
    if (hasActivity && !prevHasActivityRef.current) {
      setComposerExpanded(false)
    }
    prevHasActivityRef.current = hasActivity
  }, [hasActivity])

  useEffect(() => {
    let mounted = true
    ipcCall<ChatDetail>('getChat', { projectId: chat.projectId, chatId: chat.chatId })
      .then((res) => {
        if (!mounted) return
        if (!res || res.chatId !== chat.chatId || res.projectId !== chat.projectId)
          throw new Error('Could not load this conversation.')
        setDetail(res)
        setReadError('')
      })
      .catch((err) => {
        if (mounted) setReadError(getErrorMessage(err))
      })
    return () => {
      mounted = false
    }
  }, [chat.projectId, chat.chatId, chat.messageCount, chat.updatedAt, chat.status, activeKeys, reload, tab])

  const hasRetrying = tab === 'chat' && isRunning && messages.some(msg => msg.status === 'retrying')

  useEffect(() => {
    if (!hasRetrying) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasRetrying])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = tab === 'chat' && stickToBottomRef.current
      ? el.scrollHeight
      : scrollPositions.current[tab] ?? 0
  }, [tab, detail, composerExpanded])

  function handleScroll() {
    const el = scrollRef.current
    if (!el) return
    scrollPositions.current[tab] = el.scrollTop
    if (tab !== 'chat') return
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 80
  }

  const currentTask = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i]
      if (msg.sender === 'user') {
        const text = formatChatPrompt(msg.promptText || msg.response || '', state.agents).trim().replace(/\s+/g, ' ')
        if (text) return text
      }
    }
    return chat.title || ''
  }, [messages, chat.title, state.agents])

  async function handleStop() {
    try {
      await ipcCall('stopRun', { projectId: chat.projectId, chatId: chat.chatId })
      await refreshState()
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  return (
    <section className="u-chatview">
      <div className="u-chat-topbar">
        <div className="u-chat-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'chat'}
            className={`u-chat-tab ${tab === 'chat' ? 'active' : ''}`}
            onClick={() => setTab('chat')}
          >
            <MessageSquare size={12} />
            <span>Chat</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'comm'}
            className={`u-chat-tab ${tab === 'comm' ? 'active' : ''}`}
            onClick={() => setTab('comm')}
          >
            <MessagesSquare size={12} />
            <span>Communication</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'pvt'}
            className={`u-chat-tab ${tab === 'pvt' ? 'active' : ''}`}
            onClick={() => setTab('pvt')}
          >
            <Lock size={12} />
            <span>Agents_Pvt</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'work'}
            className={`u-chat-tab ${tab === 'work' ? 'active' : ''}`}
            onClick={() => setTab('work')}
          >
            <Activity size={12} />
            <span>Work</span>
          </button>
        </div>

        <div className="u-chat-topbar-right">
          {isRunning && (
            <button
              type="button"
              className="u-btn u-btn-danger u-chat-stop-btn"
              onClick={handleStop}
            >
              <Square size={10} />
              <span>Stop</span>
            </button>
          )}
        </div>
      </div>

      {tab === 'chat' && currentTask && hasActivity && (
        <div className="u-task-banner">
          <span className="u-task-label">{isRunning ? 'Current task' : 'Last task'}</span>
          <span className="u-task-text u-clip" title={currentTask}>
            {currentTask}
          </span>
        </div>
      )}

      {tab === 'chat' && (
        <LiveActivityStrip agents={state.agents} chat={chat} workByAgent={workByAgent} />
      )}

      <div key={tab} className="u-chat-scroll" role="tabpanel" ref={scrollRef} onScroll={handleScroll}>
        <div className={`u-chat-col ${tab === 'work' ? 'is-wide' : ''}`}>
          {readError && (
            <div className="u-chat-read-error" role="alert">
              <span>{readError}</span>
              <button type="button" className="u-btn" onClick={() => setReload(n => n + 1)}>Retry</button>
            </div>
          )}
          {!detail && !readError && <div className="u-empty-state loading">Loading chat…</div>}
          {detail && tab === 'chat' && (
            <>
              {messages.length === 0 ? (
                <div className="u-empty-state">Start the conversation below.</div>
              ) : (
                messages.map((msg, idx) => (
                  <MessageCard
                    key={msg.id || `msg-${idx}`}
                    message={msg}
                    index={idx}
                    agents={state.agents}
                    work={msg.agentKey ? workByAgent.get(msg.agentKey) : undefined}
                    nowMs={nowMs}
                  />
                ))
              )}
            </>
          )}
          {detail && tab === 'comm' && <CommunicationTab entries={detail.communication || []} />}
          {detail && tab === 'pvt' && <AgentsPvtTab entries={detail.agentsPvt || []} />}
          {detail && tab === 'work' && <WorkTab work={detail.work || []} />}
        </div>
      </div>

      {tab === 'chat' && (
        <div className={`u-chat-composer ${composerExpanded ? 'is-expanded' : 'is-collapsed'}`}>
          {composerExpanded ? (
            <div className="u-chat-composer-inner">
              <SearchBox
                chatId={chat.chatId}
                draftKey={resolvedDraftKey}
                draft={draft}
                onDraftChange={onDraftChange}
                onDraftClear={onDraftClear}
                placeholder="Follow up… (/, @, $, #)"
                onCollapse={hasActivity ? () => setComposerExpanded(false) : undefined}
                onSubmitted={() => setComposerExpanded(false)}
              />
              {!hasActivity && (
                <AgentHealthStrip
                  hidden={agentsHidden}
                  onToggleHidden={onToggleAgentsHidden}
                  onEdit={onEditAgent}
                />
              )}
            </div>
          ) : (
            <button
              type="button"
              className="u-followup-bar"
              onClick={() => setComposerExpanded(true)}
            >
              <span className={`u-followup-text ${draftPreview ? 'has-draft' : ''}`}>
                {draftPreview || 'Follow up…'}
              </span>
              <span className="u-followup-action">
                <ChevronUp size={14} />
              </span>
            </button>
          )}
        </div>
      )}
    </section>
  )
}
