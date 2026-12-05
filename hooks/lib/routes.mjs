const bare = (s) => s.slice(s.lastIndexOf(':') + 1)

export const routeFor = (routes, agent) => {
  const key = Object.keys(routes).find((k) => (k.includes(':') ? k === agent : k === bare(agent)))
  return key === undefined ? null : routes[key]
}

export function splitHeader(prompt) {
  const lines = prompt.split('\n')
  const values = {}
  let i = 0
  for (; i < lines.length; i++) {
    const m = /^(\w+):[ \t]*(.*?)\s*$/.exec(lines[i])
    if (!m) break
    values[m[1]] = m[2]
  }
  return { values, body: lines.slice(i).join('\n') }
}

export const shQuote = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`

export function fillRun(run, values) {
  let missing = null
  const command = run.replace(/\{(\w+)\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) {
      missing ??= key
      return ''
    }
    return shQuote(values[key])
  })
  return missing === null ? { command } : { missing }
}

export async function pickExecutor({ chain, executors, available }) {
  const skipped = []
  for (const name of chain) {
    if (name === 'self') return { name, executor: 'self', skipped }
    if (!Object.hasOwn(executors, name)) {
      skipped.push({ name, reason: 'not defined' })
      continue
    }
    const { ok, reason } = await available(name)
    if (ok) return { name, executor: executors[name], skipped }
    skipped.push({ name, reason })
  }
  return { name: null, skipped }
}
