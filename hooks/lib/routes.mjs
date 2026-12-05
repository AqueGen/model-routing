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
    const m = /^([a-z][a-z0-9_-]*): (.+)$/.exec(lines[i].replace(/\r$/, ''))
    if (!m || !m[2].trim()) break
    values[m[1]] = m[2].trim()
  }
  return { values, body: lines.slice(i).join('\n') }
}

export const shQuote = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`

// A word of these characters means the same to bash in any context, so it goes in unquoted.
export const SAFE_VALUE = /^[A-Za-z0-9][A-Za-z0-9._/:@+=,~-]*$/

// header: untrusted prompt header values, inserted as is after the charset check.
// trusted: plugin values (brief, cwd), single-quoted; they win over a header key of the same name.
export function fillRun(run, header, trusted) {
  let missing = null, invalid = null
  const command = run.replace(/\{([a-z][a-z0-9_-]*)\}/g, (ph, key) => {
    if (Object.hasOwn(trusted, key)) return shQuote(trusted[key])
    if (!Object.hasOwn(header, key)) return (missing ??= key), ph
    if (!SAFE_VALUE.test(header[key])) invalid ??= key
    return header[key]
  })
  if (invalid !== null) return { invalid }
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
