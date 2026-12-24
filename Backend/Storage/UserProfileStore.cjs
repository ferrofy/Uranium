const os = require('node:os')
const { readJsonSafe, writeJsonAtomic } = require('./fsAtomic.cjs')

function createUserProfileStore(paths, version = '1.0.0') {
  function defaultProfile() {
    let username = 'Developer'
    try {
      username = os.userInfo().username || username
    } catch {}
    return {
      onboarded: false,
      username,
      version,
      createdAt: new Date().toISOString(),
      onboardedAt: null,
    }
  }

  function isPlainObject(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value))
  }

  function cleanString(value, fallback) {
    return typeof value === 'string' && value.trim() ? value.trim() : fallback
  }

  function load() {
    const existing = readJsonSafe(paths.userProfileFile, null)
    const base = defaultProfile()
    if (!isPlainObject(existing)) {
      writeJsonAtomic(paths.userProfileFile, base)
      return base
    }
    const onboarded = existing.onboarded === true
    return {
      onboarded,
      username: cleanString(existing.username, base.username),
      version,
      createdAt: cleanString(existing.createdAt, base.createdAt),
      onboardedAt: onboarded ? cleanString(existing.onboardedAt, null) : null,
    }
  }

  function save(profile) {
    const base = defaultProfile()
    const input = isPlainObject(profile) ? profile : {}
    const onboarded = input.onboarded === true
    const next = {
      onboarded,
      username: cleanString(input.username, base.username),
      version,
      createdAt: cleanString(input.createdAt, base.createdAt),
      onboardedAt: onboarded ? cleanString(input.onboardedAt, null) : null,
    }
    writeJsonAtomic(paths.userProfileFile, next)
    return next
  }

  function markOnboarded() {
    const current = load()
    return save({
      ...current,
      onboarded: true,
      onboardedAt: new Date().toISOString(),
    })
  }

  function reset() {
    const base = defaultProfile()
    const current = readJsonSafe(paths.userProfileFile, null)
    const fresh = {
      ...base,
      username: isPlainObject(current) ? cleanString(current.username, base.username) : base.username,
      onboarded: false,
      onboardedAt: null,
      createdAt: base.createdAt,
      version,
    }
    writeJsonAtomic(paths.userProfileFile, fresh)
    return fresh
  }

  return {
    load,
    save,
    markOnboarded,
    reset,
  }
}

module.exports = { createUserProfileStore }
