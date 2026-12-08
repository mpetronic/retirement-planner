# Project Rules

These rules apply to all work on this code base. They are maintained in one place and imported here:

@.agents/rules/general.md

# Workflows

Project skills live in `.claude/skills/` and are the single source of truth for each workflow:
`bulk-expense`, `commit`, `deploy`, `deploy-cdk`, `grill-me`, `rebase`. The files in `.agents/workflows/` only point
to them. Use them when I ask for the matching task (for example, follow the `commit` skill for every
commit and the `rebase` skill for every rebase).

# Restrictions

Do not run multiple commands as a single bash statement. Use the Edit tool for file changes, not
inline Python. Run lint, test, build, and other similar commands as separate commands so they are
not flagged as possible "Destructive or Unwanted Actions".