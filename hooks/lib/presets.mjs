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

const program = (word) => (word ?? '').replace(/^["']|["']$/g, '').split(/[\\/]/).pop().replace(/\.(exe|cmd|bat|mjs|js)$/i, '').toLowerCase()

// The program a command starts: its first word, or the script a node/npx/bash first word runs.
function runsBin(ex, bin) {
  const words = (resolveExecutor(ex)?.run ?? '').trim().split(/\s+/)
  const first = program(words[0])
  if (first === bin) return true
  if (!['node', 'npx', 'bash', 'sh'].includes(first)) return false
  const script = program(words.slice(1).find((w) => !w.startsWith('-')))
  return script === bin || script.startsWith(`${bin}-`)
}

export const missingPresets = (config, found) =>
  found.filter((n) => isPreset(n) && !Object.hasOwn(config.executors, n) && !Object.values(config.executors).some((ex) => runsBin(ex, PRESETS[n].bin)))
