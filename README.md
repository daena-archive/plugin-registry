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

Packages stay on the publisher's GitHub Releases. This repository owns the
registry compiler. It publishes the trust snapshot and an empty catalog.
Registration does not add a release to the Extensions screen. For now,
share the signed `.daenaplugin` asset and install it from Project → Extensions.

Published snapshots:

- https://daena-archive.github.io/plugin-registry/trust.json
- https://daena-archive.github.io/plugin-registry/catalog.json

Policy and host behavior: [PLUGIN_REGISTRY.md](https://github.com/daena-archive/daena/blob/main/docs/plugins/PLUGIN_REGISTRY.md).

## Register a publisher

1. Follow the [author guide](https://github.com/daena-archive/daena/blob/main/docs/plugins/PLUGIN_SDK.md) to install the CLI. Run `npx daena-plugin keygen --output ../publisher.ed25519.json` outside the package tree. Keep the key file private. Copy only the printed `publicKey` and `keyId` into the registration.
2. Add `publishers/<id>/publisher.json` using the [publisher example](https://github.com/daena-archive/daena/blob/main/docs/plugins/PLUGIN_REGISTRY.md). Match the manifest publisher, directory and registered ID. Run `node scripts/compile.test.mjs` and `node scripts/compile.mjs --check` with Node 22 before opening a pull request.
3. Prove control of the GitHub `sourceRepo` or of `https://example.com/.well-known/daena-plugin-publisher` for a reverse-domain id.
4. After merge, sign the `.daenaplugin` and attach it to a GitHub Release on `sourceRepo`.

CI rejects unknown fields, invalid keys, and plugin ids that are not `<id>` or `<id>.*`.
