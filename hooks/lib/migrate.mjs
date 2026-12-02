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
  const src = `${legacyDir}/${LOG}`
  const dest = `${dataDir}/${LOG}`
  if ((await fs.exists(src)) && !(await fs.exists(dest))) {
    const tmp = `${dest}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`
    await fs.copy(src, tmp)
    if (await fs.exists(dest)) await fs.remove(tmp)
    else {
      await fs.rename(tmp, dest)
      moved = true
    }
  }
  await removeTree(fs, legacyDir)
  return { moved, removed: true }
}
