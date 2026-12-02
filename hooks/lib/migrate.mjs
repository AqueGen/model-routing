const LOG = 'dispatches.jsonl'

async function removeTree(fs, dir) {
  for (const f of await fs.list(dir)) {
    const p = `${dir}/${f.name}`
    if (f.kind === 'dir') await removeTree(fs, p)
    else await fs.remove(p)
  }
  await fs.remove(dir)
}

export async function migrateLegacy({ legacyDir, dataDir, fs }) {
  if (!(await fs.exists(legacyDir))) return { moved: false, removed: false }
  let moved = false
  let dropped = false
  const src = `${legacyDir}/${LOG}`
  const dest = `${dataDir}/${LOG}`
  if (await fs.exists(src)) {
    if (await fs.exists(dest)) dropped = true
    else {
      const tmp = `${dest}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`
      await fs.copy(src, tmp)
      if (await fs.exists(dest)) {
        await fs.remove(tmp)
        dropped = true
      } else {
        try {
          await fs.rename(tmp, dest)
        } catch (err) {
          try { await fs.remove(tmp) } catch {}
          throw err
        }
        moved = true
      }
    }
  }
  await removeTree(fs, legacyDir)
  return dropped ? { moved, removed: true, dropped } : { moved, removed: true }
}
