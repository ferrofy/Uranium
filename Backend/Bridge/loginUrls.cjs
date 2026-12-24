const { PROVIDERS } = require('../Providers/catalog.cjs')

const DEFAULT_LOGIN_URLS = {
  agy: 'https://accounts.google.com/',
  codex: 'https://chatgpt.com/',
  github: 'https://github.com/login/device',
  kiro: 'https://kiro.dev/signin',
}

function getDefaultLoginUrl(provider) {
  return typeof provider === 'string' && Object.hasOwn(DEFAULT_LOGIN_URLS, provider)
    ? DEFAULT_LOGIN_URLS[provider]
    : ''
}

function parseSafeHttpsUrl(raw) {
  if (typeof raw !== 'string') return null
  if (raw.length > 8192 || !/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?#]|$)/i.test(raw) ||
      /[\s\\\x00-\x1f\x7f]/.test(raw)) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
    if (parsed.port && parsed.port !== '443') return null
    return parsed
  } catch {
    return null
  }
}

function isAllowedLoginUrl(provider, raw) {
  if (typeof provider !== 'string') return false
  const parsed = parseSafeHttpsUrl(raw)
  if (!parsed) return false
  const host = parsed.hostname.toLowerCase()
  if (provider === 'kiro') {
    return (
      host === 'kiro.dev' ||
      host === 'accounts.google.com' ||
      host === 'github.com' ||
      host === 'signin.aws.amazon.com' ||
      host.endsWith('.signin.aws.amazon.com') ||
      /^[a-z0-9-]+\.awsapps\.com$/.test(host) ||
      /^(?:device\.sso|oidc)\.[a-z0-9-]+\.amazonaws\.com$/.test(host)
    )
  }
  if (provider === 'github') return host === 'github.com'
  if (provider === 'codex') {
    return host === 'auth.openai.com' || host === 'chatgpt.com'
  }
  if (provider === 'agy') {
    return host === 'accounts.google.com'
  }
  return false
}

function isAllowedDownloadUrl(raw) {
  if (!parseSafeHttpsUrl(raw)) return false
  return PROVIDERS.some((item) => item.downloadUrl === raw)
}

function isAllowedExternalUrl(raw) {
  if (isAllowedDownloadUrl(raw)) return true
  return PROVIDERS.some((item) => isAllowedLoginUrl(item.provider, raw))
}

function extractLoginUrl(provider, text) {
  const matches = String(text ?? '').match(/https:\/\/[^\s<>"'`)\]]+/gi) || []
  for (const raw of matches) {
    const trimmed = raw.replace(/[.,;]+$/, '')
    if (isAllowedLoginUrl(provider, trimmed)) return trimmed
  }
  return ''
}

function extractVerificationCode(text) {
  const source = String(text ?? '')
  const match = source.match(
    /(?:one-time code|user code|device code|enter (?:the )?code|verification code)[:\s-]+([A-Z0-9]{4}-[A-Z0-9]{4,5})/i,
  )
  if (match) return match[1].toUpperCase()
  const standalone = source.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/)
  return standalone ? standalone[1].toUpperCase() : ''
}

module.exports = {
  DEFAULT_LOGIN_URLS,
  getDefaultLoginUrl,
  parseSafeHttpsUrl,
  isAllowedLoginUrl,
  isAllowedDownloadUrl,
  isAllowedExternalUrl,
  extractLoginUrl,
  extractVerificationCode,
}
