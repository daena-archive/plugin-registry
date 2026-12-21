import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileIndex } from "./compile.mjs";
import { discover, publishCatalog } from "./discover.mjs";
import { inspectPackage } from "./package.mjs";

const dir = mkdtempSync(join(tmpdir(), "registry-releases-"));
const publisher = "com.example";
const sourceRepo = "https://github.com/example/tools";
const a = "com.example.notes",
  b = "com.example.index";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const key = {
  keyId: "test",
  publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
};
const registration = {
  schemaVersion: 2,
  id: publisher,
  keys: [key],
  plugins: [
    { id: a, sourceRepo },
    { id: b, sourceRepo },
  ],
};
const save = (record) => writeFileSync(join(dir, "publishers", publisher, "publisher.json"), JSON.stringify(record));
const sha = (data) => createHash("sha256").update(data).digest("hex");

function archive(id, version, tamper = false) {
  const manifest = JSON.stringify({
    manifestVersion: 1,
    id,
    name: id === a ? "Notes" : "Index",
    publisher,
    version,
    hostApi: ">=1.0.0 <2.0.0",
    kind: "declarative",
    entrypoints: {},
    capabilities: [],
    dependencies: {},
    namespaces: [],
    schemas: [],
    templates: [],
    views: [],
    commands: [],
    services: { provides: [], consumes: [] },
    events: { publishes: [], subscribes: [] },
    migrations: [],
  });
  const sig = {
    algorithm: "ed25519",
    digest: "",
    keyId: key.keyId,
    publicKey: key.publicKey,
    publisher,
    signature: "",
  };
  sig.digest = sha(`manifest.json\0${manifest}\0signature.json\0${JSON.stringify(sig)}\0`);
  sig.signature = sign(null, Buffer.from(tamper ? "changed" : sig.digest), privateKey).toString("base64");
  writeFileSync(join(dir, "manifest.json"), manifest);
  writeFileSync(join(dir, "signature.json"), JSON.stringify(sig));
  return execFileSync("zip", ["-q", "-", "signature.json", "manifest.json"], { cwd: dir });
}

