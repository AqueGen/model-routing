const scalar = (v) => v.replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2");

// [name, pin] from an agent file's frontmatter, or null when it names no agent.
// `model: inherit` becomes `inherit: true`.
export function parseAgentPin(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.replace(/^﻿/, ""));
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(name|model|effort):\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]] = scalar(kv[2]);
  }
  if (!fm.name) return null;
  const pin = {};
  if (fm.model === "inherit") pin.inherit = true;
  else if (fm.model) pin.model = fm.model;
  if (fm.effort) pin.effort = fm.effort;
  return [fm.name, pin];
}
