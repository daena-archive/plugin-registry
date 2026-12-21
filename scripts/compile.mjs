#!/usr/bin/env node

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SCHEMA_VERSION = 1;
const MAX_TRUST_BYTES = 256 * 1024;
const GITHUB_REPO = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/;

function fail(message) {
  throw new Error(message);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function assertPlainObject(value, path) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail(`${path} must be an object`);
}

function rejectUnknownKeys(value, allowed, path) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(`${path} has unknown field ${key}`);
  }
}

function decodePublicKey(value, path) {
  if (typeof value !== "string") fail(`${path} must be a 32-byte Ed25519 public key`);
  const bytes = Buffer.from(value, "base64");
  if (!value || bytes.length !== 32 || bytes.toString("base64") !== value) {
    fail(`${path} must be a 32-byte Ed25519 public key`);
  }
  return value;
}

function validId(value) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9][a-z0-9_-]*)+$/.test(value);
}

function pluginAllowed(publisher, pluginId) {
  return pluginId === publisher || pluginId.startsWith(`${publisher}.`);
}

function repository(value, path) {
  const url = typeof value === "string" ? value.replace(/\/$/, "").replace(/\.git$/, "") : "";
  if (!GITHUB_REPO.test(url) || url.split("/").some((part) => /^\.+$/.test(part))) {
    fail(`${path}: sourceRepo must be an https GitHub repository URL`);
  }
  return url;
}

function validatePublisher(directoryName, record, path) {
  assertPlainObject(record, path);
  if (![1, 2].includes(record.schemaVersion)) fail(`${path}: expected publisher schema 1 or 2`);
  const legacy = record.schemaVersion === 1;
  const fields = new Set(["schemaVersion", "id", "keys", "plugins"]);
  if (legacy) fields.add("sourceRepo");
  rejectUnknownKeys(record, fields, path);
  if (record.id !== directoryName) fail(`${path}: id must match directory name ${directoryName}`);
  if (!validId(record.id)) fail(`${path}: invalid publisher id`);
  const keyIds = new Set();
  if (!Array.isArray(record.keys) || record.keys.length === 0) fail(`${path}: keys must be a non-empty array`);
  for (const [index, key] of record.keys.entries()) {
    const keyPath = `${path}.keys[${index}]`;
    assertPlainObject(key, keyPath);
    rejectUnknownKeys(key, new Set(["keyId", "publicKey"]), keyPath);
    if (typeof key.keyId !== "string" || !key.keyId.trim() || keyIds.has(key.keyId))
      fail(`${keyPath}: unique keyId required`);
    keyIds.add(key.keyId);
    decodePublicKey(key.publicKey, `${keyPath}.publicKey`);
  }
  const sourceRepo = legacy ? repository(record.sourceRepo, path) : undefined;
  if (!Array.isArray(record.plugins)) fail(`${path}: plugins must be an array`);
  return record.plugins.map((plugin, i) => {
    const item = legacy ? { id: plugin, sourceRepo } : plugin;
    const itemPath = `${path}.plugins[${i}]`;
    assertPlainObject(item, itemPath);
    rejectUnknownKeys(item, new Set(["id", "sourceRepo"]), itemPath);
    if (!validId(item.id) || !pluginAllowed(record.id, item.id)) {
      fail(`${path}: plugin id ${item.id} must be ${record.id} or ${record.id}.*`);
    }
    return { id: item.id, publisher: record.id, sourceRepo: repository(item.sourceRepo, itemPath) };
  });
}

