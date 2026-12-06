# three-context

[日本語](README.ja.md)

A way to keep the knowledge of a long-lived product (why decisions were made, what the spec is now, how it got there) in a form that both people and AI agents can retrieve. It keeps the originals, adds an index and search over them, searches the agent's own session logs, and comes with operational thresholds and maintenance skills.

The content itself (ADRs, meeting notes, summaries) lives in the workspace that adopts three-context. This repository holds only the mechanism.

## Ideas

- Keep the originals. Summarizing meetings, chat, and agent session logs before you know what will be needed loses information. Keep the originals and let the agent search them when a question arrives.
- Treat summaries and extractions as an index and a cache that lead to the originals faster, not as a replacement for them.
- Keep the settled layer (ADRs, reference) small. Give each entry a source, an approver, and a review date. Expire entries instead of deleting them.
- Decide what to promote into the settled layer from the record of what was actually searched.
- Build every added component so that it can be measured with and without, and removed.

The evidence is in `research/` and the design decisions are in `docs/design.md`.

## Architecture

```mermaid
flowchart TB
  people["People"]

  subgraph outside["Outside the workspace"]
    ext["Document services, issue trackers, wikis"]
    chat["Chat and meeting notes"]
    sess["Agent session logs<br/>deleted by the agent after 30 days"]
  end

  subgraph truth["Kept in the workspace (sources of truth)"]
    md["Markdown<br/>decisions, reference, records, lessons<br/>summaries in sources/"]
    cache["Connector caches"]
    log[(".kb/log.sqlite<br/>every log line, byte for byte<br/>append-only, verified, backed up")]
  end

  subgraph derived["Derived indexes (can be deleted and rebuilt)"]
    kb[(".kb/kb.sqlite")]
    ev[(".kb/events.sqlite")]
  end

  subgraph use["Retrieval"]
    tools["kb.mjs search, sql<br/>events.mjs search, read, query"]
    agent["Agent with /kb-ask"]
  end

  subgraph loop["Maintenance loop"]
    acc["Access log and recorded misses"]
    maint["/kb-maintain and /kb-rethink<br/>ops thresholds, SessionStart hooks"]
  end

  people -- "write and approve" --> md
  ext -- "connector sync" --> cache
  chat -- "read by the agent" --> sess
  sess -- "events.mjs sync" --> log
  md --> kb
  cache --> kb
  log --> ev
  kb --> tools
  ev --> tools
  tools --> agent
  agent -- "answers with sources" --> people
  tools --> acc
  acc --> maint
  maint -- "fix summaries, promote, expire" --> md
```

Reading from top to bottom: originals come in from outside, the workspace keeps them, the indexes are built from what is kept, and the agent retrieves through the tools. The maintenance loop on the right uses what was searched and what was missed to improve the Markdown layer, which is the index and cache that people and the agent read first.

## Inspiration

The way three-context treats session logs and summaries is inspired by [The bitter lesson for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory) by Arjun Kumar (2 Dec 2026). The following come from that essay.

