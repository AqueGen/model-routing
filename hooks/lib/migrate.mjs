const LOG = 'dispatches.jsonl'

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

const lines = (text) => text.split('\n').filter(Boolean)

export async function migrateLegacy({ legacyDir, dataDir, fs }) {
  if (!(await fs.exists(legacyDir))) return { moved: false, removed: false }
  const linked = !!(await fs.stat(legacyDir)).isLink
  let moved = false
  let merged = false
  const src = `${legacyDir}/${LOG}`
  const dest = `${dataDir}/${LOG}`
  const changed = () => new Error(`${dest} changed during the migration, retrying at the next start`)
  if (await fs.exists(src)) {
    if (await fs.exists(dest)) {
      // shortcut: one read of each log, so a log over the 4 MiB $.fs.read cap fails here and stays in place; read in ranges if that shows up.
      const before = await fs.read(dest)
      const old = lines(await fs.read(src))
      const seen = new Set(old)
      const all = [...old, ...lines(before).filter((l) => !seen.has(l))]
      await replace(fs, dest, async (tmp) => {
        await fs.write(tmp, all.length ? `${all.join('\n')}\n` : '')
        if ((await fs.read(dest)) !== before) throw changed()
      })
      merged = true
    } else {
      await replace(fs, dest, async (tmp) => {
        await fs.copy(src, tmp)
        if (await fs.exists(dest)) throw changed()
      })
      moved = true
    }
  }
  if (linked) await fs.remove(legacyDir)
  else await removeTree(fs, legacyDir)
  return { moved, removed: true, ...(merged ? { merged } : {}), ...(linked ? { linked } : {}) }
}
