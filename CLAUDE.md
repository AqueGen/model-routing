# model-routing rules

- Every user-visible change to the plugin (the option, a tag rule or refusal text, the automatic default, the band, a hook, an agent, a report) ships with its documentation on the site (`site/`) in the same PR: what it does, how to turn it on or off, defaults, and an example. A PR that changes behaviour without the matching page update is not done.
- Pages that need the update: `site/guides/configuration.md` (the option, the automatic default, the cost line, data location), `site/guides/tag-check.md` (tags and refusals), and any guide or reference page whose text the change makes wrong. A new feature with no fitting page gets its own page and a sidebar entry in `site/.vitepress/config.mts`.
- Before merging, grep `site/` for the changed names and check every hit still matches the code.