- Keep the agent's own event log and let the agent search it, instead of extracting facts in advance
- Treat processed memory as a cache and an index to the originals, not as a replacement for them
- Decide what to keep close at hand from the access log, and build what compensates for a model's weakness so that it can be removed
- The three tools given to the agent: describe, search, and query. This shape follows [Tardigrade](https://github.com/clavia-labs/tardigrade), the library the essay introduces. three-context does not use Tardigrade itself

The essay proposes a hierarchy of hot cache, index, and event log, and states that it does not implement or evaluate it. three-context is one attempt to run that idea on an existing coding agent and on a team's documents. Its effect here has not been measured yet either. How each point was applied, and what was not adopted, is in `docs/design.md` and `research/`.

## What is the source of truth

There are three SQLite files, and they play different roles. None of them is version-controlled.

- `.kb/log.sqlite` is the source of truth for agent session logs. It is append-only, checked for corruption, and backed up. Do not delete it.
- `.kb/kb.sqlite` and `.kb/events.sqlite` are derived indexes. They can be deleted and rebuilt.

| Kind of knowledge | Source of truth | Derived from it |
|---|---|---|
| Settled knowledge (ADRs, reference, records, lessons) | Markdown in the workspace, written and approved by people | `.kb/kb.sqlite` |
| Summaries and extractions (decision logs, digests, meeting summaries) | The originals they were made from. The Markdown is an index to them | `.kb/kb.sqlite` |
| Agent sessions (messages, tool calls, tool results) | `.kb/log.sqlite`, which stores every line of the session logs byte for byte | `.kb/events.sqlite` |
| Chat and documents the agent has read | The external service. Locally, the tool results in `.kb/log.sqlite` | Tables in `.kb/events.sqlite` |
| Material brought in by connectors | The external service. Locally, the connector's cache | `.kb/kb.sqlite` |

## Layout

| Path | Contents |
|---|---|
| `tools/kb.mjs` | Index (`.kb/kb.sqlite`), full-text search, read-only SQL, ADR checks, operational thresholds, access log |
| `tools/events.mjs` | Keeps and searches Claude Code session logs. Extracts the original Slack and Google Drive text from tool results |
| `tools/*-hook.sh`, `tools/*-daily.sh` | SessionStart hooks and once-a-day background jobs |
| `tools/kb-bench.sh` | Runs the same questions with and without a component and compares |
| `skills/` | `/kb-ask`, `/recover-adr`, `/slack-decisions`, `/review-slack-decisions`, `/slack-digest`, `/kb-maintain`, `/kb-rethink` |
| `templates/` | Samples for the config, ADRs, CLAUDE.md, .gitignore, and a connector |
| `research/` | Design principles and literature |

The tools run on Node.js 24 or later with no external dependencies (SQLite is the built-in `node:sqlite`). The shell scripts use zsh and bash.

## Install

Place this repository as `three-context/` at the root of your workspace.

```sh
cd <workspace>
git clone https://github.com/tanabe1478/three-context.git
node three-context/tools/install.mjs            # skill links, hook, sample config
node three-context/tools/install.mjs --hooks kb,slack-decisions   # also use the daily Slack extraction
```

Then do the following by hand.

1. If you want to bring in external material, write a connector and register it in `three-context.config.json` (`docs/connectors.md`).
2. Copy `three-context/templates/CLAUDE-snippet.md` into your CLAUDE.md and `gitignore-snippet` into your `.gitignore`.
3. Run `node three-context/tools/kb.mjs check`.

The workspace root is resolved in this order: `--root`, the `THREE_CONTEXT_ROOT` environment variable, the nearest ancestor of the working directory that contains `three-context.config.json`, then the working directory. It does not depend on where the tools are placed.

## Keeping session logs intact

Claude Code deletes session logs after 30 days, and a log file can be rewritten or cut short while it is being copied. `.kb/log.sqlite` is built so that damage does not go unnoticed.

- Every line is stored byte for byte. Lines that are not valid UTF-8 are stored as they are.
- After each import, the stored lines are read back and their SHA-256 is compared with the source bytes. If they differ, nothing is stored.
- The tables are append-only. SQLite rejects updates and deletes.
- If a source file was rewritten or became shorter, it is not overwritten. The whole file is stored again as a new generation and the event is recorded.
- `events.mjs verify` checks SQLite integrity and the per-file hash and line count. The hook runs it once a week and, only when it passes, takes a backup (`.kb/backup/log.sqlite`). A failed check or a recorded anomaly is reported at session start.
- `events.mjs export <dir>` restores the original files byte for byte.

## Connectors

Importing external material (document services, issue trackers, and so on) is not part of the core. Put a connector module in your workspace and register it in the config, and it becomes part of sync, indexing, and the operational thresholds. The interface is described in `docs/connectors.md` and a sample is in `templates/connector-example.mjs`.

## Usage

```sh
node three-context/tools/kb.mjs search <term>...        # settled layer, then summaries, then originals
node three-context/tools/kb.mjs sql "SELECT ..."        # see the tables with schema
node three-context/tools/kb.mjs sync                    # sync connectors and rebuild the index
node three-context/tools/kb.mjs ops                     # things that need attention
node three-context/tools/kb.mjs access                  # zero-hit searches and frequently hit documents
node three-context/tools/events.mjs search <term>...    # past sessions
node three-context/tools/events.mjs read <session id>
node three-context/tools/events.mjs query "SELECT ..."   # original lines are in log.lines (raw is one JSON line)
node three-context/tools/events.mjs verify --backup     # check the log store and take a backup
node three-context/tools/events.mjs export <dir>        # restore the original log files
```

Set `KB_EVENTS=0` to leave the session-log index detached, and `KB_ACCESS_LOG=0` to stop recording access.

## About the data it handles

- `.kb/` holds the session logs and the tool results inside them (original chat and document text). Do not put it under version control or share it.
- Do not write names specific to an adopting workspace (people, customers, channels, repositories) in this repository.

## Language

The tool output, skills, templates, and `research/` are written in Japanese. `README` and `docs/` are available in English and Japanese.

## Status

Built while operating it in one workspace. The parts that assume Claude Code (skills, hooks, the session-log format) are separated from the parts that do not depend on the agent (the commands in `tools/`). Distribution as a Claude Code plugin is not provided yet.

## License

[MIT](LICENSE)
