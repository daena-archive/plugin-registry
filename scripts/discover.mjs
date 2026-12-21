import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rcompare } from "semver";
import { checkListing, inspectPackage, MAX_ARCHIVE } from "./package.mjs";

const MAX_JSON = 1024 * 1024;
const CACHE_FILE = ".cache/assets-v1.json";

async function read(response, limit) {
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  const parts = [];
  let length = 0;
  for await (const part of response.body) {
    length += part.length;
    if (length > limit) throw new Error("GitHub response exceeds size limit");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function* pages(path, request) {
  const headers = { Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  for (let page = 1; ; page++) {
    const response = await request(`https://api.github.com/repos/${path}?per_page=100&page=${page}`, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    const rows = JSON.parse(await read(response, 32 * MAX_JSON));
    if (!Array.isArray(rows)) throw new Error("invalid GitHub page");
    yield* rows;
    // Only use the next-page signal. Never forward authentication to a supplied URL.
    if (!/rel="next"/.test(response.headers.get("link") ?? "")) return;
  }
}

function assetUrl(repo, tag, asset) {
  const url = new URL(asset.browser_download_url);
  const [owner, name, releases, download, releaseTag, filename, ...extra] = url.pathname.slice(1).split("/");
  if (
    url.origin !== "https://github.com" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    `https://github.com/${owner}/${name}`.toLowerCase() !== repo ||
    releases !== "releases" ||
    download !== "download" ||
    extra.length ||
    decodeURIComponent(releaseTag) !== tag ||
    decodeURIComponent(filename) !== asset.name ||
    !url.pathname.endsWith(".daenaplugin")
  ) {
    throw new Error("asset is not on the registered tagged release");
  }
  return url.href;
}

async function download(url, request) {
  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await request(url, { redirect: "manual", signal: AbortSignal.timeout(60000) });
    if (response.status < 300 || response.status >= 400) return read(response, MAX_ARCHIVE);
    const next = new URL(response.headers.get("location"), url);
    if (
      next.protocol !== "https:" ||
      next.username ||
      next.password ||
      next.port ||
      !(next.hostname === "github.com" || next.hostname.endsWith(".githubusercontent.com"))
    ) {
      throw new Error("invalid release asset redirect");
    }
    url = next.href;
  }
  throw new Error("too many redirects");
}

async function scan(repo, index, cache, nextCache, request, warn, now, stats) {
  const path = repo.slice("https://github.com/".length);
  const seen = new Set();
  const records = [];
  let incomplete = false;
  try {
    for await (const release of pages(`${path}/releases`, request)) {
      if (release.draft || release.prerelease) continue;
      const tag = release.tag_name;
      if (!Number.isSafeInteger(release.id) || !tag) throw new Error("invalid release metadata");
      for await (const asset of pages(`${path}/releases/${release.id}/assets`, request)) {
        if (asset.state !== "uploaded" || !asset.name.endsWith(".daenaplugin") || seen.has(asset.id)) continue;
        if (!Number.isSafeInteger(asset.id)) throw new Error("invalid asset ID");
        seen.add(asset.id);
        const key = `${repo}#${asset.id}`;
        try {
          const artifactUrl = assetUrl(repo, tag, asset);
          if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_ARCHIVE)
            throw new Error("invalid asset size");
          const fingerprint = JSON.stringify([artifactUrl, asset.size, asset.digest ?? asset.updated_at]);
          let pkg;
          if ((asset.digest || asset.updated_at) && cache[key]?.fingerprint === fingerprint) {
            pkg = cache[key].pkg;
            stats.reused++;
          } else {
            stats.fetched++;
            const bytes = await download(artifactUrl, request).catch((error) => {
              incomplete = true;
              throw error;
            });
            if (
              bytes.length !== asset.size ||
              (asset.digest && asset.digest !== `sha256:${createHash("sha256").update(bytes).digest("hex")}`)
            ) {
              throw new Error("GitHub asset size or checksum mismatch");
            }
            pkg = await inspectPackage(bytes);
          }
          // Cache verified identities separately from eligibility. A change to
          // registrations or revocations should never require another download.
          const record = {
            key,
            fingerprint,
            pkg,
            tag,
            artifactUrl,
            count: asset.download_count,
            releaseNotes: (release.body ?? "").slice(0, 4096),
            observedAt: now,
          };
          nextCache[key] = record;
          checkListing(pkg, repo, tag, index);
          records.push(record);
        } catch (error) {
          warn(`${path} release ${release.id}, asset ${asset.id}: ${error.message}`);
        }
      }
    }
  } catch (error) {
    incomplete = true;
    warn(`${path}: ${error.message}`);
  }
  if (incomplete) {
    // A partial scan cannot establish removal or a total. Keep any previously
    // verified records we could not revisit, subject to today's policy.
    for (const [key, old] of Object.entries(cache)) {
      if (!key.startsWith(`${repo}#`) || seen.has(Number(key.split("#").at(-1)))) continue;
      try {
        nextCache[key] = old;
        checkListing(old.pkg, repo, old.tag, index);
        records.push(old);
      } catch (error) {
        warn(`${key}: ${error.message}`);
      }
    }
    for (const record of records) record.count = null;
  }
  return { records, incomplete };
}

export async function discover(
  index,
  { request = fetch, cache = {}, warn = console.warn, now = Math.floor(Date.now() / 1000) } = {},
) {
  const catalog = { schemaVersion: 1, plugins: [] };
  const metadata = { schemaVersion: 1, generatedAt: now, plugins: [] };
  const nextCache = {};
  const stats = { reused: 0, fetched: 0 };
  const byId = new Map();
  const repos = new Set([...index.registrations.values()].map((p) => p.sourceRepo.toLowerCase()));
  let incompleteScan = false;
  for (const repo of repos) {
    const { records, incomplete } = await scan(repo, index, cache, nextCache, request, warn, now, stats);
    incompleteScan ||= incomplete;
    for (const record of records) {
      const id = record.pkg.id;
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(record);
    }
  }
  // An unavailable publisher must not take unrelated extensions offline.
  // Avoid replacing a saved catalog with a misleading empty result.
  if (incompleteScan && !byId.size) throw new Error("Incomplete discovery without usable releases");
  for (const id of [...byId.keys()].sort()) {
    const all = byId.get(id);
    all.sort((a, b) => rcompare(a.pkg.version, b.pkg.version) || a.key.localeCompare(b.key));
    const { pkg, artifactUrl, releaseNotes, observedAt } = all[0];
    const { name, publisher, version, digest, hostApi } = pkg;
    catalog.plugins.push({ id, name, publisher, version, digest, artifactUrl });
    const total = all.reduce((sum, r) => (Number.isSafeInteger(r.count) && r.count >= 0 ? sum + r.count : NaN), 0);
    const counts = Number.isSafeInteger(total) ? { downloads: total, downloadsAsOf: now } : {};
    metadata.plugins.push({ id, version, digest, hostApi, releaseNotes, observedAt, ...counts });
  }
  return { catalog, metadata, cache: nextCache, stats };
}

export async function publishCatalog(root, index, options = {}) {
  let cache;
  try {
    cache = JSON.parse(readFileSync(join(root, CACHE_FILE), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Ignoring unreadable asset cache");
  }
  if (!cache || typeof cache !== "object" || Array.isArray(cache)) cache = {};
  const result = await discover(index, { cache, ...options });
  const catalog = JSON.stringify(result.catalog, null, 2) + "\n";
  const metadata = JSON.stringify(result.metadata) + "\n";
  if (Buffer.byteLength(catalog) > MAX_JSON || Buffer.byteLength(metadata) > 4 * MAX_JSON) {
    throw new Error("catalog or release metadata exceeds the desktop limit");
  }
  mkdirSync(join(root, ".cache"), { recursive: true });
  writeFileSync(join(root, CACHE_FILE), JSON.stringify(result.cache));
  writeFileSync(join(root, "dist", "catalog-metadata.json"), metadata);
  writeFileSync(join(root, "dist", "catalog.json"), catalog);
  console.log(`Compiled ${result.catalog.plugins.length} extension listings. Asset cache hits: ${result.stats.reused}, download attempts: ${result.stats.fetched}.`);
  return result;
}
