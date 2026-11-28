import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { userAgentPins } from "./lib/user-agents.mjs";

test("userAgentPins keys by name, walks subfolders, strips quotes and comments, keeps inherit", () => {
  const dir = mkdtempSync(join(tmpdir(), "mr-ua-"));
  try {
    mkdirSync(join(dir, "review"));
    writeFileSync(join(dir, "quoted.md"), "---\nname: quoted\nmodel: \"sonnet\"\neffort: 'low'\n---\nx");
    writeFileSync(join(dir, "review", "nested.md"), "---\nname: nested\nmodel: sonnet\n---\nx");
    writeFileSync(join(dir, "commented.md"), "---\nname: commented\nmodel: haiku # not opus\neffort: 'high' # x\n---\nx");
    writeFileSync(join(dir, "inh.md"), "---\nname: inh\nmodel: inherit\n---\nx");
    writeFileSync(join(dir, "general-purpose.md"), "---\nmodel: opus\n---\nno name, documentation only");
    writeFileSync(join(dir, "plain.md"), "no frontmatter");
    writeFileSync(join(dir, "bom.md"), "﻿---\r\nname: bom\r\nmodel: haiku\r\neffort: low\r\n---\r\nx");
    writeFileSync(join(dir, "block.md"), "---\nname: block\ndescription: |\n  name: fake\n  model: opus\nmetadata:\n  model: opus\n---\nx");
    assert.deepEqual(userAgentPins(dir), {
      quoted: { model: "sonnet", effort: "low" },
      nested: { model: "sonnet" },
      commented: { model: "haiku", effort: "high" },
      inh: { inherit: true },
      bom: { model: "haiku", effort: "low" },
      block: {},
    });
    assert.deepEqual(userAgentPins(join(dir, "missing")), {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
