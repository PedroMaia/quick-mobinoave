---
name: commit
description: Commit the finished feature in quick-mobinoave. Run manually with /commit [hint].
disable-model-invocation: true
model: haiku
argument-hint: "[feature hint]"
---

Running /commit is the user's permission for these git commands. Never push.

1. One call: `git status --short && git diff --stat` (never the full diff).
2. If a `js/*.js` or `css/*.css` changed but `index.html` did not, bump that file's `?v=` in index.html.
3. Stage feature files by name only. Never `git add -A`/`.`; never `.claude/settings.local.json`, `.claude/hooks/`, or secrets.
4. Message: one imperative sentence, sentence case, no prefix (e.g. "Show a map on every stop page and let users pick the alert sound"). Use the hint ($ARGUMENTS) and this conversation. Short body only if several areas changed. No Co-Authored-By or other trailers.
5. One call: `git add <files> && git commit -m "..."` on the current branch.
6. Reply in 2 lines: hash + subject; remind `/update-map` if app.js or features changed.
