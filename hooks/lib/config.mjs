import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export function configDir() {
  return process.env.CLAUDE_CONFIG_DIR?.trim()
    ? resolve(process.env.CLAUDE_CONFIG_DIR)
    : join(homedir(), '.claude')
}
