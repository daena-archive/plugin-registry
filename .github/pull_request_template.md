Register or rotate a publisher identity. This PR does not grant plugin capabilities.

- [ ] `publishers/<id>/publisher.json` id matches the directory
- [ ] Ed25519 verifying keys only; signing key stays offline
- [ ] `sourceRepo` is an `https://github.com/<owner>/<repo>` URL I control
- [ ] Plugin ids are `id` or `id.*`
- [ ] Identity proof: GitHub source-repo ownership or `.well-known/daena-plugin-publisher`
- [ ] Revocations include `publicKey` unless they are publisher-wide
