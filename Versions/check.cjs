const { manifest } = require('./source.json')
const { version } = require('../package.json')

function newerStableVersion(remote) {
  const candidate = remote.split('+')[0]
  if (candidate.includes('-')) return false
  const current = version.split(/[+-]/)[0].split('.')
  for (const [index, part] of candidate.split('.').entries()) {
    const delta = BigInt(part) - BigInt(current[index])
    if (delta !== 0n) return delta > 0n
  }
  return version.split('+')[0].includes('-')
}

async function checkVersion({ fetch, isOnline }) {
  if (!isOnline()) return { status: 'offline' }
  try {
    const response = await fetch(manifest, {
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return { status: 'server' }
    const data = await response.json()
    const remote = typeof data?.Version === 'string' ? data.Version.trim() : ''
    if (remote.length > 64 || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(remote)) {
      return { status: 'server' }
    }
    return { status: newerStableVersion(remote) ? 'update' : 'current', remote }
  } catch (err) {
    const offline =
      !isOnline() ||
      /INTERNET_DISCONNECTED|ENETUNREACH|ENETDOWN|NETWORK_CHANGED|NAME_NOT_RESOLVED|EAI_AGAIN|ENOTFOUND/.test(
        String(err) + ' ' + err?.cause?.code,
      )
    return { status: offline ? 'offline' : 'server' }
  }
}

module.exports = { checkVersion }
