import { shQuote } from './routes.mjs'

export const STILL_RUNNING = 'model-routing-still-running'
export const WAIT_STEP_S = 5
export const WAIT_STEPS = 110

// The command runs detached so the runner can wait in parts under the Bash tool's 10 minute limit.
// The start command carries the command itself, so a user's Bash guard still sees it.
// No $(...) anywhere: command guards in users' hooks often refuse it.
// Whoever creates the claim directory first decides: the script runs the command, or start reports 127 and the script exits.
export function runnerCommands(command, base, { tag = 'MODEL_ROUTING_RUN', failNote = '' } = {}) {
  const q = (ext) => shQuote(`${base}.${ext}`)
  let delim = tag
  while (command.split('\n').some((l) => l.trim() === delim)) delim += '_'
  const note = failNote ? `echo; echo ${shQuote(failNote)}; ` : ''
  const fail = `{ cat ${q('err')} 2>/dev/null; ${note}echo "model-routing-exit: 127"; }`
  const start = [
    `mkdir -p ${shQuote(base.slice(0, base.lastIndexOf('/')) || '.')} && rm -rf ${q('code')} ${q('claim')} ${q('sh')} && cat > ${q('sh.tmp')} <<'${delim}' && mv ${q('sh.tmp')} ${q('sh')} && { nohup bash ${q('sh')} > ${q('err')} 2>&1 & }`,
    `mkdir ${q('claim')} 2>/dev/null || exit 125`,
    '(',
    command,
    `) > ${q('log')} 2>&1`,
    `echo $? > ${q('code.tmp')} && mv ${q('code.tmp')} ${q('code')}`,
    delim,
    `if [ -f ${q('sh')} ]; then for i in {1..40}; do [ -d ${q('claim')} ] && break; sleep 0.5; done; { mkdir ${q('claim')} 2>/dev/null && ${fail} || true; }; else ${fail}; fi`,
  ].join('\n')
  const wait = `for i in {1..${WAIT_STEPS}}; do [ -f ${q('code')} ] && break; sleep ${WAIT_STEP_S}; done; if [ -f ${q('code')} ]; then cat ${q('log')}; ${note ? `grep -qx 0 ${q('code')} || { ${note}}; ` : ''}printf 'model-routing-exit: '; cat ${q('code')}; else echo ${STILL_RUNNING}; fi`
  return { start, wait }
}
