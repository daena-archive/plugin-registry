# Daena Archive extension registry

Authors keep source and signed `.daenaplugin` files on their own public
GitHub repositories. A reviewed pull request connects each extension ID
to a release feed and its publisher's Ed25519 keys. Daena still verifies
the download and asks the user to review access.

## Register an extension

1. Follow the [author guide](https://github.com/daena-archive/daena/blob/main/docs/plugins/PLUGIN_SDK.md).
   Run `npx daena-plugin keygen --output ../publisher.ed25519.json` outside
   the package directory. Keep the signing key private.
2. Add or update `publishers/<publisher-id>/publisher.json`. Use the printed
   public key and key ID. Each lowercase extension ID must equal the publisher
   ID or begin with that ID followed by a dot. Register an ID only once.

```json
{
  "schemaVersion": 2,
  "id": "com.example",
  "keys": [{ "keyId": "2026-02", "publicKey": "<base64-ed25519-32>" }],
  "plugins": [
    { "id": "com.example.notes", "sourceRepo": "https://github.com/example/tools" },
    { "id": "com.example.routes", "sourceRepo": "https://github.com/example/routes" }
  ]
}
```

3. Run the checks below. Open a PR with proof of publisher identity
   and control of each repository. Use the
   [identity and revocation policy](https://github.com/daena-archive/daena/blob/main/docs/plugins/PLUGIN_REGISTRY.md)
   for domain proof, key rotation, repository changes and `revocations.json`.
4. Package and sign the extension. Attach it to a published stable GitHub
   Release on the registered repository. For version `1.2.3` use `v1.2.3`,
   `1.2.3` or a prefixed tag such as `notes-1.2.3`. Ordinary releases
   need no further PR. Multiple extensions can share a repository or tag.

Version 1 records still work. To migrate, change `schemaVersion` to 2,
move the top-level `sourceRepo` into each plugin entry, and turn each ID
string into an object as above. Keep IDs and keys unchanged.

## Validate and preview

Use Node 22 or newer and the `zip` command for the test fixtures.

```sh
npm ci --ignore-scripts
npm test
node scripts/compile.mjs --check
```

Tests simulate GitHub and create temporary signed packages. The identity
check and `node scripts/compile.mjs --trust-only` work offline without npm
dependencies. Run `node scripts/compile.mjs` to fetch releases and preview
`dist/`. An optional `GITHUB_TOKEN` authenticates GitHub API requests.
Keep `dist/`, `.cache/` and private keys out of commits.

## Publication

The Pages workflow runs on pushes to `main`, every six hours and manually
from `main`. Only the deployment job can publish. The generated files are

- [trust.json](https://daena-archive.github.io/plugin-registry/trust.json) with pinned keys and revocations
- [catalog.json](https://daena-archive.github.io/plugin-registry/catalog.json) with the newest eligible stable version per ID, exact download URL and Daena package digest
- [catalog-metadata.json](https://daena-archive.github.io/plugin-registry/catalog-metadata.json) with the host API range, release notes, observation time and optional GitHub download totals

The collector verifies signatures without executing extension code. It
rechecks registrations and revocations on cache hits. It sums cumulative
asset counters across eligible versions once per repository and asset ID.
Totals include updates, retries and collector downloads. Incomplete counts
are unknown. An empty catalog is valid when no release qualifies.

For an omitted release, check the workflow log for the repository, release
ID, asset ID and reason. On incomplete scans the collector can reuse
previously verified listings that still meet current policy. If discovery
fails, the workflow deploys trust alone and reports the error. Clients retain
their saved catalog. Check GitHub availability and rate limits, then rerun
the workflow from `main`.
