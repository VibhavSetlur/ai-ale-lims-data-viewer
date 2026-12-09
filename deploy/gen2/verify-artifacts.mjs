#!/usr/bin/env node
/**
 * Dynamic Gen2 portal artifact gate.
 *
 * The image may carry the verified trimmed public/data artifact, but it must
 * never carry the runtime public/full SQLite databases or an HTTPVFS database.
 * No external dependencies; safe to run in the Docker build and CI.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const publicDir = path.join(repoRoot, 'public');
const manifestPath = path.join(publicDir, 'data', 'manifest.json');
const publicDbDir = path.join(publicDir, 'db');
const DATABASE_SUFFIXES = [
  '.db',
  '.db-wal',
  '.db-shm',
  '.db-journal',
  '.sqlite',
  '.sqlite-wal',
  '.sqlite-shm',
  '.sqlite-journal',
  '.sqlite3',
  '.sqlite3-wal',
  '.sqlite3-shm',
  '.sqlite3-journal',
];
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'binary');

async function exists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function hasSqliteHeader(filePath) {
  const handle = await fs.open(filePath, 'r');
  try {
    const header = Buffer.alloc(SQLITE_MAGIC.length);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return bytesRead === SQLITE_MAGIC.length && header.equals(SQLITE_MAGIC);
  } finally {
    await handle.close();
  }
}

async function findDatabaseArtifacts(directory) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }

  const found = [];
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    const relative = path.relative(repoRoot, absolute).split(path.sep).join('/');
    const lowerName = entry.name.toLowerCase();
    const reasons = [];
    if (DATABASE_SUFFIXES.some(suffix => lowerName.endsWith(suffix))) {
      reasons.push('database filename');
    }
    // A symlinked directory is not traversed and could point outside public/
    // (including at a runtime DB mount), so reject every symlink in the image.
    if (entry.isSymbolicLink()) {
      reasons.push('symlink');
    } else if (entry.isDirectory()) {
      found.push(...await findDatabaseArtifacts(absolute));
    } else if (entry.isFile() && await hasSqliteHeader(absolute)) {
      reasons.push('SQLite content');
    }
    if (reasons.length > 0) found.push(`${relative} (${reasons.join(', ')})`);
  }
  return found;
}

async function verify() {
  const failures = [];

  let manifest;
  let manifestRead = false;
  try {
    manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    manifestRead = true;
  } catch (error) {
    if (error?.code === 'ENOENT') {
      failures.push('public/data/manifest.json is missing');
    } else {
      failures.push(`public/data/manifest.json is unreadable or invalid JSON: ${error.message}`);
    }
  }

  if (manifestRead) {
    const profile = manifest && typeof manifest === 'object' && !Array.isArray(manifest)
      ? manifest.profile
      : undefined;
    if (profile !== 'trimmed') {
      failures.push(
        `public/data/manifest.json profile must be "trimmed" (found ${JSON.stringify(profile)})`,
      );
    }
  }

  if (await exists(publicDbDir)) {
    failures.push('public/db must not exist in the dynamic portal image');
  }

  const databaseArtifacts = await findDatabaseArtifacts(publicDir);
  if (databaseArtifacts.length > 0) {
    failures.push(
      `database or symlink artifacts are forbidden under public/: ${databaseArtifacts.sort().join(', ')}`,
    );
  }

  if (failures.length > 0) {
    throw new Error(failures.join('; '));
  }
}

try {
  await verify();
  console.log('Artifact verification passed: public/data/manifest.json profile=trimmed; no database or symlink artifacts under public/.');
} catch (error) {
  console.error(`Artifact verification failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}