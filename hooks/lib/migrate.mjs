const LOG = 'dispatches.jsonl'
const LEGACY = 'dispatches-legacy.jsonl'
const CONFIG = 'config.json'

async function removeTree(fs, dir) {
  for (const f of await fs.list(dir)) {
    const p = `${dir}/${f.name}`
    if (f.kind === 'dir' && !f.isLink) await removeTree(fs, p)
    else await fs.remove(p)
  }
  await fs.remove(dir)
}

async function replace(fs, dest, fill) {
  const tmp = `${dest}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`
  try {
    await fill(tmp)
    await fs.rename(tmp, dest)
  } catch (err) {
    try { await fs.remove(tmp) } catch {}
    throw err
  }
}

const isObject = (text) => {
  try {
    const v = JSON.parse(text.replace(/^﻿/, ''))
    return !!v && typeof v === 'object' && !Array.isArray(v)
  } catch {
    return false
  }
}

const lines = (text) => text.split('\n').filter(Boolean)

export async function migrateLegacy({ legacyDir, dataDir, fs }) {
  if (!(await fs.exists(legacyDir))) return { moved: false, removed: false }
  const linked = !!(await fs.stat(legacyDir)).isLink
  let moved = false
  const src = `${legacyDir}/${LOG}`
  const dest = `${dataDir}/${LEGACY}`
  if (await fs.exists(src)) {
    if (await fs.exists(dest)) {
      // shortcut: the dedupe reads and rewrites the whole legacy file, so past the 4 MiB $.fs cap it fails and stays in place; it runs only when an earlier move left the old dir behind.
      const have = lines(await fs.read(dest))
      const seen = new Set(have)
      const add = lines(await fs.read(src)).filter((l) => !seen.has(l))
      if (add.length) {
        await replace(fs, dest, (tmp) => fs.write(tmp, `${[...have, ...add].join('\n')}\n`))
        moved = true
      }
    } else {
      await replace(fs, dest, (tmp) => fs.copy(src, tmp))
      moved = true
    }
  }
  let config = false
  const cfgSrc = `${legacyDir}/${CONFIG}`
  const cfgDest = `${dataDir}/${CONFIG}`
  if (await fs.exists(cfgSrc)) {
    if (!(await fs.exists(cfgDest))) config = !!(await fs.write(cfgDest, await fs.read(cfgSrc), { ifVersion: 0 })).isSet
    if (isObject(await fs.read(cfgSrc)) && !isObject(await fs.read(cfgDest).catch(() => ''))) return { moved, removed: false, kept: true }
  }
  if (linked) await fs.remove(legacyDir)
  else await removeTree(fs, legacyDir)
  return { moved, removed: true, ...(config ? { config } : {}), ...(linked ? { linked } : {}) }
}
