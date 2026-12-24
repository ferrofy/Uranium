const { formatPromptSlashCommands } = require('./slashCatalog.cjs')
const { ALL_EFFORTS } = require('./parsers.cjs')

const COPILOT_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const SUFFIXED_EFFORT_RE = /^(.+)-(none|minimal|low|medium|high|xhigh|max|ultra)$/i
const MODEL_ARG_RE = /^[\w][\w.:/-]*$/
const DISTRO_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const WSL_ALLOWED_ENV = new Set([
  'NO_COLOR',
  'NO_OPEN_BROWSER',
  'BROWSER',
  'COPILOT_NO_AUTO_UPDATE',
  'TERM',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
])
const MAX_WIN_ARG_PROMPT = 24000

function deleteEnvKey(env, target) {
  const wanted = target.toUpperCase()
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === wanted) delete env[key]
  }
}

function sanitizeModelArg(value) {
  const model = String(value ?? '').trim()
  return model && MODEL_ARG_RE.test(model) ? model : ''
}

function sanitizeEffortArg(value) {
  const effort = String(value ?? '').trim().toLowerCase()
  return effort && ALL_EFFORTS.includes(effort) ? effort : ''
}

function buildEnvironment(agent) {
  if (agent?.runtime === 'wsl') {
    const env = { NO_COLOR: '1' }
    if (agent.provider === 'github') {
      env.COPILOT_NO_AUTO_UPDATE = '1'
    }
    return env
  }
  const env = { ...process.env }
  deleteEnvKey(env, 'NO_COLOR')
  env.NO_COLOR = '1'
  deleteEnvKey(env, 'ELECTRON_RUN_AS_NODE')
  if (agent?.provider === 'agy') {
    deleteEnvKey(env, 'GEMINI_API_KEY')
    deleteEnvKey(env, 'AGY_ADC_AUTH')
  }
  if (agent?.provider === 'github') {
    deleteEnvKey(env, 'COPILOT_NO_AUTO_UPDATE')
    env.COPILOT_NO_AUTO_UPDATE = '1'
  }
  return env
}

function sanitizeWslEnv(env = {}) {
  const out = {}
  if (!env || typeof env !== 'object') return out
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || value === null || !ENV_KEY_RE.test(key)) continue
    const upper = key.toUpperCase()
    if (!WSL_ALLOWED_ENV.has(upper)) continue
    const text = String(value)
    if (/[\0\r\n]/.test(text)) continue
    if (upper === 'BROWSER' && text !== 'none') continue
    out[key] = text
  }
  return out
}

function buildInvocation(agent, cliPath, args) {
  const cmd = typeof cliPath === 'string' ? cliPath.trim() : ''
  if (!cmd || cmd.includes('\0') || cmd.startsWith('-')) {
    throw Error('CLI is not installed for ' + (agent?.providerName || agent?.provider || 'agent') + '.')
  }
  return [cmd, args]
}

function buildLoginCommand(agent, cliPath, method) {
  const provider = agent?.provider
  if (agent?.runtime === 'wsl' && !['google', 'github', 'free', 'pro'].includes(method)) method = 'copy'
  const argsByProvider = {
    codex: method === 'copy' || method === 'device' ? ['login', '--device-auth'] : ['login'],
    agy: method === 'copy' ? ['login', '--no-browser'] : ['login'],
    kiro:
      method === 'google'
        ? ['login', '--social', 'google']
        : method === 'github'
          ? ['login', '--social', 'github']
          : method === 'device' || method === 'copy'
            ? ['login', '--use-device-flow']
            : method === 'free'
              ? ['login', '--license', 'free']
              : method === 'pro'
                ? ['login', '--license', 'pro']
                : ['login'],
    github: method === 'web' || method === 'browser' ? ['login', '--web-flow'] : ['login', '--device-code'],
  }
  const loginArgs = provider && Object.hasOwn(argsByProvider, provider) ? argsByProvider[provider] : ['login']
  return buildInvocation(agent, cliPath, loginArgs)
}

function resolveAgyModelArgs(agent) {
  const model = sanitizeModelArg(agent?.model)
  const effort = sanitizeEffortArg(agent?.effort)
  const suffixMatch = model.match(SUFFIXED_EFFORT_RE)
  if (model && suffixMatch) {
    return ['--model', model]
  }
  const args = []
  if (model) args.push('--model', model)
  if (effort) args.push('--effort', effort)
  return args
}

