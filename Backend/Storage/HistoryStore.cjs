const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { readJsonSafe, writeJsonAtomic } = require('./fsAtomic.cjs')
const { safeSegment, assertInside } = require('./paths.cjs')
const { redactSecrets } = require('./InterAgentLog.cjs')

const NO_PROJECT_ID = 'no-project'
const MAX_AUTO_TITLE_LEN = 48

function makeNoProjectEntry(existing) {
  return {
    id: NO_PROJECT_ID,
    name: 'No Project',
    dirName: 'No_Project',
    path: '',
    isNoProject: true,
    selectedAgents: stripRemovedAgents(existing?.selectedAgents),
    access: ['turbo', 'edit', 'plan'].includes(existing?.access) ? existing.access : 'turbo',
    chats: normalizeChats(existing?.chats),
  }
}

function stripRemovedAgents(list) {
  if (!Array.isArray(list)) return []
  return list.filter((key) => {
    if (typeof key !== 'string') return false
    const lower = key.trim().toLowerCase()
    return lower && lower !== 'cursor' && !lower.startsWith('cursor_')
  })
}

function sameFsPath(a, b) {
  const left = path.resolve(String(a || ''))
  const right = path.resolve(String(b || ''))
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function dirKey(name) {
  const str = String(name || '')
  return process.platform === 'win32' ? str.toLowerCase() : str
}

function normalizeChats(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    if (typeof item.chatId !== 'string' || !item.chatId.trim()) continue
    if (seen.has(item.chatId)) continue
    seen.add(item.chatId)
    out.push(item)
  }
  return out
}

function removeDirForce(targetDir) {
  const stat = fs.lstatSync(targetDir, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isDirectory()) throw Error('History target must be a directory.')
  fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
}

function uniqueName(base, isTaken) {
  if (!isTaken(base)) return base
  for (let counter = 2; ; counter++) {
    const suffix = '_' + counter
    const name = base.slice(0, 64 - suffix.length) + suffix
    if (!isTaken(name)) return name
  }
}

function isDefaultChatTitle(title) {
  const cleaned = String(title ?? '').trim().toLowerCase()
  return !cleaned || cleaned === 'new chat' || cleaned === 'chat'
}

function deriveChatTitle(promptText, maxLen = MAX_AUTO_TITLE_LEN) {
  const collapsed = redactSecrets(String(promptText ?? ''))
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^#{1,6}\s+/, '')
    .trim()
  if (!collapsed) return 'New Chat'
  if (collapsed.length <= maxLen) return collapsed
  const cut = collapsed.slice(0, maxLen)
  const lastSpace = cut.lastIndexOf(' ')
  const trimmed = lastSpace >= Math.floor(maxLen * 0.6) ? cut.slice(0, lastSpace) : cut
  return trimmed.replace(/[,;:\-_.\s]+$/, '').slice(0, maxLen) || cut.trim()
}

function sanitizeChatMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return msg
  const next = { ...msg }
  if (typeof next.promptText === 'string') next.promptText = redactSecrets(next.promptText)
  if (typeof next.response === 'string') next.response = redactSecrets(next.response)
  if (typeof next.error === 'string') next.error = redactSecrets(next.error)
  return next
}

function sanitizeWorkEntry(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item
  const next = { ...item }
  if (typeof next.input === 'string') next.input = redactSecrets(next.input)
  if (typeof next.output === 'string') next.output = redactSecrets(next.output)
  if (typeof next.error === 'string') next.error = redactSecrets(next.error)
  return next
}

