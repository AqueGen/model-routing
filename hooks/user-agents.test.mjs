import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { userAgentPins } from "./lib/user-agents.mjs";

test("userAgentPins reads name or filename keys, strips quotes, ignores inherit and missing frontmatter", () => {
  const dir = mkdtempSync(join(tmpdir(), "mr-ua-"));
  try {
    writeFileSync(join(dir, "file-name.md"), "---\nmodel: \"sonnet\"\neffort: 'low'\n---\nx");
    writeFileSync(join(dir, "other.md"), "---\nname: named\nmodel: opus\n---\nx");
    writeFileSync(join(dir, "inh.md"), "---\nmodel: inherit\n---\nx");
    writeFileSync(join(dir, "plain.md"), "no frontmatter");
    assert.deepEqual(userAgentPins(dir), {
      "file-name": { model: "sonnet", effort: "low" },
      named: { model: "opus" },
      inh: {},
    });
    assert.deepEqual(userAgentPins(join(dir, "missing")), {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
