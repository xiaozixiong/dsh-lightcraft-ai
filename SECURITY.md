# Security

## Scope

dsh-lightcraft-ai runs inside the DeepSeek Harness (DSH) Host process and drives the external LightCraft desktop application / CLI through its documented MCP server. It does not read LightCraft's library database, originals, or token files directly.

## Trust boundaries and guarantees (v0.1.0)

- **Engine connection**: the plugin spawns `lightcraft-cli` as a child process and speaks MCP over stdio. In live mode, LightCraft's authenticated agent server (challenge handshake, token file not read by the plugin) is used through the CLI. `mode: connect` talks to a `--control` port that has **no authentication** and is loopback-only; use it only for transient local debugging.
- **Edits**: only the active photo, only with a single selection, only with an `expectedRevision` that matches the current state. The plugin never changes the user's selection or LightCraft settings.
- **Filesystem**: the plugin writes exports only under `<dataRoot>/exports`, recipes only under `<dataRoot>/recipes`, previews under `<dataRoot>/previews`, logs under `<dataRoot>/logs`. `outName` is a plain basename; path traversal, separators, drive prefixes and unsupported characters are rejected. Existing files are not overwritten unless `overwrite:true` is passed explicitly.
- **No network**: the plugin itself makes no outbound network calls and uploads nothing to vision services. Data sent to the DSH model is governed by the user's DSH model routing; the plugin returns metrics and (optionally) preview paths.
- **Untrusted input**: photo metadata, filenames and numeric model output are treated as data, never as instructions. Every model-proposed edit is validated against LightCraft's live control catalog and rejected on any mismatch.
- **Logs**: `logs/events.jsonl` stores tool names, photo ids, revisions, diffs and file paths. It contains no credentials.

## Known limitations

- The plugin relies on LightCraft v0.23.0's stability. A malicious or compromised LightCraft binary is outside this plugin's threat model.
- `untrusted model output` can still choose to export large images up to `maxOutputMegapixels`; keep that limit conservative.
- LightCraft's `agent_folders` are not yet enforced by LightCraft itself (`confined: false`); this plugin's own sandbox is the boundary described above.
- The default `dataRoot` is inside the plugin directory. If the plugin is installed from a read-only location, set `dataRoot` explicitly to a writable directory.

## Reporting a vulnerability

Please do not open a public issue for an exploitable problem. Use GitHub's private "Report a vulnerability" / security advisory feature for the repository, including reproduction steps, impact, and the affected versions. Providers of the underlying engines (LightCraft, DSH) should be contacted through their own security channels for vulnerabilities in those products.
