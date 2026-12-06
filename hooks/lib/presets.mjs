export const PRESETS = {
  codex: {
    bin: 'codex',
    roles: ['reviewer', 'advisor'],
    run: 'codex exec --sandbox read-only --skip-git-repo-check - < {brief}',
    check: 'codex login status',
  },
  grok: {
    bin: 'grok',
    roles: ['advisor'],
    run: 'grok --prompt-file {brief} --permission-mode dontAsk --tools read_file --no-memory --disable-web-search --no-auto-update --cwd {cwd}',
  },
  gemini: {
    bin: 'gemini',
    roles: ['advisor'],
    run: 'gemini --skip-trust -p "Answer the brief above." --approval-mode plan -o text < {brief}',
  },
}

export const isPreset = (name) => typeof name === 'string' && Object.hasOwn(PRESETS, name)

export function resolveExecutor(ex) {
  if (!ex || !isPreset(ex.preset)) return ex
  const { bin: _bin, roles: _roles, ...base } = PRESETS[ex.preset]
  const { preset: _p, ...own } = ex
  return { ...base, ...own }
}

export function addPreset(config, name) {
  const p = PRESETS[name]
  if (!p || Object.hasOwn(config.executors, name)) return null
  const routes = { ...config.routes }
  for (const role of p.roles) {
    const agent = `model-routing:${role}`
    const key = Object.keys(routes).find((k) => (k.includes(':') ? k === agent : k === role)) ?? agent
    const chain = routes[key] ?? ['self']
    routes[key] = chain.includes(name) ? chain : [...chain, name]
  }
  return { ...config, executors: { ...config.executors, [name]: { preset: name } }, routes }
}

const LAUNCHERS = ['node', 'npx', 'bash', 'sh', 'cmd', 'pwsh', 'powershell', 'env', 'timeout', 'nohup']
const tokens = (command) => command.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
const unquote = (word) => word.replace(/^["']|["']$/g, '')
const program = (word) => word.split(/[\\/]/).pop().replace(/(.)@[^@]*$/, '$1').replace(/\.(exe|cmd|bat|mjs|js)$/i, '').toLowerCase()

// The program a command starts: its first word, or what a launcher (node, bash -c, cmd /c, timeout, env) runs.
function startsBin(command, bin) {
  let launched = false
  let prev = ''
  for (const word of tokens(command)) {
    const raw = unquote(word)
    const flag = prev
    prev = raw
    if (/^\w+=/.test(raw) || (launched && /^(-|\/[a-z]$|\d+$)/i.test(raw))) continue
    if (launched && /^(-l?c|\/[ck]|-command)$/i.test(flag)) return startsBin(raw, bin)
    const p = program(raw)
    if (p === bin || p.startsWith(`${bin}-`)) return true
    if (!LAUNCHERS.includes(p)) return false
    launched = true
  }
  return false
}

export const missingPresets = (config, found) =>
  found.filter((n) => isPreset(n) && !Object.hasOwn(config.executors, n) && !Object.values(config.executors).some((ex) => startsBin(resolveExecutor(ex)?.run ?? '', PRESETS[n].bin)))