function createHistoryStore(paths) {
  function loadProjects() {
    const saved = readJsonSafe(paths.projectsFile, null)
    if (!Array.isArray(saved) && fs.existsSync(paths.projectsFile)) {
      throw Error('Could not read User_Data/projects.json. The existing file was preserved.')
    }
    if (!Array.isArray(saved) || !saved.length) {
      const fallback = [makeNoProjectEntry()]
      writeJsonAtomic(paths.projectsFile, fallback)
      return fallback
    }
    const normalized = []
    let hasNoProject = false
    let dirty = false
    for (const item of saved) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        dirty = true
        continue
      }
      const rawAgents = Array.isArray(item.selectedAgents) ? item.selectedAgents : []
      const cleanAgents = stripRemovedAgents(rawAgents)
      if (cleanAgents.length !== rawAgents.length) dirty = true
      const rawChats = Array.isArray(item.chats) ? item.chats : []
      const cleanChats = normalizeChats(rawChats)
      if (cleanChats.length !== rawChats.length) dirty = true
      if (item.id === NO_PROJECT_ID || item.isNoProject === true) {
        if (hasNoProject) {
          dirty = true
          continue
        }
        hasNoProject = true
        normalized.push(makeNoProjectEntry({ ...item, selectedAgents: cleanAgents, chats: cleanChats }))
        continue
      }
      if (typeof item.id !== 'string' || !item.id.trim()) {
        dirty = true
        continue
      }
      normalized.push({
        id: item.id,
        name: item.name,
        dirName: safeSegment(item.dirName || item.name, safeSegment(item.id, 'Project')),
        path: item.path,
        selectedAgents: cleanAgents,
        access: ['turbo', 'edit', 'plan'].includes(item.access) ? item.access : 'turbo',
        chats: cleanChats,
      })
    }
    if (!hasNoProject) {
      normalized.push(makeNoProjectEntry())
      dirty = true
    }
    if (dirty) {
      writeJsonAtomic(paths.projectsFile, normalized)
    }
    return normalized
  }

  function saveProjects(projects) {
    writeJsonAtomic(paths.projectsFile, projects)
    return projects
  }

  function projectDirName(project) {
    if (project?.id === NO_PROJECT_ID || project?.isNoProject) return 'No_Project'
    const fallback = safeSegment(project?.id, 'Project')
    return safeSegment(project?.dirName || project?.name, fallback)
  }

  function projectHistoryDir(project) {
    const dir = assertInside(paths.historyDir, projectDirName(project))
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  function chatDirName(chatSummary) {
    return safeSegment(chatSummary?.dirName, safeSegment(chatSummary?.chatId, 'Chat'))
  }

  function resolveChatDir(project, chatSummary) {
    const projName = projectDirName(project)
    const projDir = assertInside(paths.historyDir, projName)
    const chatName = chatDirName(chatSummary)
    return assertInside(projDir, chatName)
  }

  function chatDir(project, chatSummary) {
    const dir = resolveChatDir(project, chatSummary)
    fs.mkdirSync(dir, { recursive: true })
    fs.mkdirSync(assertInside(dir, 'Agents_Pvt'), { recursive: true })
    return dir
  }

  function chatJsonPath(project, chatSummary) {
    return assertInside(chatDir(project, chatSummary), 'chat.json')
  }

  function communicationJsonPath(project, chatSummary) {
    return assertInside(chatDir(project, chatSummary), 'Communication.json')
  }

  function uniqueProjectDirName(projects, label) {
    const base = safeSegment(label || 'Project', 'Project')
    const taken = new Set(projects.map((item) => dirKey(projectDirName(item))))
    taken.add('no_project')
    const isTaken = (candidate) => {
      if (taken.has(dirKey(candidate))) return true
      const full = path.join(paths.historyDir, candidate)
      return fs.existsSync(full)
    }
    return uniqueName(base, isTaken)
  }

  function createProject(projects, { name, rootPath }) {
    const rawPath = String(rootPath ?? '').trim()
    if (!rawPath) throw Error('Project path is required.')
    const resolved = path.resolve(rawPath)
    const existing = projects.find(
      (item) => !item.isNoProject && item.id !== NO_PROJECT_ID && item.path && sameFsPath(item.path, resolved),
    )
    if (existing) return existing
    const label = String(name || path.basename(resolved) || 'Project').trim()
    const next = {
      id: randomUUID(),
      name: label,
      dirName: uniqueProjectDirName(projects, label),
      path: resolved,
      selectedAgents: [],
      access: 'turbo',
      chats: [],
    }
    projects.unshift(next)
    saveProjects(projects)
    return next
  }

  function uniqueChatDirName(project, title, options = {}) {
    const base = safeSegment(title || 'Chat', 'Chat')
    const taken = new Set(
      (Array.isArray(project?.chats) ? project.chats : []).map((item) => dirKey(chatDirName(item))),
    )
    const projDir = assertInside(paths.historyDir, projectDirName(project))
    const excludeDir = options.excludeDir || ''
    const isTaken = (candidate) => {
      if (taken.has(dirKey(candidate))) return true
      const full = path.join(projDir, candidate)
      if (excludeDir && sameFsPath(full, excludeDir)) return false
      return fs.existsSync(full)
    }
    return uniqueName(base, isTaken)
  }

  function createChat(projects, project, title) {
    const cleanTitle = redactSecrets(String(title || 'New Chat')).trim().slice(0, 80) || 'New Chat'
    const now = new Date().toISOString()
    const summary = {
      chatId: randomUUID(),
      projectId: project.id,
      projectName: project.name,
      title: cleanTitle,
      dirName: uniqueChatDirName(project, cleanTitle),
      status: 'idle',
      totalDurationMs: 0,
      lastPromptDurationMs: 0,
      activeAgents: [],
      waitingMap: {},
      updatedAt: now,
      messageCount: 0,
    }
    const detail = {
      ...summary,
      createdAt: now,
      messages: [],
    }
    writeJsonAtomic(chatJsonPath(project, summary), detail)
    project.chats.unshift(summary)
    saveProjects(projects)
    return { summary, detail }
  }

  function loadChatDetail(project, summary) {
    const file = chatJsonPath(project, summary)
    const existing = readJsonSafe(file, null)
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      if (fs.existsSync(file)) throw Error('Could not read chat.json. The existing file was preserved.')
      const fresh = {
        ...summary,
        createdAt: summary.updatedAt || new Date().toISOString(),
        messages: [],
      }
      writeJsonAtomic(file, fresh)
      return fresh
    }
    if (existing.chatId && existing.chatId !== summary.chatId) {
      throw Error('History folder belongs to a different chat.')
    }
    return {
      ...summary,
      ...existing,
      chatId: summary.chatId,
      projectId: summary.projectId,
      dirName: summary.dirName || existing.dirName,
      messages: Array.isArray(existing.messages) ? existing.messages : [],
    }
  }

  function saveChatDetail(projects, project, summary, detail) {
    if (!project.chats.some((chat) => chat.chatId === summary.chatId)) throw Error('Chat not found.')
    const now = new Date().toISOString()
    const messages = Array.isArray(detail.messages) ? detail.messages.map(sanitizeChatMessage) : []
    if (typeof detail.title === 'string') {
      detail.title = redactSecrets(detail.title)
    }
    if (isDefaultChatTitle(detail.title)) {
      const firstUser = messages.find(
        (msg) => msg && msg.sender === 'user' && String(msg.promptText || msg.response || '').trim(),
      )
      if (firstUser) {
        const derived = deriveChatTitle(firstUser.promptText || firstUser.response, MAX_AUTO_TITLE_LEN)
        if (!isDefaultChatTitle(derived)) detail.title = derived
      }
    }
    const resolvedDirName = summary.dirName || detail.dirName || uniqueChatDirName(project, detail.title)
    detail.dirName = resolvedDirName
    detail.updatedAt = now
    detail.messageCount = messages.length
    Object.assign(summary, {
      title: detail.title,
      dirName: resolvedDirName,
      status: detail.status,
      totalDurationMs: Number(detail.totalDurationMs) || 0,
      lastPromptDurationMs: Number(detail.lastPromptDurationMs) || 0,
      activeAgents: Array.isArray(detail.activeAgents) ? detail.activeAgents : [],
      waitingMap: detail.waitingMap && typeof detail.waitingMap === 'object' && !Array.isArray(detail.waitingMap) ? detail.waitingMap : {},
      updatedAt: now,
      messageCount: messages.length,
    })
    writeJsonAtomic(chatJsonPath(project, summary), {
      ...detail,
      messages,
      work: Array.isArray(detail.work) ? detail.work.map(sanitizeWorkEntry) : detail.work,
    })
    saveProjects(projects)
    return detail
  }

  function renameChat(projects, project, summary, nextTitle) {
    const cleanTitle = redactSecrets(String(nextTitle ?? '')).trim()
    if (!cleanTitle || cleanTitle.length > 80) throw Error('Use a title of 1-80 characters.')
    const oldDir = resolveChatDir(project, summary)
    assertChatOwnership(projects, summary, oldDir)
    const projDir = assertInside(paths.historyDir, projectDirName(project))
    const nextDirName = uniqueChatDirName(
      { ...project, chats: project.chats.filter((item) => item.chatId !== summary.chatId) },
      cleanTitle,
      { excludeDir: oldDir },
    )
    const newDir = assertInside(projDir, nextDirName)
    const sameTarget = sameFsPath(oldDir, newDir)
    const finalDirName = sameTarget ? summary.dirName || nextDirName : nextDirName
    if (!sameTarget && fs.existsSync(oldDir)) {
      if (fs.existsSync(newDir)) throw Error('Target chat folder already exists.')
      fs.renameSync(oldDir, newDir)
    }
    summary.title = cleanTitle
    summary.dirName = finalDirName
    const detail = loadChatDetail(project, summary)
    detail.title = cleanTitle
    detail.dirName = finalDirName
    saveChatDetail(projects, project, summary, detail)
    return { chatId: summary.chatId, title: summary.title, dirName: summary.dirName }
  }

  function assertChatOwnership(projects, summary, dir) {
    for (const otherProject of projects) {
      if (!sameFsPath(path.dirname(dir), path.join(paths.historyDir, projectDirName(otherProject)))) continue
      if (otherProject.chats.some((chat) => chat !== summary && dirKey(chatDirName(chat)) === dirKey(path.basename(dir)))) {
        throw Error('History folder is shared with another chat.')
      }
    }
    const file = assertInside(dir, 'chat.json')
    if (fs.existsSync(file) && readJsonSafe(file, null)?.chatId !== summary.chatId) {
      throw Error('Cannot verify history folder ownership.')
    }
  }

  function deleteChat(projects, project, chatId) {
    const summary = project.chats.find((item) => item.chatId === chatId)
    if (!summary) throw Error('Chat not found.')
    const targetDir = resolveChatDir(project, summary)
    assertChatOwnership(projects, summary, targetDir)
    removeDirForce(targetDir)
    project.chats = project.chats.filter((item) => item.chatId !== chatId)
    saveProjects(projects)
    return true
  }

  function deleteProjectHistory(project) {
    if (!project || project.id === NO_PROJECT_ID || project.isNoProject || dirKey(projectDirName(project)) === dirKey('No_Project')) {
      throw Error('Cannot delete No Project history folder.')
    }
    const targetDir = assertInside(paths.historyDir, projectDirName(project))
    if (loadProjects().some((other) => other.id !== project.id && dirKey(projectDirName(other)) === dirKey(projectDirName(project)))) {
      throw Error('History folder is shared with another project.')
    }
    removeDirForce(targetDir)
    return true
  }

  return {
    loadProjects,
    saveProjects,
    projectHistoryDir,
    chatDir,
    chatJsonPath,
    communicationJsonPath,
    uniqueProjectDirName,
    uniqueChatDirName,
    createProject,
    createChat,
    loadChatDetail,
    saveChatDetail,
    renameChat,
    deleteChat,
    deleteProjectHistory,
  }
}

module.exports = { createHistoryStore, NO_PROJECT_ID, deriveChatTitle }