try {
  mkdirSync(join(dir, "publishers"));
  mkdirSync(join(dir, "dist"));
  const empty = await discover(compileIndex(dir));
  assert.deepEqual(empty.catalog, { schemaVersion: 1, plugins: [] });
  assert.deepEqual(empty.metadata.plugins, []);
  mkdirSync(join(dir, "publishers", publisher));
  save({ ...registration, plugins: [...registration.plugins, registration.plugins[0]] });
  assert.throws(() => compileIndex(dir), /duplicate plugin/);
  save({ ...registration, plugins: [{ id: a, sourceRepo: "https://example.com/x/y" }] });
  assert.throws(() => compileIndex(dir), /sourceRepo/);
  save({
    ...registration,
    plugins: [
      { id: a, sourceRepo },
      { id: b, sourceRepo: "https://github.com/example/index" },
    ],
  });
  assert.equal(compileIndex(dir).registrations.get(b).sourceRepo, "https://github.com/example/index");
  save(registration);
  const index = compileIndex(dir);
  const files = new Map();
  function asset(id, plugin, version, download_count, tag = `v${version}`) {
    const name = `${plugin}-${id}.daenaplugin`;
    const browser_download_url = `${sourceRepo}/releases/download/${tag}/${name}`;
    const bytes = archive(plugin, version);
    files.set(browser_download_url, bytes);
    return {
      id,
      name,
      state: "uploaded",
      browser_download_url,
      download_count,
      size: bytes.length,
      digest: "sha256:" + sha(bytes),
    };
  }
  const first = asset(11, a, "1.0.0", 8);
  const second = asset(12, b, "1.0.0", 23);
  const latest = asset(13, a, "1.10.0", 15);
  const mismatch = asset(14, b, "2.0.0", 1000, "v1.0.0");
  const other = asset(15, "com.example.unknown", "1.0.0", 999);
  const page =
    (rows, more = false) =>
    () =>
      Response.json(rows, { headers: more ? { link: '<ignored>; rel="next"' } : {} });
  const routes = {
    "releases:1": page(
      [
        { id: 1, tag_name: "v1.0.0" },
        { id: 2, tag_name: "v2.0.0", prerelease: true },
      ],
      true,
    ),
    "releases:2": page([
      { id: 3, tag_name: "v1.10.0", body: "New notes" },
      { id: 4, tag_name: "draft", draft: true },
    ]),
    "releases/1/assets:1": page([first, { ...first, name: "ignore.zip", id: 44 }], true),
    "releases/1/assets:2": page([first, second, mismatch, other]),
    "releases/3/assets:1": page([latest]),
  };
  let downloads = 0;
  const warnings = [];
  const request = async (url, opts) => {
    if (files.has(url)) {
      assert.equal(opts.headers?.Authorization, undefined);
      downloads++;
      return new Response(files.get(url));
    }
    const parsed = new URL(url);
    const route = parsed.pathname.replace("/repos/example/tools/", "") + ":" + parsed.searchParams.get("page");
    assert.ok(routes[route], route);
    return routes[route]();
  };
  const options = { request, warn: (message) => warnings.push(message), now: 100 };
  await assert.rejects(inspectPackage(archive(a, "1.0.0", true)), /signature/);
  await assert.rejects(inspectPackage(archive(a, "1.0.0-rc.1")), /unstable/);
  await assert.rejects(inspectPackage(execFileSync("zip", ["-q", "-", "manifest.json"], { cwd: dir })), /unsigned/);
  const result = await publishCatalog(dir, index, options);
  const [listing, notes] = result.catalog.plugins;
  assert.equal(listing.id, b);
  assert.equal(notes.version, "1.10.0");
  assert.equal(notes.artifactUrl, latest.browser_download_url);
  assert.deepEqual(Object.keys(notes).sort(), ["artifactUrl", "digest", "id", "name", "publisher", "version"]);
  assert.deepEqual(
    result.metadata.plugins.map((p) => p.downloads),
    [23, 23],
  );
  assert.equal(result.metadata.plugins[1].releaseNotes, "New notes");
  assert.ok(warnings.some((s) => s.includes("unregistered")));
  assert.ok(warnings.some((s) => s.includes("tag")));
  assert.equal(downloads, 5);
  assert.deepEqual(result.stats, { reused: 0, fetched: 5 });

  downloads = 0;
  const again = await publishCatalog(dir, index, options);
  assert.equal(downloads, 0);
  assert.deepEqual(again.stats, { reused: 5, fetched: 0 });
  assert.deepEqual(again.metadata, result.metadata);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "dist", "catalog.json"))), result.catalog);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "dist", "catalog-metadata.json"))), result.metadata);
  // Publish new trust even if discovery is down and all
  // cached releases are revoked. Recovery must recheck the same cache.
  const revocations = join(dir, "revocations.json");
  const cli = join(import.meta.dirname, "compile.mjs");
  const revocation = {
    schemaVersion: 1,
    digests: [listing.digest, notes.digest, result.cache[`${sourceRepo}#${first.id}`].pkg.digest],
  };
  writeFileSync(revocations, JSON.stringify(revocation));
  execFileSync(process.execPath, [cli, "--trust-only", dir]);
  const offline = { ...options, request: async () => new Response("", { status: 503 }) };
  await assert.rejects(publishCatalog(dir, compileIndex(dir), offline), /Incomplete/);
  const updated = JSON.parse(readFileSync(join(dir, "dist", "trust.json")));
  assert.deepEqual(updated.revocations.digests, revocation.digests);
  // Change the feed, not the revocations. Only the new release is eligible.
  const replacement = asset(16, a, "1.11.0", 6);
  const previousPage = routes["releases:2"];
  routes["releases:2"] = page([{ id: 3, tag_name: "v1.10.0" }, { id: 5, tag_name: "v1.11.0" }]);
  routes["releases/5/assets:1"] = page([replacement]);
  const recovered = await publishCatalog(dir, compileIndex(dir), options);
  assert.deepEqual(recovered.catalog.plugins.map((row) => row.version), ["1.11.0"]);
  assert.equal(recovered.metadata.plugins[0].downloads, 6);
  assert.deepEqual(recovered.stats, { reused: 5, fetched: 1 });
  routes["releases:2"] = previousPage;
  routes["releases/1/assets:2"] = page([first, second]);
  first.download_count = 10;
  delete second.download_count;
  options.cache = result.cache;
  const changed = await discover(index, options);
  assert.equal(changed.metadata.plugins[0].downloads, undefined);
  assert.equal(changed.metadata.plugins[1].downloads, 25);
  const extra = "com.example.offline";
  index.registrations.set(extra, { id: extra, publisher, sourceRepo: "https://github.com/example/offline" });
  const partial = await discover(index, {
    ...options,
    request: (url, opts) =>
      url.includes("/example/offline/") ? new Response("", { status: 503 }) : request(url, opts),
  });
  assert.deepEqual(partial.catalog, changed.catalog);
  index.registrations.delete(extra);
  index.trust.revocations.packages = [{ pluginId: a, version: "1.10.0" }];
  const rollback = await discover(index, options);
  assert.equal(rollback.catalog.plugins[1].version, "1.0.0");
  assert.equal(rollback.metadata.plugins[1].downloads, 10);
  index.trust.revocations.digests = [listing.digest];
  assert.equal((await discover(index, options)).catalog.plugins.length, 1);
  routes["releases:1"] = () => new Response("", { status: 429 });
  const limited = await discover(index, options);
  assert.equal(limited.catalog.plugins.length, 1);
  assert.equal(limited.metadata.plugins[0].downloads, undefined);
  await assert.rejects(discover(index, { ...options, cache: {} }), /Incomplete/);
  routes["releases:1"] = page([{ id: 1, tag_name: "v1.0.0" }]);
  index.trust.revocations.keys = [{ publisher, publicKey: key.publicKey }];
  assert.deepEqual((await discover(index, options)).catalog.plugins, []);
  index.trust.revocations.keys = [];
  index.trust.publishers[publisher].keys = [];
  assert.deepEqual((await discover(index, options)).catalog.plugins, []);
  console.log("Signed release discovery and cumulative download checks passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
