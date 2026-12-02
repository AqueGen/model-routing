export const requireOpusReason = (env = process.env) =>
  String(env.CLAUDE_PLUGIN_OPTION_REQUIREOPUSREASON ?? '').toLowerCase() === 'true'
