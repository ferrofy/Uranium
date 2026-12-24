const fs = require('node:fs')
const path = require('node:path')
const { assertInside, copyMissingTree, safeSegment } = require('./paths.cjs')
const { createHistoryStore, NO_PROJECT_ID } = require('./HistoryStore.cjs')
const { readJsonSafe, writeJsonAtomic } = require('./fsAtomic.cjs')

function sameProject(a, b) {
  if (a.id === b.id) return true
  if (!a.path || !b.path || typeof a.path !== 'string' || typeof b.path !== 'string') return false
  return path.relative(a.path, b.path) === ''
}

function mergeProjects(paths, source) {
  const oldIndex = assertInside(source, path.join('User_Data', 'projects.json'))
  const oldProjects = readJsonSafe(oldIndex, null)
  const oldHistory = assertInside(source, 'History')
  const currentIndex = assertInside(paths.writableRoot, path.join('User_Data', 'projects.json'))
  const existing = fs.existsSync(currentIndex) ? readJsonSafe(currentIndex, null) : []
  if (!Array.isArray(existing)) throw Error('Cannot migrate over unreadable User_Data/projects.json.')
  if (!Array.isArray(oldProjects)) {
    if (!existing.length && (!fs.existsSync(paths.historyDir) || !fs.readdirSync(paths.historyDir).length)) {
      copyMissingTree(oldHistory, paths.historyDir)
    }
    return
  }
  const history = createHistoryStore(paths)
  const projects = existing.slice()
  const ids = new Set(projects.flatMap((p) => p.chats?.map((chat) => chat.chatId) || []))
  for (const old of oldProjects) {
    if (typeof old?.id !== 'string' || !old.id.trim()) continue
    const noProject = old.id === NO_PROJECT_ID || old.isNoProject === true
    const dir = noProject ? 'No_Project' : safeSegment(old.dirName || old.name, old.id)
    const oldProject = assertInside(oldHistory, dir)
    let project = projects.find((item) => sameProject(item, old))
    if (!project) {
      project = {
        ...old,
        dirName: noProject ? dir : history.uniqueProjectDirName(projects, dir),
        chats: [],
      }
      projects.push(project)
    }
    if (!Array.isArray(project.chats)) project.chats = []
    const newProject = history.projectHistoryDir(project)
    for (const oldChat of Array.isArray(old.chats) ? old.chats : []) {
      const chatId = oldChat?.chatId
      if (typeof chatId !== 'string' || !chatId.trim() || ids.has(chatId)) continue
      const oldName = safeSegment(oldChat.dirName, chatId)
      const oldDir = assertInside(oldProject, oldName)
      const oldDetail = readJsonSafe(assertInside(oldDir, 'chat.json'), null)
      if (!oldDetail || oldDetail.chatId !== chatId) continue
      const dirName = history.uniqueChatDirName(project, oldName)
      const newDir = assertInside(newProject, dirName)
      const identity = { projectId: project.id, projectName: project.name, dirName }
      copyMissingTree(oldDir, newDir)
      writeJsonAtomic(assertInside(newDir, 'chat.json'), { ...oldDetail, ...identity })
      project.chats.push({ ...oldChat, ...identity })
      ids.add(chatId)
    }
  }
  if (projects.length) history.saveProjects(projects)
}

function importLegacyRelease(paths) {
  const { writableRoot, releaseDir } = paths
  if (!releaseDir || path.dirname(releaseDir) !== path.join(writableRoot, 'release')) return null
  const source = assertInside(writableRoot, path.relative(writableRoot, releaseDir))
  const entries = ['History', 'User_Data', 'Data', 'Agents'].filter((name) => {
    const dir = assertInside(source, name)
    return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()
  })
  if (!entries.length) return null
  for (const target of [paths.historyDir, paths.dataDir, paths.userDataDir, paths.agentsDataDir]) {
    assertInside(writableRoot, path.relative(writableRoot, target))
  }
  const archive = assertInside(writableRoot, path.join('.uranium', 'legacy-release'))
  fs.mkdirSync(archive, { recursive: true, mode: 0o700 })
  mergeProjects(paths, source)
  const active = (entry) => !/^cursor(?:_|$)/i.test(entry.name)
  copyMissingTree(path.join(source, 'User_Data'), paths.userDataDir, (entry) =>
    active(entry) && entry.name.toLowerCase() !== 'projects.json')
  copyMissingTree(path.join(source, 'Data'), paths.dataDir, active)
  copyMissingTree(path.join(source, 'Agents'), paths.agentsDataDir, (entry) =>
    active(entry) && (entry.isDirectory() || /\.md$/i.test(entry.name)))

  const backup = fs.mkdtempSync(path.join(archive, path.basename(source) + '-'))
  for (const name of entries) {
    fs.renameSync(assertInside(source, name), assertInside(backup, name))
  }
  return backup
}

module.exports = { importLegacyRelease }
