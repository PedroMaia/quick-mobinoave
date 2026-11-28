---
name: update-map
description: Refresh the project-map skill after code changes in quick-mobinoave. Run manually with /update-map, optionally naming the changed features or files.
disable-model-invocation: true
---

# Update the project map

Goal: keep `.claude/skills/project-map/SKILL.md` accurate with minimal tokens.

1. Read `.claude/skills/project-map/SKILL.md`.
2. Determine what changed: use the files/features named in the arguments. If none were given, ask the user. Do NOT use git or shell commands (user rule).
3. Send the `explorer` agent to look ONLY at those areas, asking for short findings with file:line.
4. Edit only the sections that are now out of date (Edit tool, not a full rewrite). Remove entries for deleted files/features.
5. Keep the map at 80 lines or fewer. Report in 2–3 lines what changed.