function resolveGithubArgs(agent, prompt, access) {
  const turbo = access === 'turbo'
  const edit = turbo || access === 'edit'
  const model = sanitizeModelArg(agent?.model)
  const effort = sanitizeEffortArg(agent?.effort)
  const formatted = String(prompt ?? '')
  const fleet = /^\s*\/fleet(?=\s|$)/i.test(formatted)
  const text = fleet ? formatted.replace(/^\s*\/fleet\s*/i, '') : formatted
  const escapedLength = text.length + (text.match(/["\\]/g)?.length || 0)
  const useStdin =
    (process.platform === 'win32' && escapedLength > MAX_WIN_ARG_PROMPT) ||
    /^\s*-/.test(text)
  const args = [
    '-p',
    useStdin ? 'Follow the full instructions provided on standard input.' : text,
    '--silent',
    '--no-ask-user',
    '--no-auto-update',
    '--no-color',
    ...(fleet ? ['--fleet'] : []),
  ]
  if (model) {
    args.push('--model', model)
    if (model.toLowerCase() !== 'auto' && effort && COPILOT_EFFORTS.has(effort)) {
      args.push('--reasoning-effort', effort)
    }
  }
  if (turbo) {
    args.push('--allow-all', '--trust-folder')
  } else if (edit) {
    args.push('--trust-folder', '--allow-tool=write')
  } else {
    args.push('--plan')
  }
  return [args, useStdin ? text : '']
}

function buildTaskCommand(agent, cliPath, prompt, access = 'turbo') {
  const provider = agent?.provider
  const turbo = access === 'turbo'
  const edit = turbo || access === 'edit'
  const formattedPrompt = formatPromptSlashCommands(provider, prompt)
  const model = sanitizeModelArg(agent?.model)
  const effort = sanitizeEffortArg(agent?.effort)
  const modelFlag = model ? ['--model', model] : []
  const effortFlag = effort ? ['--effort', effort] : []
  const specs = {
    codex: [
      [
        'exec',
        '--json',
        '--skip-git-repo-check',
        ...(turbo
          ? ['--dangerously-bypass-approvals-and-sandbox']
          : ['--sandbox', edit ? 'workspace-write' : 'read-only']),
        ...modelFlag,
        ...(effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(effort)] : []),
        '-',
      ],
      formattedPrompt,
    ],
    agy: [
      [
        '--no-server',
        '--mode',
        edit ? 'accept-edits' : 'plan',
        ...(turbo ? ['--dangerously-skip-permissions'] : []),
        '--output-format',
        'stream-json',
        ...resolveAgyModelArgs(agent),
        ...(/^\s*-\S/.test(formattedPrompt)
          ? ['--print=' + formattedPrompt]
          : ['--print', formattedPrompt]),
      ],
      '',
    ],
    github: resolveGithubArgs(agent, formattedPrompt, access),
    kiro: [
      [
        'chat',
        '--no-interactive',
        ...modelFlag,
        ...effortFlag,
        ...(turbo ? ['--trust-all-tools', '--trust-workspace'] : edit ? [] : ['--workspace-trust=untrusted']),
        '--',
        formattedPrompt,
      ],
      '',
    ],
  }
  const spec = provider && Object.hasOwn(specs, provider) ? specs[provider] : null
  if (!spec) throw Error('Unsupported provider: ' + provider)
  const [args, input] = spec
  return [...buildInvocation(agent, cliPath, args), input]
}

function resolveCommandForRuntime(agent, cliPath, args, cwd) {
  if (agent?.runtime === 'wsl') {
    const rawDistro = String(agent.wslDistro ?? '').trim()
    const wslDistro = rawDistro && DISTRO_RE.test(rawDistro) ? rawDistro : 'UraniumAgents'
    return {
      runtime: 'wsl',
      wslDistro,
      command: cliPath,
      args,
      cwd,
    }
  }
  return {
    runtime: 'windows',
    wslDistro: '',
    command: cliPath,
    args,
    cwd,
  }
}

module.exports = {
  buildEnvironment,
  sanitizeWslEnv,
  buildInvocation,
  buildLoginCommand,
  buildTaskCommand,
  resolveCommandForRuntime,
}
