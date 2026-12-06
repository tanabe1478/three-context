# Design decisions

[日本語](design.ja.md)

What each part of three-context chose and what it did not. The supporting literature is in `research/principles.md`. Decisions made in an adopting workspace (its ADRs) stay in that workspace. This document covers only decisions about the mechanism.

## Layers, and recovering ADRs

- The knowledge layer sits at the workspace root. The settled layer is: why (`decisions/`), what it is now (`reference/`), records of a point in time (`records/`), lessons (`lessons/`), and an index to people (`people.md`). Raw material and its summaries go in `sources/`.
- ADRs are not written by each team. They are recovered from existing material (meetings, chat, design documents). The agent writes a draft (proposed, recovered) and a person approves it. Reasons and rejected options that are not in the material are written as "not recorded", never filled in by guessing.
- Not chosen: making ADR writing a team habit. It is hard to require this of several sub-teams.
- Cost: the recovery work concentrates on the person in charge.

## Connectors

- Importing external material (document services, issue trackers) is not in the core. Each adopting workspace adds connectors (`docs/connectors.md`), because the services and the way to authenticate differ from one workspace to another.
- A connector is split into sync (fetch from outside and write a cache) and index (read the cache into tables). Sync can fail. Indexing only reads files.
- The cache is not version-controlled. The source of truth and its history are outside. Locally, grep and full-text search are enough.
- The first adopting workspace has connectors for a document service and for a table that links feature requests (issues) to design documents to pull requests. The table is built by joining the cross-links between those artifacts in either direction. ADRs are used only for decisions that do not fit inside one feature.

## Slack decision log

- From a fixed set of channels, every decision and every answered question is kept in a per-day log. Mapping to a feature, a design document, an ADR, or an area is an attribute of each item.
- Automatic extraction is a draft, written as "confirmed: not yet". The agent in an interactive session rereads the original thread to confirm, and asks a person only when it cannot decide.
- The version-controlled layer holds summaries and permalinks, not the message text.
- Not chosen: keeping only the items that could be mapped (dropped items cannot be checked later); writing directly into spec documents (errors would enter the source of truth); collecting members' messages from the whole chat workspace (close to surveillance).

## SQLite index

- For settled knowledge, Markdown stays the source of truth. A SQLite index (`.kb/kb.sqlite`) that can be rebuilt from it, and commands to query it, are added. The index is not version-controlled.
- Full-text search uses FTS5 with the trigram tokenizer, which works for Japanese without word segmentation.
- The purpose is to cut the cost of the agent groping through files for questions that count, filter, sort, or join.
- Not chosen: moving the source of truth into SQLite or an event log (people could no longer edit it directly).
- No external dependencies are added.

## Operating as it grows

- The settled layer is kept small and turned over through promotion and expiry. The raw layer may grow. It is kept, not deleted, and is reached through the index and monthly digests.
- Sync, monthly digests, measurement, and size thresholds are decided in advance. When a threshold is crossed, `kb.mjs ops` and the SessionStart hook report it, so operation continues even when nobody remembers.
- The threshold values have no basis. Adjust them while operating (`ops` in `three-context.config.json`).
- Questions answered from the knowledge layer are recorded in `research/eval/questions.tsv` and become the questions for measurement.

## Why vector search was deferred

- When search misses were classified by cause, few were caused by wording that did not match. Most were because the material did not exist or was stale (in the first adopting workspace, 1 of 6, then 2 of 15).
- So vector search is not added, and the gaps are filled by importing material. This is reconsidered if the share of wording misses grows.
- Creating embeddings would mean sending material to an external API or adding a local tool.

## Session logs and originals

- Claude Code session logs are stored in `.kb/log.sqlite`, line by line and byte for byte. This is the source of truth for sessions. Messages, tool calls, and tool results are derived from it into `.kb/events.sqlite` for search. Only what was added since the last run is imported.
- The store and the index are separate files. The index can be deleted and rebuilt. The store is append-only and must be kept.
- Session logs are easy to damage: the agent deletes them after 30 days, and a file can change while it is being read. So the store is built to import without altering anything and to notice damage: stored lines are read back and compared by hash, a rewritten source is kept as a new generation instead of being overwritten, a periodic check compares hashes and line counts, a backup is taken only after the check passes, and the original files can be restored byte for byte.
- From tool results in the session logs, Slack search results and threads and Google Drive documents are extracted into tables of original text. Nothing new is fetched. The daily extraction is itself an agent session, so the originals are already in the logs.
- Summaries and extractions continue to be produced, but as an index, not as a replacement for the originals.
- `kb.mjs search` lists the settled layer and summaries first and originals after them. For session logs it reports only the number of hits, so that past trial and error does not appear side by side with settled knowledge.
- `kb.mjs` and `events.mjs` are connected only through `.kb/events.sqlite`. Deleting the index and setting `KB_EVENTS=0` detaches search. The store (`log.sqlite`) stays.
- Searches are recorded in `.kb/access.jsonl`. This shows zero-hit searches and frequently hit documents.
- Not chosen:
  - Keeping only extractions and summaries: what was dropped at extraction time cannot be looked up locally.
  - Adopting a framework for building agents: its log search was tied to the framework's own record format and could not be used on an existing agent's logs. Only the shape of the interface (describe, search, query) was borrowed.
  - Fetching chat and documents separately to build a cache: the agent would have to copy out the originals, which costs money and introduces copying errors.
  - Putting session logs into `kb.sqlite`: `kb.sqlite` is rebuilt as a whole, and the logs keep growing during a session.
  - Keeping a file copy of the logs as the source of truth and treating all SQLite as derived (the first version): storage was doubled, fields outside the index could not be queried with SQL, and the format was tied to one agent.
  - Making the search index the source of truth: the index drops line types and truncates long tool results, so information would be lost at import time.
- Cost: `log.sqlite` must not be deleted, and its backup doubles the storage. The index grows. Old trial and error shows up in search. Session logs contain confidential information as tool results.
- The effect has not been measured yet. `KB_BENCH_EVENTS=1 tools/kb-bench.sh` makes the comparison possible.

## Maintenance, and rethinking the mechanism

- `/kb-maintain` classifies misses by cause from the access log, recorded misses, and session logs, and proposes fixes to the index and the cache. Its purpose is to reduce the effort of the next search, not to create knowledge.
- `/kb-rethink` fills in, for each component, whether it was used, what it cost, and what it compensates for, using facts, and recommends one of: keep, change a value, remove and compare, stop. It also looks for counter-evidence against the policy of searching originals.
- They are separate because their frequency differs and because a single combined skill makes it easy to forget the rethink.
- Observations from each adopting workspace go in that workspace's `research/observations.md`. They include workspace-specific circumstances, so they are not written in this repository.

## Separating the tools from the workspace

- A tool does not derive the workspace from its own location. It uses `--root`, `THREE_CONTEXT_ROOT`, the location of `three-context.config.json`, then the working directory, in that order.
- Values specific to an adopting workspace (connectors, threshold values, the baseline commit for measurement) go in `three-context.config.json`.
- Skills and hooks only call the tools as commands. Other agents and people can use the same commands.
- The agent-dependent parts are limited to the skills, the hooks, and how session logs are read (the import in `events.mjs`).
