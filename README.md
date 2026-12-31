# Planner

Attempting to structure AI lead development.

A visual planner for coding agents. An agent drafts a feature as a graph of
components and numbered steps, you edit and approve it in the browser, and a
pull request check shows which steps made it into the code.

The product has no final name yet. The command and packages use `planner`.

**Status:** early development. You can draw, comment on, submit, compare
and approve plans, and keep a glossary for each project. Claude Code can draft
plans and answer comments, and waits for approval before it edits code. Codex and
OpenCode [can be connected too](#codex-opencode-and-other-tools). The canvas and a
pull request check show which steps are in the code.

## How to use it

You need Git, Node 26, pnpm 12 and a coding tool. This guide uses Claude Code.
There is no installer yet, so you run it from this repository. Run every `pnpm`
command below in this folder.

### 1. Start it

```sh
pnpm install   # once
pnpm start     # keep this terminal open
```

Open the address it prints, `http://127.0.0.1:4317`. It is always the same, so you
can bookmark it. There is no account and nothing to log in to. The planner only
answers your own computer, and it is made for one person. Read
[what it does not protect against](#what-it-does-not-protect-against) before you
use it on a computer that you share.

To look around first, create a project, press **Import** and choose
`examples/notifications.json` from this repository.

### 2. Connect your repository

Claude Code starts the `planner` command to connect, so `planner` has to work in
every folder. On Windows, save this as `planner.bat` in a folder that is in your
`PATH`:

```bat
@echo off
node "C:\path\to\the\planner\packages\cli\src\bin.ts" %*
```

On macOS and Linux, save this as `planner` in a folder that is in your `PATH`, and
make it executable with `chmod +x`:

```sh
#!/bin/sh
exec node "/path/to/the/planner/packages/cli/src/bin.ts" "$@"
```

Then connect the repository you want to build in, from a second terminal:

```sh
pnpm planner init ../my-repository    # safe to run again
```

One repository is one project. `init` adds these files and keeps your other
settings:

| File | What it does | Commit it? |
| --- | --- | --- |
| `planner.json` | Names the project | Yes |
| `.mcp.json` | Lets Claude Code reach the planner | Yes |
| `.claude/skills/visual-plan/` | Teaches Claude Code how to plan | Yes |
| `.claude/settings.local.json` | Holds the hook that blocks edits without a plan | No, it has paths of this computer |

Run `init` again if you move the repository. If you connected it before Claude
Code used the `planner` command, run `init` again too. It replaces the older
connection, unless you changed it yourself. A `PLANNER_TOKEN` from an older
version is not used any more, so you can delete it from your `.env` file.

To see what is set up and how to fix the rest, run `planner doctor` in your
repository. It changes nothing.

#### Codex, OpenCode and other tools

Name the tools that you use. Without `--for`, only Claude Code is set up:

```sh
pnpm planner init ../my-repository --for claude,codex,opencode
```

| Tool | Files, which you can all commit | What you do after that |
| --- | --- | --- |
| `codex` | `.codex/config.toml`, `.codex/hooks.json`, `.agents/skills/visual-plan/` | Start Codex there and trust the project. Then type `/hooks` and trust the planner hook. **Until then, the hook does nothing** |
| `opencode` | `opencode.json`, `.opencode/plugins/planner.js`, `.agents/skills/visual-plan/` | Nothing. It needs OpenCode 2 |
| `other` | A marked section in `AGENTS.md`, `.agents/skills/visual-plan/` | Copy the connection that `init` prints to the settings of your tool |

These files call `planner` by its name, so everyone who uses them needs the
`planner` command from above. Settings that you already have are kept. When a file
has comments that would be lost, `init` changes nothing and prints what to add.

When the planner is not running, Claude Code asks you about each edit. Codex and
OpenCode refuse it. This is what stops an edit without an approved plan, and how
that was tried:

| Tool | Edits it stops | How it was tried |
| --- | --- | --- |
| Claude Code | `Edit`, `Write` and `NotebookEdit` | In daily use |
| OpenCode 2.6.7 | `edit`, `write` and `patch`, also from a subagent | In real sessions on Windows, most of them with a scripted model |
| Codex CLI 0.180.0 | `apply_patch` | In real sessions on macOS with a test repository. The hook blocked the patch before approval and let it through after approval |
| Other tools | None. They only get instructions | Not tried |

**To check commits as well**, add `--commit-check`. It adds a Git pre-commit hook,
which refuses a commit without an approved plan or a small patch, whatever wrote
the code. It counts for your own commits too. To commit anyway, use
`git commit --no-verify`. A pre-commit hook that you already have is kept, and
`init` prints the line to add to it.

### 3. Ask for a feature

Start Claude Code in your repository, on a new branch, and ask as you normally
would:

> Add email notifications when an order ships.

Claude Code drafts a plan, gives you a link and stops. Typos and other very small
fixes need no plan. It declares those as a small patch and makes them right away.

### 4. Review the plan

Each box is a part of the system. Open one to see its steps, which are the things
the code must do. Each step has an ID, such as `orders.EMAIL.1`.

- **To change it yourself**, edit it on the canvas, then press **Submit**.
- **To ask for a change**, select a box, line or step and write a comment. Then
  tell Claude Code to read your comments. Reload the page to see its new version.
- **To ask for a change to the whole plan**, press **Request changes**. The plan
  cannot be approved until there is a new version or you withdraw the request.
- **To see what changed** in a revision, press its number beside the plan in the
  list of all plans, or press **C** in the plan. Every revision is listed with
  its date, who approved it and how much it changed. **Next** goes through the
  changes one by one, and **From** and **To** compare any two versions. This
  shows changes of the plan, not of the code.
- **To see the plan as text**, export it or choose a theme, open the **⋯** menu.
- **To use the keyboard**, press **?** for the list of shortcuts. You can turn
  off the ones that are a single key there.
- **To remove a plan**, press the back arrow to see all plans, then press the bin
  beside the plan. A plan that was approved before shows a box instead: it can
  only be archived, and you can restore it later.
- **To rename a project**, press the pencil beside its name.
- **To remove a project**, press the bin in its row. Nothing changes in your
  repository. Run `init` there again to bring the project back.
- **To look up a word**, point at it when it is a link, or tap it on a phone.
  Follow the link for the whole entry, or open the **Glossary** tab. Claude Code
  can suggest terms, and you decide which ones to keep.

### 5. Approve it

Press **Approve**, then tell Claude Code to continue. Saying "looks good" in the
chat is not enough. If the plan changes later, edits stop until you approve the
new version.

**When you cannot open the planner**, such as when you use Claude Code from your
phone, you can approve in the chat. Turn it on once: on the page with all plans,
open **Approving in the chat** under your project. Then ask Claude Code to show
you the plan, and say that you want to approve it in the chat. It opens a form
that the planner wrote, with the steps that are new, changed or removed. Only your
answer in that form counts. Claude Code cannot fill it in, and nothing is approved
when you close it. Your computer has to be on, with the planner running.

Approving also saves the plan in your repository. You are warned first when that
repository is public, or when that is not clear. Commit these files with your
code:

| File | Holds |
| --- | --- |
| `.plans/<feature>.yaml` | The approved plan and its signature |
| `.plans/<feature>.accepted.yaml` | The steps you accepted in step 6 |
| `.plans/keys/` | Public keys that prove who approved |
| `.plans/glossary.yaml` | What the words mean |

### 6. Follow the build

Claude Code puts the ID of each step in a comment above its code, and in the name
of a test. Go back to the canvas to see how far each step is:

| State | Meaning |
| --- | --- |
| Planned | No code names the step yet |
| Tagged | A comment in the code names it |
| Tested | A passing test names it too |
| Accepted | You looked at the code and accepted it |
| Needs review | The step or its code changed after you accepted it |

Select a step to read its code. Double-click it, or press **O**, to open that line
in your editor. Your browser may ask first whether to start the editor. Press
**Accept this code** when the code does what the step says.

VS Code is used until you choose another editor in the **⋯** menu. For an editor
that is not in the list, look up the link that opens a file at a line, and enter
it with `{path}` and `{line}` in it. Code only opens on the computer that runs the
planner.

To see Tested, set up your tests to write a JUnit report. After the tests, run this
in your repository, with every report. Claude Code does it on its own when your
repository has the newest skill:

```sh
planner tests reports/junit.xml
```

The planner keeps these results, so the report is not needed any more. They count
only for the code they were saved with. When the code of a step changes, run the
tests and this command again. Reports listed under `testReports` in `planner.json`
are still read too, and the newer result counts.

**To see what is still missing**, open the **⋯** menu and choose **Test plan**. It
lists every step with how to test it, its tests and their results. A step that a
person tests counts as done only when you accept it. To change how a step is
tested, select it on the canvas. This is part of the plan, so it needs your
approval again.

### 7. Check that nothing was missed

```sh
pnpm planner check ../my-repository   # works without the server
```

It fails when a step is missing, when the code names a step that is not in the
plan, or when a plan has no valid signature. It only warns about steps that are
Tagged or Needs review.

To check every pull request on GitHub, add this after the step that runs your
tests:

```yaml
- uses: hridayK/planner@main
  with:
    reports: reports/junit.xml
```

Merge `planner.json` and `.plans/keys/` into your main branch first. The check
trusts only the keys that are already there, so a pull request cannot approve
itself. The job uses Node 26 from this step on.

### If something goes wrong

| Problem | What to do |
| --- | --- |
| Your coding tool has no `planner` tools | Run `planner doctor` in your repository, fix what it names, then start a new session. In Claude Code you can also connect again with `/mcp` |
| Codex edits without a plan | Compare `.codex/hooks.json` with `planner hook codex --config`, then use `/hooks` in Codex to review and trust the planner hook. Codex asks again when the hook changes |
| Every edit is refused because the `planner` command was not found | Put `planner` in your `PATH`, as in step 2, and start the coding tool from a new terminal |
| A `planner` tool says that the planner is not running | Run `pnpm start` and ask again. You do not need to connect again |
| Every edit asks for permission, because the planner is not running | Run `pnpm start` |
| Edits are refused | Approve the newest version of the plan |
| The canvas does not show a new version | Reload the page |
| All steps stay Planned | Run `init` again while the server runs, and check that the code has the step IDs in comments |
| Steps stay Tagged | Run your tests, then `planner tests` with their report files |
| The plan is approved but not saved | Press **Save to repository** |

### What it does not protect against

The hooks cover the file editing tools in the table of step 2. In every tool, files
written by shell commands are not checked. The commit check can catch those later.
A hook helps an agent to keep to the plan. It does not stop one that sets out to
get around it.

Nobody has to prove who they are. Any program on this computer, and any other
user of it, can open the planner, read every plan and act as you, which includes
approving. Do not run it on a computer that you share with people you do not
trust. Other websites and other devices cannot reach it.

Approvals are signed with a key that only your user account can read. This shows
that a plan was approved in your planner and not changed later. It prevents
mistakes, but it does not stop a program that wants to act as you.

### Your data

Data is kept in your app data folder: `%LOCALAPPDATA%\planner` on Windows,
`~/Library/Application Support/planner` on macOS and `~/.local/share/planner` on
Linux. Set `PLANNER_DATA_DIR` to use another folder.

```sh
pnpm planner backup my-backup.json    # works while the server runs
pnpm planner restore my-backup.json   # only into an empty data folder
```

A backup holds every plan, comment, approval and glossary term as plain records.
The private signing key is left out unless you add `--include-key`. Without it,
old approvals can still be checked, and a new key is made for new ones. Keep a
backup that has the key somewhere safe, because it can approve plans as you.

**Make a backup before you update the planner.** The first start of a new version
can change how the data is stored, and an older version cannot read it after
that. An older backup can always be restored with a newer version.

The app loads nothing from outside addresses. When you approve a plan, the
server asks the Git host of the connected repository whether it is public. That
sends only the address of the repository.

## Development

```sh
pnpm install
pnpm exec playwright install chromium webkit   # once, for the browser tests
pnpm dev      # run it, with changes to the code shown at once
pnpm planner  # any other command, such as: pnpm planner --help
pnpm check    # type check, lint and tests
pnpm format   # fix formatting and safe lint issues
```

After changing `packages/server/src/tables.ts`, run
`pnpm --filter @planner/server migrations`.

## License

[Apache 2.0](LICENSE)
