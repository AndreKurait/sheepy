# Sheepy

A chat for your coding agents. Sheepy shows the conversations of your
Claude Code and Codex sessions, on your computer and on other machines you
reach over ssh, live, and lets you talk to them: send messages, answer their
questions, stop them, read their sub-agents, search everything they said.

## Install

On an Apple silicon Mac:

```sh
curl -fsSL https://raw.githubusercontent.com/aseghehey/sheepy/main/install.sh | sh
```

That puts Sheepy in /Applications and opens it. On first launch Sheepy
checks what it needs and installs it with one click, with no password
(everything goes in your home folder):

- [herdr-core](https://github.com/herdrdev/herdr-core), which runs your
  agents' terminals, from its official installer.
- [encontra](https://github.com/aseghehey/encontra), for search and long
  conversations, from its release (checksum-checked).

You bring an agent: [Claude Code](https://docs.claude.com/en/docs/claude-code/setup)
(`npm install -g @anthropic-ai/claude-code`) and/or
[Codex](https://github.com/openai/codex) (`npm install -g @openai/codex`),
signed in once from a terminal. Then press **+** to start a session.

Other machines: hosts in your `~/.ssh/config` show up in **+**. Picking one
connects it and sets it up the same way (herdr-core when it connects,
encontra the first time Sheepy reaches it). ⌘K → *Check setup…* shows the
state of your computer at any time.

The app isn't notarized by Apple; the installer clears the download flag
for it. Downloading the zip from the releases page by hand, run
`xattr -dr com.apple.quarantine /Applications/Sheepy.app` once.

## Using it

- **Sidebar**: sessions by host, then group, nested under it; a fork sits
  under the session it came from (drag a session onto a group;
  double-click a group to rename it; drag groups to reorder). Hover a host
  for its CPU, memory and disk. Hide the sidebar with ⌃⌘S, resize it by
  dragging its edge.
- **Unread**: a session whose agent replied since you last opened it is
  bold with a blue dot until you open it; the envelope on a row marks it
  read or unread.
- **New session** (**+** or ⌘K): a palette. Type a folder's path and pick
  from the folders on that host; Tab or Enter goes in, ⌥⌫ goes up, and a
  folder that isn't there can be created. Choose the host, group, agent
  (Claude Code or Codex), model and effort.
- **Conversation**: send with Enter (Shift+Enter for a new line); messages
  sent while the agent works show as queued. Answer its questions in the
  card, or type your own answer. Stop with Esc. ⌘F finds in the
  conversation; select text to quote it with a comment. The header shows the
  model and effort, and for Claude Code changes them (`/model`, `/effort`). In
  the chat, `/mcp` lists the session's MCP servers (state, tools, errors)
  and reconnects them, on any machine, without switching to its terminal.
- **Outline**: hover the conversation, then the ticks at its right edge,
  for a list of your prompts; the one in view is marked, and clicking one
  goes to it.
- **Images**: paste (⌘V) or drop a screenshot into the message box to send
  it with the message. To an agent in a terminal, it's saved on the
  session's machine (`~/.sheepy/images`) and its path added to the message.
- **Files** an agent names are links: they open beside the conversation,
  Markdown drawn as GitHub draws it, redrawn as the file changes.
- **Comments on a file**: select text in it and *Comment*. Drafts are kept
  until you publish them (one, or *Publish all*); the session the file was
  opened from is told, and its agent answers in the thread. Threads sit in
  a margin beside their text (in a list when the viewer is narrow), can be
  resolved and reopened, and say so when their text was deleted.
- **Fork** (the header's fork button, or ⌘K): a new session with the
  conversation so far, in the same folder, machine and group, with a
  random name of its own (its sidebar row says Forked and sits under its
  parent's); the original goes on as it was (Claude Code's
  `--fork-session`, Codex's `thread/fork`). Or from any point: **Fork** on
  a reply (hover it) forks through that reply (Codex: through its turn);
  on a message of yours, from before it, with the message in the fork's
  message box to send again or change. A fork's sidebar row says
  **Forked**, and its chat shows where it began, linking to the
  conversation it came from (resumed if it isn't running any more).
  Claude Code copies a compacted conversation into its fork only from the
  last compaction; Sheepy shows the rest too, from the original's log
  (**Load earlier messages** goes on into it), to read and copy, not to
  fork from.
- **Sub-agents** fold under their session to the running ones; unfold for
  the newest, or all.
- **Sessions outside Sheepy**: Claude Code and Codex sessions running outside Sheepy (a
  terminal app, an editor, tmux) are listed under their host. Read one, or
  *Continue in Sheepy*: it ends there and resumes here, same conversation.
- **Search** (⌘⇧F): what was said in every session on every machine, and
  *Archived* to resume a finished one.
- **Back and forward** (⌘[ and ⌘], the ‹ › at the top left of the
  conversation, or a mouse's side buttons): between the sessions and
  sub-agents you've looked at, as in a browser.
- **Terminal** (⌃\`, the header's terminal button, or ⌘K): a shell at the
  bottom of the window, as in VS Code, where the open session runs: this
  computer's in the session's folder, or ssh to its machine. For what an
  agent can't do itself, like signing in with a password or a security
  key. Drag its top edge to resize it; hiding it leaves the shell running
  until Sheepy quits.
- **⌘K**: every action and every session. *Check setup…* reopens the setup
  screen; *Show logs* opens Sheepy's log. *How long things take…* shows,
  for each machine over the last 30 days, how long starting, resuming,
  forking, restarting and opening sessions took: the typical time, the
  slow one in ten, the slowest, and each step's typical time. Each one is
  also in the log as a `timing:` line, with its steps.

## How it works

It's a [Tauri](https://tauri.app) app: a Rust side that drives herdr-core,
and a web window (macOS's own WebKit) for the chat, so text works the way it
does in any Mac app: editing keys, right-click, spelling, Look Up, Services,
dictation, accessibility.

- **Sessions** come from `herdr-core events --json`, which sends every
  terminal (its program, status, labels) whenever anything changes. A
  session's group is its `sheepy.group` label.
- **A Claude Code session's log** is found from its process
  (`~/.claude/sessions/<pid>.json` names the session; its log is
  `~/.claude/projects/*/<session>.jsonl`), on whichever machine it runs.
- **A Codex session's log** (`~/.codex/sessions/…/rollout-*.jsonl`) has no
  process id in it, so `src-tauri/src/agents.py` finds it on that machine: a
  resumed session's id from its command line, else the log in the process's
  folder that began when the process did. The same script lists Codex's
  models (`codex debug models`) and discovers sessions running outside
  Sheepy.
- **Following a log** uses encontra on that machine: the end of the log
  first, then `follow --wait`, which returns as soon as new lines are written
  (a plain `tail` every two seconds without encontra, and for Codex).
- **The agent's environment**: a chat session's agent starts with the
  environment your own shell makes (`$SHELL -i -l`, read once when it
  starts), so what `~/.zshrc` or `~/.bashrc` puts on PATH (node from a
  version manager, say) is there for it and for the MCP servers it starts,
  as in a terminal.
- **Sub-agents** are the `agent-<id>.jsonl` logs beside a session, with the
  `.meta.json` Claude Code writes for each. Each Task call in the
  conversation links to its own.
- **Model and effort** come from each session's latest reply (Claude Code's
  `requestedModel` and `effort`; Codex's turn context).
- **Sending** types into the agent's terminal (`herdr-core send`); questions
  and permission menus are answered with its keys (`herdr-core keys`).
- **Setup** (`src-tauri/src/setup.rs`) installs herdr-core with its official
  installer and encontra from its release, checksum-checked, into
  `~/.local/bin`, on your computer and on each machine as Sheepy first reaches it.
- **Comments** on a file are one append-only JSONL file per document on
  its machine, `~/.sheepy/comments/<hash of its path>.jsonl`, outside any
  repository. Sheepy appends your lines (`src-tauri/src/comments.rs`, which
  writes nowhere else); the agent appends its replies by hand, so lines are
  read forgivingly (`src/lib/comments.js`). Threads find their text again by
  their quote and the text around it (`src/lib/anchor.js`).
- **The window can call only Sheepy's own commands**, each by name:
  `generate_handler!` in `src-tauri/src/lib.rs`, `COMMANDS` in
  `src-tauri/build.rs` and `allow-<name>` in
  `src-tauri/capabilities/default.json` must list the same ones (a test
  checks); add a new command to all three.

## Develop

Two builds, side by side, each with its own settings:

```sh
npm install
npm run app:dev      # "Sheepy Dev": reloads as you edit; may break while you work
npm run app:stable   # "Sheepy" in /Applications, built from what's committed
```

The stable build comes from a committed revision (HEAD, or a tag, branch or
commit: `npm run app:stable -- <ref>`) in a temporary clean checkout, so
uncommitted work can't reach it. Use it day to day; update it when a change
is committed and works in Sheepy Dev.

Needs herdr-core (`~/.local/bin/herdr-core`) and, for live logs and search,
encontra on each machine ([encontra](https://github.com/aseghehey/encontra), at `~/.local/bin/encontra`);
the app installs both itself (see Install).

## Releasing

Releases go out every morning on their own (the Release workflow, 7 AM CST,
13:00 UTC): if
`main` has changed since the latest release, it's built for Apple silicon
and published, zipped with its checksum, as the next version: the latest
release's patch plus one, or the `version` in `src-tauri/tauri.conf.json`
when that's newer (bump it there for a minor or major release). `install.sh`
installs it and the app's updater offers it. **Run workflow** in the
Actions tab releases now the same way; a `v*` tag releases that tag.

Every release has notes (`scripts/release-notes.mjs`): what's new, taken
from the **Release notes** section of each pull request merged since the
previous release, then the pull requests and the full changelog. Sheepy's
update bar shows them ("What's new"). Write that section for people using
Sheepy, a bullet or two per change; a pull request without one is listed
by its title:

```md
## Release notes
- Slash commands work: /model, /effort and /status show their menus here.
```

## Tests

```sh
npm run check        # everything CI runs, in order
npm run typecheck    # TypeScript, the app and its tests
npm run test:logic   # plain logic (test/): transcripts, questions, sessions, paths, models, unread, setup, install.sh
npm run test:ui      # the screens (ui-test/), drawn in jsdom with Tauri stood in
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

The screen tests answer the app's Tauri commands from `ui-test/tauri.ts`, so
they draw the real window (sidebar, conversation parts, palettes) without
herdr-core or a machine to reach. Add a test with every change.

CI (`.github/workflows/ci.yml`) runs all of it on every pull request and
push to `main`; a failure blocks the merge.
