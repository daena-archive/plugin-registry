# Daena Archive plugin registry

Identity index for [Daena Archive](https://github.com/daena-archive/daena) plugins.
This repository is not a package store. Listing a plugin does not grant
capabilities.

## What lives here

| Path | Role |
| --- | --- |
| `publishers/<id>/publisher.json` | Publisher id, Ed25519 verifying keys, source repo, allowed plugin ids |
| `revocations.json` | Revoked keys, package digests, and plugin identities |
| `scripts/compile.mjs` | Compiles `trust.json` and `catalog.json` |

Packages stay on the publisher's GitHub Releases. Daena downloads the same
`.daenaplugin` bytes it would open from disk and verifies them locally.

Published snapshots:

- https://daena-archive.github.io/plugin-registry/trust.json
- https://daena-archive.github.io/plugin-registry/catalog.json

Policy and host behavior: [PLUGIN_REGISTRY.md](https://github.com/daena-archive/daena/blob/main/docs/PLUGIN_REGISTRY.md).

## Register a publisher

1. `daena-plugin keygen` (in the Daena repo or `@daena-archive/plugin-cli`). Keep the signing key offline.
2. Open a PR adding `publishers/<id>/publisher.json`.
3. Prove control of the GitHub `sourceRepo` or of `https://example.com/.well-known/daena-plugin-publisher` for a reverse-domain id.
4. After merge, sign the `.daenaplugin` and attach it to a GitHub Release on `sourceRepo`.

CI rejects unknown fields, invalid keys, and plugin ids that are not `<id>` or `<id>.*`.
