import { type CSSProperties, useEffect, useMemo, useRef } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Logo } from '../Common/Logo'
import { StatusDot } from '../Common/StatusDot'
import { hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import type { AgentCommandGroup, CommandItem } from '../Common/types'

export interface FilteredCommandGroup {
  group: AgentCommandGroup
  commands: CommandItem[]
}

export interface FlatCommandEntry {
  agentKey: string
  group: AgentCommandGroup
  item: CommandItem
}

interface CommandPaletteProps {
  groups: AgentCommandGroup[]
  selectedAgentKey: string | null
  activePrefix: string
  query: string
  activeIndex: number
  maxHeight?: number
  below?: boolean
  scoped?: boolean
  onHoverIndex: (index: number) => void
  onSelectAgent: (agentKey: string) => void
  onBack: () => void
  onPickCommand: (agentKey: string, item: CommandItem) => void
}

export function stripLeadingTrigger(value: string): string {
  return value.trim().replace(/^[/@$#]+/, '')
}

export function formatCommandToken(provider: string | undefined, item: CommandItem): string {
  if (item.formatted && item.formatted.trim()) {
    return item.formatted.trim()
  }
  const cleanName = stripLeadingTrigger(item.command)
  const wireId = resolveProvider(provider).wireId
  if (item.prefix === '/' && wireId === 'agy' && cleanName) {
    return `[${cleanName}] (slashCommand;${cleanName})`
  }
  if (item.prefix === '/' && wireId === 'github' && cleanName.toLowerCase() === 'swarm') {
    return '/fleet'
  }
  return item.command.startsWith(item.prefix)
    ? item.command
    : `${item.prefix}${item.command}`
}

export function sortByPos<T extends { pos?: number; agentKey: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const posA = typeof a.pos === 'number' && Number.isFinite(a.pos) ? a.pos : 999
    const posB = typeof b.pos === 'number' && Number.isFinite(b.pos) ? b.pos : 999
    if (posA !== posB) return posA - posB
    return a.agentKey.localeCompare(b.agentKey)
  })
}

export function filterCommandGroups(
  groups: AgentCommandGroup[],
  activePrefix: string,
  query: string,
  selectedAgentKey?: string | null,
): FilteredCommandGroup[] {
  const needle = stripLeadingTrigger(query).toLowerCase()
  const prefix = /^[/@$#]$/.test(activePrefix) ? activePrefix : ''
  const ordered = sortByPos(groups)
  const scoped = selectedAgentKey
    ? ordered.filter((group) => group.agentKey === selectedAgentKey)
    : ordered

  const result: FilteredCommandGroup[] = []
  for (const group of scoped) {
    const commands = (group.commands || []).filter((item) => {
      if (!item?.command) return false
      if ((item as CommandItem & { supported?: boolean }).supported === false) return false
      if (prefix && item.prefix !== prefix) return false
      if (!needle) return true
      return stripLeadingTrigger(item.command).toLowerCase().startsWith(needle)
    })
    if (commands.length > 0) {
      result.push({ group, commands })
    }
  }
  return result
}

export function flattenCommandGroups(filtered: FilteredCommandGroup[]): FlatCommandEntry[] {
  const flat: FlatCommandEntry[] = []
  for (const entry of filtered) {
    for (const item of entry.commands) {
      flat.push({ agentKey: entry.group.agentKey, group: entry.group, item })
    }
  }
  return flat
}

export function CommandPalette({
  groups,
  selectedAgentKey,
  activePrefix,
  query,
  activeIndex,
  maxHeight,
  below,
  scoped,
  onHoverIndex,
  onSelectAgent,
  onBack,
  onPickCommand,
}: CommandPaletteProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const cleanQuery = stripLeadingTrigger(query)

  const filteredGroups = useMemo(
    () => filterCommandGroups(groups, activePrefix, query, selectedAgentKey),
    [groups, activePrefix, query, selectedAgentKey],
  )

  const flatEntries = useMemo(() => flattenCommandGroups(filteredGroups), [filteredGroups])

  const selectedGroup = selectedAgentKey
    ? groups.find((group) => group.agentKey === selectedAgentKey) || null
    : null
  const selectedMeta = resolveProvider(selectedGroup?.provider)
  const selectedColor = normalizeHexColor(selectedGroup?.color, selectedMeta.color)
  const safeActiveIndex =
    flatEntries.length > 0 ? Math.min(Math.max(0, activeIndex), flatEntries.length - 1) : 0
  const countPulseKey = `${activePrefix}-${cleanQuery}-${selectedAgentKey || 'all'}-${flatEntries.length}`

  useEffect(() => {
    const items = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')
    items?.[safeActiveIndex]?.scrollIntoView({ block: 'nearest' })
  }, [safeActiveIndex, selectedAgentKey, filteredGroups.length])

  let optionCursor = 0

  return (
    <div
      className={below ? 'u-cmd-palette is-below' : 'u-cmd-palette'}
      role="listbox"
      aria-label={selectedAgentKey ? `${selectedAgentKey} commands` : 'Commands'}
      style={maxHeight ? { maxHeight } : undefined}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="u-cmd-head">
        <div className="u-cmd-head-left">
          {selectedAgentKey && !scoped && (
            <button type="button" className="u-cmd-back" onClick={onBack}>
              <ArrowLeft size={13} />
              <span>All</span>
            </button>
          )}
          <span
            className="u-cmd-prefix-badge"
            style={
              selectedAgentKey
                ? {
                    borderColor: hexToRgba(selectedColor, 0.45),
                    background: hexToRgba(selectedColor, 0.14),
                    color: selectedColor,
                  }
                : undefined
            }
          >
            {activePrefix || '/'}
          </span>
          {selectedGroup ? (
            <>
              <Logo provider={selectedGroup.provider} size={14} color={selectedColor} />
              <strong className="u-clip" style={{ color: selectedColor, fontWeight: 600 }}>
                {selectedGroup.label || selectedGroup.agentKey}
              </strong>
            </>
          ) : (
            <span className="u-clip">
              {cleanQuery ? `${activePrefix || '/'}${cleanQuery}` : 'Commands'}
            </span>
          )}
        </div>
        <span key={countPulseKey} className={`u-cmd-meta ${cleanQuery ? 'is-filtered' : ''}`}>
          {flatEntries.length}
        </span>
      </div>

      <div className="u-cmd-list" ref={listRef}>
        {filteredGroups.length === 0 ? (
          <div className="u-cmd-empty">No matching commands</div>
        ) : (
          filteredGroups.map(({ group, commands }, groupIdx) => {
            const meta = resolveProvider(group.provider)
            const color = normalizeHexColor(group.color, meta.color)
            const posLabel =
              typeof group.pos === 'number' && Number.isFinite(group.pos) ? `#${group.pos}` : ''
            return (
              <div
                key={group.agentKey}
                className="u-cmd-group"
                style={{ '--stagger-i': Math.min(groupIdx, 6) } as CSSProperties}
              >
                {!selectedAgentKey && (
                  <button
                    type="button"
                    className="u-cmd-group-head"
                    style={
                      {
                        '--cmd-accent': color,
                        borderLeftColor: color,
                        background: hexToRgba(color, 0.08),
                      } as CSSProperties
                    }
                    onClick={() => onSelectAgent(group.agentKey)}
                  >
                    <StatusDot color={color} size={6} />
                    <Logo provider={group.provider} size={13} color={color} />
                    <span className="u-cmd-group-label u-clip">
                      {group.label || meta.shortName}
                    </span>
                    {posLabel && (
                      <span
                        className="u-cmd-pos-badge"
                        style={{
                          color,
                          borderColor: hexToRgba(color, 0.36),
                          background: hexToRgba(color, 0.12),
                        }}
                      >
                        {posLabel}
                      </span>
                    )}
                    <span className="u-cmd-group-count">{commands.length}</span>
                  </button>
                )}

                {commands.map((item, idx) => {
                  const flatIndex = optionCursor
                  optionCursor += 1
                  const active = flatIndex === safeActiveIndex
                  const displayToken = item.command.startsWith(item.prefix)
                    ? item.command
                    : `${item.prefix}${item.command}`
                  return (
                    <button
                      key={`${group.agentKey}-${item.prefix}-${item.command}-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`u-cmd-item ${active ? 'active' : ''}`}
                      style={
                        {
                          '--stagger-i': Math.min(flatIndex, 10),
                          '--cmd-accent': color,
                          '--cmd-accent-soft': hexToRgba(color, 0.14),
                          ...(active
                            ? {
                                background: hexToRgba(color, 0.14),
                                borderLeftColor: color,
                              }
                            : undefined),
                        } as CSSProperties
                      }
                      onMouseEnter={() => onHoverIndex(flatIndex)}
                      onClick={() => onPickCommand(group.agentKey, item)}
                    >
                      <span
                        className="u-cmd-prefix-badge"
                        style={{
                          color,
                          borderColor: hexToRgba(color, 0.34),
                          background: hexToRgba(color, 0.09),
                        }}
                      >
                        {item.prefix}
                      </span>
                      <span className="u-cmd-token">{displayToken}</span>
                      <span className="u-cmd-desc u-clip">{item.description}</span>
                    </button>
                  )
                })}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
