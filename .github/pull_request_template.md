Describe the publisher, extensions, repository or key changes and link the ownership evidence.

- [ ] Directory and publisher ID match. Extension IDs are unique and within that publisher's namespace.
- [ ] Each extension points to a public GitHub repository under the publisher's control.
- [ ] Publisher identity and control of each new or changed repository can be verified.
- [ ] Only Ed25519 public keys are included. No private keys, archives, caches or generated snapshots are committed.
- [ ] Key revocations include `publicKey` unless they are publisher-wide.
- [ ] `npm test` and `node scripts/compile.mjs --check` pass.

New versions of registered extensions can ship directly on GitHub Releases.

## Maintainer review

- [ ] I independently checked publisher ownership, repository control, public key fingerprints and overlapping namespace claims for the current diff.
- [ ] I confirmed any key rotation, feed transfer or revocation with the existing owner.
