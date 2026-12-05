import { shQuote } from './routes.mjs'

export const STILL_RUNNING = 'model-routing-still-running'
export const WAIT_STEP_S = 5
export const WAIT_STEPS = 110

// The command runs detached so the runner can wait in parts under the Bash tool's 10 minute limit.
export function runnerCommands(command, base) {
  const log = shQuote(`${base}.log`)
  const code = shQuote(`${base}.code`)
  const script = `(\n${command}\n) > ${log} 2>&1\necho $? > ${code}\n`
  const start = `rm -f ${code}; nohup bash ${shQuote(`${base}.sh`)} > /dev/null 2>&1 &`
  // No $(...) here: command guards in users' hooks often refuse it.
  const wait = `for i in {1..${WAIT_STEPS}}; do [ -f ${code} ] && break; sleep ${WAIT_STEP_S}; done; if [ -f ${code} ]; then cat ${log}; printf 'model-routing-exit: '; cat ${code}; else echo ${STILL_RUNNING}; fi`
  return { script, start, wait }
}
