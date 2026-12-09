import { afterAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  DatabaseProfileCollisionError,
  assertDistinctDatabasePaths,
  getDbConfig,
  setDbConfig,
} from './db';
import { runWithDataProfile } from './dataProfile';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiale-db-guard-'));
const fileA = path.join(dir, 'a.db');
const fileB = path.join(dir, 'b.db');
fs.writeFileSync(fileA, 'A');
fs.writeFileSync(fileB, 'B');

const originalFull = runWithDataProfile('full', () => getDbConfig());

afterAll(() => {
  setDbConfig(originalFull);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* tmp cleanup */ }
});

describe('assertDistinctDatabasePaths', () => {
  it('accepts genuinely different files', () => {
    expect(() => assertDistinctDatabasePaths(fileA, fileB)).not.toThrow();
  });

  it('rejects the same path, including equivalent spellings', () => {
    expect(() => assertDistinctDatabasePaths(fileA, fileA)).toThrow(DatabaseProfileCollisionError);
    expect(() => assertDistinctDatabasePaths(fileA, path.join(dir, '.', 'a.db'))).toThrow(DatabaseProfileCollisionError);
  });

  it('rejects symlink and hard-link aliases by realpath/inode', () => {
    const symlink = path.join(dir, 'symlink.db');
    const hardlink = path.join(dir, 'hardlink.db');
    fs.symlinkSync(fileA, symlink);
    fs.linkSync(fileA, hardlink);
    expect(() => assertDistinctDatabasePaths(fileA, symlink)).toThrow(DatabaseProfileCollisionError);
    expect(() => assertDistinctDatabasePaths(fileA, hardlink)).toThrow(DatabaseProfileCollisionError);
  });
});

describe('profile-aware db config', () => {
  it('selects the public config by default and full only in a full scope', () => {
    setDbConfig({ type: 'sqlite', sqlitePath: fileA });
    expect(getDbConfig().sqlitePath).not.toBe(fileA); // public default
    expect(runWithDataProfile('full', () => getDbConfig().sqlitePath)).toBe(fileA);
  });

  it('refuses to mutate the full config into a collision with public', () => {
    const publicPath = getDbConfig().sqlitePath;
    const before = runWithDataProfile('full', () => getDbConfig());
    expect(() => setDbConfig({ type: 'sqlite', sqlitePath: publicPath }))
      .toThrow(DatabaseProfileCollisionError);
    expect(runWithDataProfile('full', () => getDbConfig())).toEqual(before);
  });
});