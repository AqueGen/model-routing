import { shQuote } from './routes.mjs'

export const STILL_RUNNING = 'model-routing-still-running'
export const WAIT_STEP_S = 5
export const WAIT_STEPS = 110

// The command runs detached so the runner can wait in parts under the Bash tool's 10 minute limit.
// The start command carries the command itself, so a user's Bash guard still sees it.
// No $(...) anywhere: command guards in users' hooks often refuse it.
export function runnerCommands(command, base, tag = 'MODEL_ROUTING_RUN') {
  const q = (ext) => shQuote(`${base}.${ext}`)
  let delim = tag
  while (command.split('\n').some((l) => l.trim() === delim)) delim += '_'
  const start = [
    `mkdir -p ${shQuote(base.slice(0, base.lastIndexOf('/')) || '.')}`,
    `rm -f ${q('code')} ${q('started')}`,
    `cat > ${q('sh')} <<'${delim}'`,
    `: > ${q('started')}`,
    '(',
    command,
    `) > ${q('log')} 2>&1`,
    `echo $? > ${q('code.tmp')} && mv ${q('code.tmp')} ${q('code')}`,
    delim,
    `nohup bash ${q('sh')} > ${q('err')} 2>&1 &`,
    `for i in {1..40}; do [ -f ${q('started')} ] && break; sleep 0.5; done`,
    `[ -f ${q('started')} ] || { cat ${q('err')}; echo "model-routing-exit: 127"; }`,
  ].join('\n')
  const wait = `for i in {1..${WAIT_STEPS}}; do [ -f ${q('code')} ] && break; sleep ${WAIT_STEP_S}; done; if [ -f ${q('code')} ]; then cat ${q('log')}; printf 'model-routing-exit: '; cat ${q('code')}; else echo ${STILL_RUNNING}; fi`
  return { start, wait }
}
