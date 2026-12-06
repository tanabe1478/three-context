# Connectors

[日本語](connectors.ja.md)

A connector brings external material (a document service, an issue tracker, and so on) into the index. The three-context core knows nothing about any particular service. You place a module in the adopting workspace and register it in `three-context.config.json`.

```json
{
  "connectors": [
    { "module": "connectors/wiki.mjs", "sync": ["node", "connectors/wiki-sync.mjs"] }
  ]
}
```

- `module`: an ES module that says how to put the material into the index. The path is relative to the workspace root.
- `sync`: the command that fetches the material (optional). It runs at the workspace root, with the root in the `THREE_CONTEXT_ROOT` environment variable.

A sample is in `templates/connector-example.mjs`.

## Two roles

| Role | When it runs | What it does |
|---|---|---|
| Sync (the `sync` command) | `kb.mjs sync`. The SessionStart hook calls it once a day in the background | Fetches material from outside and writes it to files in the workspace (the cache) |
| Index (the `module`) | `kb.mjs db`, `sql`, `search`, `ops` | Reads the cache and puts it into SQLite tables and full-text search |

Sync uses the network and credentials and can fail. Indexing only reads files. When one sync fails, the other connectors and the index rebuild still run.

## Shape of the module

The module's `export default` is an object with the following fields. All of them are optional.

| Field | Shape | Meaning |
|---|---|---|
| `name` | string | The name shown in the sync log |
| `schema` | SQL | Tables to add to the index (`CREATE TABLE ...`) |
| `notes` | `{ table name: description }` | Descriptions shown by `kb.mjs schema` |
| `skipDirs` | array of paths | Directories to leave out of the `docs` table (the cache, for example) |
| `inputs(ctx)` | returns an array of paths | Files that trigger a rebuild when they are newer than the index |
| `build(ctx)` | | Puts rows into the tables and full-text search |
| `ops(ctx)` | returns an array of sentences | Things that need attention (sync has stopped, and so on). The hook reports them |

`ctx` contains the following.

- Always: `root` (the workspace root), `config` (the whole config), `today`, `ops` (the threshold values)
- For `build`: `insert(table, number of columns)` (add a row with `.run(...)`), `search(kind, ref, title, status, updated, body)` (add to full-text search), `count(table)` (for the count shown after a build), and `helpers` (`parseFrontmatter`, `stripFrontmatter`, `firstHeading`, `json`, `readJson`, `rel`)
- For `ops`: `ageDays(time in milliseconds)` (how many days before today)

The `kind` passed to `search` becomes the name used with `kb.mjs search --kind <kind>`. Put a URL or path that leads back to the original in `ref`.

## Rules

- Do not put the cache under version control (the source of truth is outside). Version only what you want to diff, such as a listing or revision metadata.
- When the number of fetched items does not match the total, stop the sync and do not delete existing files. This prevents wiping everything because of missing permissions or a failed query.
- Read tokens from an environment variable or from a command that calls a password manager. Do not write the value in the config or code, and do not print it.
- Write where the material lives and how to look it up in the workspace's CLAUDE.md. The skills read that to find material.
- List directories that are outside version control but needed for measurement (`kb-bench.sh`) in `bench.copy` in the config.
