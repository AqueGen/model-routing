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

const placeholderAt = (run, i) => /^\{([a-z][a-z0-9_-]*)\}/.exec(run.slice(i))

export function fillRun(run, values) {
  let out = '', missing = null
  let sq = false, dq = false, bt = false, depth = 0, wordStart = true
  for (let i = 0; i < run.length; ) {
    const c = run[i]
    const ph = c === '{' ? placeholderAt(run, i) : null
    if (ph && (sq || dq || bt || depth)) return { unsafe: ph[1] }
    if (sq) {
      if (c === "'") sq = false
      out += c
      i++
      continue
    }
    if (c === '\\') {
      const escaped = placeholderAt(run, i + 1)
      if (escaped) return { unsafe: escaped[1] }
      out += run.slice(i, i + 2)
      i += 2
      wordStart = false
      continue
    }
    if (ph) {
      const key = ph[1]
      if (Object.hasOwn(values, key)) out += shQuote(values[key])
      else missing ??= key
      i += ph[0].length
      wordStart = false
      continue
    }
    const top = !dq && !bt && !depth
    if (c === '#' && top && wordStart) {
      const nl = run.indexOf('\n', i)
      const end = nl === -1 ? run.length : nl
      out += run.slice(i, end)
      i = end
      continue
    }
    if (c === "'" && !dq) sq = true
    else if (c === '"') dq = !dq
    else if (c === '`') bt = !bt
    else if (c === '$' && run[i + 1] === '(') { depth++; out += c; i++ }
    else if (c === ')' && depth) depth--
    wordStart = top && !sq && !dq && /[\s;&|()<>]/.test(c)
    out += run[i]
    i++
  }
  return missing === null ? { command: out } : { missing }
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
