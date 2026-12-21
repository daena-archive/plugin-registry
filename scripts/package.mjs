import { createHash, createPublicKey, verify } from "node:crypto";
import { buffer } from "node:stream/consumers";
import { fromBufferPromise } from "yauzl";
import semver from "semver";

export const MAX_ARCHIVE = 128 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function requireField(condition, message) {
  if (!condition) throw new Error(message);
}

// Hash the uncompressed files in UTF-8 byte order just like the desktop host.
// Read in memory, never extract or execute publisher code.
export async function inspectPackage(bytes) {
  requireField(bytes.length <= MAX_ARCHIVE, "archive too large");
  const zip = await fromBufferPromise(bytes, { lazyEntries: true });
  const files = new Map();
  const folded = new Set();
  try {
    requireField(zip.entryCount <= 4096, "too many files");
    let total = 0;
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
      requireField(
        name &&
          Buffer.byteLength(name) <= 512 &&
          !/[:\0]/.test(name) &&
          !name.split("/").some((p) => !p || p === "." || p === "..") &&
          (!mode || mode === 0o100000) &&
          !folded.has(name.toLowerCase()),
        "invalid or duplicate file",
      );
      folded.add(name.toLowerCase());
      total += entry.uncompressedSize;
      requireField(entry.uncompressedSize <= MAX_ARCHIVE && total <= 512 * 1024 * 1024, "package too large");
      files.set(name, await buffer(await zip.openReadStreamPromise(entry)));
    }
  } finally {
    zip.close();
  }
  requireField(files.has("signature.json"), "unsigned package");
  requireField(files.has("manifest.json"), "missing manifest");
  const manifest = JSON.parse(utf8.decode(files.get("manifest.json")));
  const { id, name, publisher, version, hostApi } = manifest;
  requireField(
    manifest.manifestVersion === 1 &&
      [id, name, publisher, version, hostApi].every((value) => typeof value === "string" && value.trim()),
    "invalid manifest identity",
  );
  requireField(
    semver.valid(version) && /^\d/.test(version) && !semver.prerelease(version),
    "invalid or unstable version",
  );
  requireField(semver.validRange(hostApi), "invalid host API range");
  for (const entry of Object.values(manifest.entrypoints ?? {})) {
    requireField(entry == null || files.has(entry), "missing entrypoint");
  }
  const signature = JSON.parse(utf8.decode(files.get("signature.json")));
  const keys = Object.keys(signature).sort();
  requireField(
    keys.every((k) => ["algorithm", "publisher", "publicKey", "keyId", "digest", "signature"].includes(k)) &&
      signature.algorithm === "ed25519" &&
      (signature.publisher == null || signature.publisher === publisher) &&
      (signature.keyId == null || typeof signature.keyId === "string"),
    "invalid signing metadata",
  );
  const canonical = { ...signature, signature: "", digest: "" };
  files.set("signature.json", Buffer.from(JSON.stringify(canonical, keys)));
  const hash = createHash("sha256");
  for (const path of [...files.keys()].map((s) => Buffer.from(s)).sort(Buffer.compare)) {
    hash.update(path).update("\0").update(files.get(path.toString())).update("\0");
  }
  const digest = hash.digest("hex");
  requireField(signature.digest === digest, "package digest mismatch");
  const { publicKey, keyId } = signature;
  const raw = Buffer.from(publicKey, "base64");
  const sig = Buffer.from(signature.signature, "base64");
  requireField(
    raw.length === 32 &&
      raw.toString("base64") === publicKey &&
      sig.length === 64 &&
      sig.toString("base64") === signature.signature,
    "invalid signing bytes",
  );
  const key = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") } });
  requireField(verify(null, Buffer.from(digest), key, sig), "invalid signature");
  return { id, name, version, publisher, hostApi, digest, publicKey, keyId };
}

// Re-evaluate policy even for cached assets. Registration and revocations can
// change independently of the published file.
export function checkListing(pkg, repo, tag, { registrations, trust }) {
  const registration = registrations.get(pkg.id);
  requireField(
    registration?.sourceRepo.toLowerCase() === repo && registration.publisher === pkg.publisher,
    "unregistered extension, repository or publisher",
  );
  const match = tag.match(/(?:^|[-/])v?(\d+\.\d+\.\d+(?:\+[a-zA-Z0-9.-]+)?)$/);
  requireField(match && match[1] === pkg.version, "release tag does not match package version");
  const keys = trust.publishers[pkg.publisher].keys;
  requireField(
    keys.some((k) => k.publicKey === pkg.publicKey && (pkg.keyId == null || k.keyId === pkg.keyId)),
    "unregistered signing key",
  );
  const revoked = trust.revocations;
  requireField(
    !revoked.keys.some((k) => k.publisher === pkg.publisher && (!k.publicKey || k.publicKey === pkg.publicKey)) &&
      !revoked.digests.includes(pkg.digest) &&
      !revoked.packages.some((p) => p.pluginId === pkg.id && (!p.version || p.version === pkg.version)),
    "revoked",
  );
}