function validateRevocations(record, path) {
  assertPlainObject(record, path);
  rejectUnknownKeys(record, new Set(["schemaVersion", "keys", "digests", "packages"]), path);
  if (record.schemaVersion !== SCHEMA_VERSION) fail(`${path}: schemaVersion must be ${SCHEMA_VERSION}`);
  const keys = record.keys ?? [];
  const digests = record.digests ?? [];
  const packages = record.packages ?? [];
  if (!Array.isArray(keys) || !Array.isArray(digests) || !Array.isArray(packages)) {
    fail(`${path}: keys, digests, and packages must be arrays`);
  }
  for (const [index, entry] of keys.entries()) {
    const keyPath = `${path}.keys[${index}]`;
    assertPlainObject(entry, keyPath);
    rejectUnknownKeys(entry, new Set(["publisher", "keyId", "publicKey"]), keyPath);
    if (!validId(entry.publisher)) fail(`${keyPath}: publisher is required`);
    if (Object.hasOwn(entry, "publicKey") && (!entry.publicKey || typeof entry.publicKey !== "string")) {
      fail(`${keyPath}: publicKey must be a 32-byte Ed25519 public key`);
    }
    if (entry.keyId !== undefined && typeof entry.keyId !== "string") fail(`${keyPath}: invalid keyId`);
    if (entry.publicKey) decodePublicKey(entry.publicKey, `${keyPath}.publicKey`);
    if (!entry.publicKey && Object.hasOwn(entry, "keyId")) {
      fail(`${keyPath}: key revocation must include publicKey`);
    }
  }
  for (const digest of digests) {
    if (typeof digest !== "string" || !/^[0-9a-fA-F]{64}$/.test(digest)) {
      fail(`${path}: digest revocation must be a SHA-256 hex digest`);
    }
  }
  for (const [index, entry] of packages.entries()) {
    const packagePath = `${path}.packages[${index}]`;
    assertPlainObject(entry, packagePath);
    rejectUnknownKeys(entry, new Set(["pluginId", "version"]), packagePath);
    if (entry.version !== undefined && (typeof entry.version !== "string" || !entry.version.trim()))
      fail(`${packagePath}: invalid version`);
    if (!validId(entry.pluginId)) fail(`${packagePath}: pluginId is required`);
  }
}

export function compileIndex(root) {
  const publishersRoot = join(root, "publishers");
  const revocationsPath = join(root, "revocations.json");
  if (!existsSync(publishersRoot) || !statSync(publishersRoot).isDirectory()) {
    fail("publishers/ directory is required");
  }
  const publishers = {};
  const registrations = new Map();
  for (const name of readdirSync(publishersRoot)) {
    if (name.startsWith(".")) continue;
    const directory = join(publishersRoot, name);
    if (!statSync(directory).isDirectory()) continue;
    const recordPath = join(directory, "publisher.json");
    if (!existsSync(recordPath)) fail(`missing ${recordPath}`);
    const record = readJson(recordPath);
    for (const registration of validatePublisher(name, record, recordPath)) {
      if (registrations.has(registration.id)) fail(`duplicate plugin id: ${registration.id}`);
      registrations.set(registration.id, registration);
    }
    publishers[record.id] = {
      keys: record.keys.map((key) => ({ keyId: key.keyId, publicKey: key.publicKey })),
    };
  }
  const revocations = existsSync(revocationsPath)
    ? readJson(revocationsPath)
    : { schemaVersion: SCHEMA_VERSION, keys: [], digests: [], packages: [] };
  validateRevocations(revocations, revocationsPath);
  const trust = {
    schemaVersion: SCHEMA_VERSION,
    publishers,
    revocations: {
      keys: revocations.keys ?? [],
      digests: (revocations.digests ?? []).map((digest) => digest.toLowerCase()),
      packages: revocations.packages ?? [],
    },
  };
  const trustBytes = Buffer.from(`${JSON.stringify(trust, null, 2)}\n`);
  if (trustBytes.length > MAX_TRUST_BYTES) fail("compiled trust.json exceeds 256 KiB");
  return { trust, registrations, trustBytes };
}

async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const root = resolve(args.find((arg) => !arg.startsWith("--")) ?? join(import.meta.dirname, ".."));
  const compiled = compileIndex(root);
  if (checkOnly) {
    console.log(JSON.stringify({ ok: true, publishers: Object.keys(compiled.trust.publishers).length }, null, 2));
    return;
  }
  const dist = join(root, "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "trust.json"), compiled.trustBytes);
  if (args.includes("--trust-only")) return;
  const { publishCatalog } = await import("./discover.mjs");
  await publishCatalog(root, compiled);
}

const isMain = resolve(process.argv[1] ?? "") === resolve(join(import.meta.dirname, "compile.mjs"));
if (isMain) {
  try {
    await main();
  } catch (error) {
    console.error(`plugin-registry error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
