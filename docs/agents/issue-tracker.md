# Issue Tracker: GitHub

Issues and specs for this repository live in `obenno/cdr3po` GitHub Issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments` with appropriate label and state filters.
- **Make a sub-issue**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards.
- **Comment**: `gh issue comment <number> --body "..."`.
- **Apply or remove labels**: `gh issue edit <number> --add-label "..."` or `--remove-label "..."`.
- **Close**: `gh issue close <number> --comment "..."`.

Infer the repository from `git remote -v`; `gh` does this automatically inside this clone.

## Pull Requests as a Triage Surface

**PRs as a request surface: no.**

GitHub shares one number space across issues and pull requests. Resolve a bare `#42` with `gh pr view 42` and fall back to `gh issue view 42`.

## Skill Operations

- When a skill says **publish to the issue tracker**, create a GitHub issue.
- When a skill says **fetch the relevant ticket**, read the referenced GitHub issue.
- `/wayfinder` uses one `wayfinder:map` issue with linked child issues.
- Represent blocking with GitHub issue dependencies where available; otherwise put `Blocked by: #<number>` at the top of the child issue.
- Claim an implementation ticket with `gh issue edit <number> --add-assignee @me` before starting work.

## Wayfinding Operations

- **Map**: create one issue labelled `wayfinder:map`, containing the Notes, Decisions-so-far, and Fog sections.
- **Child ticket**: link an issue to the map as a GitHub sub-issue. Label it `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling`, or `wayfinder:task` according to its type.
- **Blocking**: prefer GitHub's native issue dependencies. Add an edge with `gh api --method POST repos/obenno/cdr3po/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-database-id>`, where the database ID comes from `gh api repos/obenno/cdr3po/issues/<number> --jq .id`.
- **Frontier**: select the first open, unassigned child in map order with no open blockers.
- **Claim**: assign the selected ticket to the current user before doing work.
- **Resolve**: post the answer, close the child issue, and add a concise context pointer to the map's Decisions-so-far section.
