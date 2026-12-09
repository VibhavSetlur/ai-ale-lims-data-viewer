import Database from 'better-sqlite3';
import mysql from 'mysql2/promise';
import fs from 'fs';
import path from 'path';
import { loadEnvConfig } from '@next/env';
import { currentDataProfile } from './dataProfile';

loadEnvConfig(process.cwd());

export type DbType = 'sqlite' | 'mysql';

interface DbConfig {
  type: DbType;
  sqlitePath: string;
  mysqlHost: string;
  mysqlPort: number;
  mysqlUser: string;
  mysqlPassword: string;
  mysqlDatabase: string;
}

function parseMysqlUrl(url: string): { host: string; port: number; user: string; password: string; database: string } {
  try {
    const u = new URL(url);
    return {
      host: u.hostname || 'localhost',
      port: parseInt(u.port || '3306', 10),
      user: decodeURIComponent(u.username) || 'root',
      password: decodeURIComponent(u.password || ''),
      database: (u.pathname || '/lims').replace(/^\//, '') || 'lims',
    };
  } catch {
    return { host: 'localhost', port: 3306, user: 'root', password: '', database: 'lims' };
  }
}

const mysqlUrl = process.env.MYSQL_URL ? parseMysqlUrl(process.env.MYSQL_URL) : null;

// The full/private mirror is the historical single-database configuration.
const fullConfig: DbConfig = {
  type: mysqlUrl ? 'mysql' : 'sqlite',
  sqlitePath: path.resolve(process.cwd(), process.env.SQLITE_PATH || 'data/full/lims_indexed.db'),
  mysqlHost: mysqlUrl?.host ?? process.env.MYSQL_HOST ?? 'localhost',
  mysqlPort: mysqlUrl?.port ?? parseInt(process.env.MYSQL_PORT || '3306', 10),
  mysqlUser: mysqlUrl?.user ?? process.env.MYSQL_USER ?? 'root',
  mysqlPassword: mysqlUrl?.password ?? process.env.MYSQL_PASSWORD ?? '',
  mysqlDatabase: mysqlUrl?.database ?? process.env.MYSQL_DATABASE ?? 'lims',
};

// The public/trimmed snapshot is always a local SQLite file. Pointing this at
// the full mirror would defeat the entire public/private split, so the public
// profile never inherits MYSQL_* configuration.
const publicConfig: DbConfig = {
  type: 'sqlite',
  sqlitePath: path.resolve(process.cwd(), process.env.SQLITE_PATH_PUBLIC || 'data/public/lims_TFMN1_indexed.db'),
  mysqlHost: '',
  mysqlPort: 0,
  mysqlUser: '',
  mysqlPassword: '',
  mysqlDatabase: '',
};

export class DatabaseProfileCollisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseProfileCollisionError';
  }
}

function sameFileIdentity(a: fs.Stats, b: fs.Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

/**
 * Reject full/public SQLite configurations that resolve to the same file by
 * path, realpath, or inode. A hard link or symlink must not turn the public
 * profile into a full-data read.
 */
export function assertDistinctDatabasePaths(
  fullPath: string = fullConfig.sqlitePath,
  publicPath: string = publicConfig.sqlitePath,
): void {
  const fullResolved = path.resolve(fullPath);
  const publicResolved = path.resolve(publicPath);
  if (fullResolved === publicResolved) {
    throw new DatabaseProfileCollisionError(
      'Full and public SQLite paths must be different files',
    );
  }

  let fullReal: string | null = null;
  let publicReal: string | null = null;
  try { fullReal = fs.realpathSync(fullResolved); } catch { /* missing file */ }
  try { publicReal = fs.realpathSync(publicResolved); } catch { /* missing file */ }
  if (fullReal && publicReal && fullReal === publicReal) {
    throw new DatabaseProfileCollisionError(
      'Full and public SQLite paths resolve to the same file',
    );
  }

  let fullStat: fs.Stats | null = null;
  let publicStat: fs.Stats | null = null;
  try { fullStat = fs.statSync(fullResolved); } catch { /* missing file */ }
  try { publicStat = fs.statSync(publicResolved); } catch { /* missing file */ }
  if (fullStat && publicStat && sameFileIdentity(fullStat, publicStat)) {
    throw new DatabaseProfileCollisionError(
      'Full and public SQLite paths refer to the same underlying file',
    );
  }
}

function activeDbConfig(): DbConfig {
  return currentDataProfile() === 'public' ? publicConfig : fullConfig;
}

// Keep the existing `config.<field>` read sites profile-aware without threading
// a parameter through every helper. Writes go through setDbConfig() below.
const config: DbConfig = new Proxy({} as DbConfig, {
  get(_target, prop: string) {
    return (activeDbConfig() as unknown as Record<string, unknown>)[prop];
  },
  has(_target, prop: string) {
    return prop in activeDbConfig();
  },
});

let mysqlPool: mysql.Pool | null = null;
let configVersion = 0;

// Per-path caches for a read-only mirror (schema + unfiltered row counts are
// stable within a process). The server can have both the full and public
// databases open at once, so every cache key carries the SQLite path.
const sqliteDbs = new Map<string, Database.Database>();
const tablesCache = new Map<string, string[]>();
const countCache = new Map<string, number>();

function needsPoolReset(partial: Partial<DbConfig>): boolean {
  return 'mysqlHost' in partial || 'mysqlPort' in partial || 'mysqlUser' in partial ||
         'mysqlPassword' in partial || 'mysqlDatabase' in partial;
}

export function getDbType(): DbType {
  return config.type;
}

export function getDbConfig(): DbConfig {
  // Only a SQLite full profile has a full SQLite file to protect. A MySQL full
  // profile never opens SQLITE_PATH, so it cannot alias the public snapshot.
  if (fullConfig.type === 'sqlite') assertDistinctDatabasePaths();
  return { ...activeDbConfig() };
}

export function setDbConfig(partial: Partial<DbConfig>): void {
  // Validate the candidate before mutating the live full config. A dev-only
  // config change must never alias the public snapshot, even transiently.
  const nextType = partial.type ?? fullConfig.type;
  if (nextType === 'sqlite') {
    assertDistinctDatabasePaths(
      partial.sqlitePath !== undefined ? partial.sqlitePath : fullConfig.sqlitePath,
      publicConfig.sqlitePath,
    );
  }
  const changed = needsPoolReset(partial);
  if ((partial.type && partial.type !== fullConfig.type) || changed) {
    closeConnections();
  }
  Object.assign(fullConfig, partial);
  if (changed) configVersion++;
}

function closeConnections(): void {
  for (const db of sqliteDbs.values()) {
    try { db.close(); } catch {}
  }
  sqliteDbs.clear();
  if (mysqlPool) {
    try { mysqlPool.end(); } catch {}
    mysqlPool = null;
  }
  tablesCache.clear();
  countCache.clear();
}

function getSqliteDb(): Database.Database {
  // Guard before opening either profile: path, symlink/realpath, and hard-link
  // inode aliases must never make public reads observe the full mirror.
  if (fullConfig.type === 'sqlite') assertDistinctDatabasePaths();
  const cfg = activeDbConfig();
  if (cfg.type !== 'sqlite') {
    throw new Error(`SQLite database requested while ${cfg.type} is configured`);
  }
  const existing = sqliteDbs.get(cfg.sqlitePath);
  if (existing) return existing;

  // fileMustExist: fail closed — a missing public snapshot must never silently
  // create an empty DB (or fall back to the full mirror).
  const database = new Database(cfg.sqlitePath, { readonly: true, fileMustExist: true });
  // Performance pragmas for a large (250MB+) read-only mirror. Without these,
  // every COUNT(*)/scan hits disk page-by-page and a 50-row query can take
  // 30-60s on a cold cache. mmap + a generous page cache keep hot pages in
  // memory so repeat queries are fast.
  try {
    database.pragma('journal_mode = OFF');        // read-only: no journal needed
    database.pragma('synchronous = OFF');
    database.pragma('temp_store = MEMORY');
    database.pragma('cache_size = -262144');      // ~256MB page cache (negative = KiB)
    database.pragma('mmap_size = 536870912');     // 512MB memory-mapped I/O
    database.pragma('busy_timeout = 5000');
  } catch {
    // Pragmas are best-effort; a failure here must not break queries.
  }
  sqliteDbs.set(cfg.sqlitePath, database);
  return database;
}

let lastConfigVersion = -1;
function getMySqlPool(): mysql.Pool {
  if (!mysqlPool || lastConfigVersion !== configVersion) {
    if (mysqlPool) { try { mysqlPool.end(); } catch {} }
    mysqlPool = mysql.createPool({
      host: config.mysqlHost,
      port: config.mysqlPort,
      user: config.mysqlUser,
      password: config.mysqlPassword,
      database: config.mysqlDatabase,
      waitForConnections: true,
      connectionLimit: 5,
    });
    lastConfigVersion = configVersion;
  }
  return mysqlPool;
}

function quoteIdent(name: string): string {
  return config.type === 'mysql' ? `\`${name.replace(/`/g, '``')}\`` : `"${name.replace(/"/g, '""')}"`;
}

function countCacheKey(sqlitePath: string, key: string): string {
  return `${sqlitePath}\u0000${key}`;
}

import type { RowDataPacket } from 'mysql2/promise';

interface MysqlTableRow extends RowDataPacket { name: string }
interface MysqlColumnRow extends RowDataPacket { name: string; type: string; nullable: string; dflt_value: string | null }
interface MysqlCountRow extends RowDataPacket { count: number }
interface MysqlDataRow extends RowDataPacket { [key: string]: unknown }
interface MysqlDistinctRow extends RowDataPacket { v: unknown }

export interface ColumnSchema {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null | number | undefined;
  pk: number;
}

export interface TableInfo {
  name: string;
  rowCount: number;
}

function validateTableName(tables: string[], tableName: string): void {
  if (!tables.includes(tableName)) {
    throw new Error(`Invalid table name: ${tableName}`);
  }
}

export async function getTables(): Promise<string[]> {
  if (config.type === 'mysql') {
    const pool = getMySqlPool();
    const [rows] = await pool.query<MysqlTableRow[]>(
      "SELECT TABLE_NAME as name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
      [config.mysqlDatabase]
    );
    return rows.map(r => r.name);
  }

  // Cache the table list per sqlite path: a read-only mirror's schema never
  // changes within a process, and this is called on every data/schema/distinct
  // request. Avoids a sqlite_master scan per request. The full and public
  // databases are cached independently.
  const cachedTables = tablesCache.get(config.sqlitePath);
  if (cachedTables) return cachedTables;
  const database = getSqliteDb();
  const stmt = database.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  );
  const names = (stmt.all() as { name: string }[]).map(t => t.name);
  tablesCache.set(config.sqlitePath, names);
  return names;
}

export async function getTablesWithCounts(): Promise<TableInfo[]> {
  const tables = await getTables();
  const results: TableInfo[] = [];

  if (config.type === 'mysql') {
    const pool = getMySqlPool();
    // Use INFORMATION_SCHEMA TABLE_ROWS (approximate for InnoDB but fast)
    const [rows] = await pool.query<(RowDataPacket & { name: string; n: number })[]>(
      "SELECT TABLE_NAME as name, TABLE_ROWS as n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'",
      [config.mysqlDatabase]
    );
    const map = new Map(rows.map(r => [r.name, Number(r.n) || 0]));
    for (const t of tables) results.push({ name: t, rowCount: map.get(t) ?? 0 });
    return results;
  }

  const database = getSqliteDb();
  for (const t of tables) {
    try {
      const cacheKey = countCacheKey(config.sqlitePath, t);
      let c: number;
      if (countCache.has(cacheKey)) {
        c = countCache.get(cacheKey)!;
      } else {
        const row = database.prepare(`SELECT COUNT(*) as c FROM ${quoteIdent(t)}`).get() as { c: number };
        c = Number(row.c) || 0;
        countCache.set(cacheKey, c);
      }
      results.push({ name: t, rowCount: c });
    } catch {
      results.push({ name: t, rowCount: 0 });
    }
  }
  return results;
}

export async function getTableSchema(tableName: string): Promise<ColumnSchema[]> {
  const tables = await getTables();
  validateTableName(tables, tableName);

  if (config.type === 'mysql') {
    const pool = getMySqlPool();
    const [rows] = await pool.query<MysqlColumnRow[]>(
      "SELECT COLUMN_NAME as name, DATA_TYPE as type, IS_NULLABLE as nullable, COLUMN_DEFAULT as dflt_value FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
      [config.mysqlDatabase, tableName]
    );
    return rows.map((r, i: number) => ({
      cid: i,
      name: r.name,
      type: r.type.toUpperCase(),
      notnull: r.nullable === 'NO' ? 1 : 0,
      dflt_value: r.dflt_value,
      pk: 0,
    }));
  }

  const database = getSqliteDb();
  const stmt = database.prepare(`PRAGMA table_info(${quoteIdent(tableName)})`);
  return stmt.all() as ColumnSchema[];
}

export async function getDistinctValues(
  tableName: string,
  columnName: string,
  limit = 200
): Promise<{ values: unknown[]; truncated: boolean }> {
  const tables = await getTables();
  validateTableName(tables, tableName);
  const schema = await getTableSchema(tableName);
  if (!schema.some(c => c.name === columnName)) {
    throw new Error(`Invalid column: ${columnName}`);
  }
  const qt = quoteIdent(tableName);
  const qc = quoteIdent(columnName);
  const cap = Math.max(1, Math.min(1000, limit));

  if (config.type === 'mysql') {
    const pool = getMySqlPool();
    const [rows] = await pool.query<MysqlDistinctRow[]>(
      `SELECT DISTINCT ${qc} as v FROM ${qt} WHERE ${qc} IS NOT NULL ORDER BY ${qc} LIMIT ?`,
      [cap + 1]
    );
    const values = rows.map(r => r.v);
    const truncated = values.length > cap;
    return { values: values.slice(0, cap), truncated };
  }

  const database = getSqliteDb();
  const rows = database
    .prepare(`SELECT DISTINCT ${qc} as v FROM ${qt} WHERE ${qc} IS NOT NULL ORDER BY ${qc} LIMIT ?`)
    .all(cap + 1) as { v: unknown }[];
  const values = rows.map(r => r.v);
  const truncated = values.length > cap;
  return { values: values.slice(0, cap), truncated };
}

export interface FetchDataOptions {
  tableName: string;
  page: number;
  pageSize: number;
  sortBy?: string;
  sortDirection?: 'asc' | 'desc';
  filters?: Record<string, { value: string; operator: string }>;
  globalSearch?: string;
  filterLogic?: 'AND' | 'OR';
  columns?: string[]; // optional projection (for export); default = *
  limit?: number; // override page-based limit (for export). When set, page/pageSize are ignored.
  includeDeleted?: boolean; // when false (default) and the table has a `deleted` column, only live rows (deleted=0) are returned
}

function isNumericType(type: string): boolean {
  const u = type.toUpperCase();
  return ['INTEGER', 'REAL', 'FLOAT', 'DOUBLE', 'NUMERIC', 'DECIMAL', 'BIGINT', 'SMALLINT', 'TINYINT', 'INT', 'NUMBER'].some(t => u.includes(t));
}

function splitList(value: string): string[] {
  return value.split(',').map(s => s.trim()).filter(s => s.length > 0);
}

function buildCondition(
  qi: string,
  operator: string,
  value: string,
  isNumeric: boolean,
  params: (string | number | null)[]
): string | null {
  switch (operator) {
    case 'contains': {
      params.push(`%${value}%`);
      return `${qi} LIKE ?`;
    }
    case 'notContains': {
      params.push(`%${value}%`);
      return `${qi} NOT LIKE ?`;
    }
    case 'equals': {
      params.push(value);
      return `${qi} = ?`;
    }
    case 'startsWith': {
      params.push(`${value}%`);
      return `${qi} LIKE ?`;
    }
    case 'endsWith': {
      params.push(`%${value}`);
      return `${qi} LIKE ?`;
    }
    case '>':
    case '<':
    case '>=':
    case '<=':
    case '=':
    case '!=': {
      if (isNumeric) {
        const n = parseFloat(value);
        if (Number.isNaN(n)) return null; // ignore a non-numeric value on a numeric column rather than silently matching nothing
        params.push(n);
      } else {
        params.push(value);
      }
      return `${qi} ${operator} ?`;
    }
    case 'isNull':
      return `${qi} IS NULL`;
    case 'isNotNull':
      return `${qi} IS NOT NULL`;
    case 'in':
    case 'notIn': {
      const list = splitList(value);
      if (list.length === 0) return null;
      const vals: (string | number)[] = [];
      for (const v of list) {
        if (isNumeric) {
          const n = parseFloat(v);
          if (Number.isNaN(n)) continue; // drop non-numeric tokens from a numeric IN list
          vals.push(n);
        } else {
          vals.push(v);
        }
      }
      if (vals.length === 0) return null;
      const placeholders = vals.map(() => '?').join(',');
      for (const v of vals) params.push(v);
      return `${qi} ${operator === 'in' ? 'IN' : 'NOT IN'} (${placeholders})`;
    }
    case 'between': {
      const parts = value.split(',').map(s => s.trim());
      if (parts.length < 2 || parts[0] === '' || parts[1] === '') return null;
      if (isNumeric) {
        const lo = parseFloat(parts[0]);
        const hi = parseFloat(parts[1]);
        if (Number.isNaN(lo) || Number.isNaN(hi)) return null; // ignore a malformed numeric range
        params.push(lo);
        params.push(hi);
      } else {
        params.push(parts[0]);
        params.push(parts[1]);
      }
      return `${qi} BETWEEN ? AND ?`;
    }
    default: {
      params.push(`%${value}%`);
      return `${qi} LIKE ?`;
    }
  }
}

// Operators that don't need a value
const NO_VALUE_OPS = new Set(['isNull', 'isNotNull']);

interface BuildWhereResult {
  whereClause: string;
  params: (string | number | null)[];
}

function buildWhere(
  schema: ColumnSchema[],
  filters: Record<string, { value: string; operator: string }> | undefined,
  globalSearch: string | undefined,
  filterLogic: 'AND' | 'OR' | undefined,
  columnNames: string[],
  hideDeleted = false
): BuildWhereResult {
  const filterConditions: string[] = [];
  const globalSearchParts: string[] = [];
  const params: (string | number | null)[] = [];

  if (filters) {
    for (const [key, { value, operator }] of Object.entries(filters)) {
      if (!columnNames.includes(key)) continue;
      const needsValue = !NO_VALUE_OPS.has(operator);
      if (needsValue && (value === undefined || value === '')) continue;
      const column = schema.find(c => c.name === key)!;
      const isNumeric = isNumericType(column.type);
      const qi = quoteIdent(key);
      const cond = buildCondition(qi, operator, value, isNumeric, params);
      if (cond) filterConditions.push(cond);
    }
  }

  if (globalSearch) {
    const textColumns = schema.filter(c =>
      ['TEXT', 'VARCHAR', 'CHAR', 'CLOB', 'STRING'].some(t => c.type.toUpperCase().includes(t))
    ).map(c => c.name);
    const searchCols = textColumns.length > 0 ? textColumns : columnNames;
    const clauses = searchCols.map(col => `${quoteIdent(col)} LIKE ?`);
    globalSearchParts.push(`(${clauses.join(' OR ')})`);
    for (let i = 0; i < searchCols.length; i++) {
      params.push(`%${globalSearch}%`);
    }
  }

  const joinLogic = filterLogic === 'OR' ? ' OR ' : ' AND ';
  const combined: string[] = [];
  // Hide soft-deleted rows by default (only when the table actually has the
  // column). Always ANDed in as its own clause so an OR filter group can't
  // accidentally surface deleted rows.
  if (hideDeleted && columnNames.includes('deleted')) {
    combined.push('"deleted" = 0');
  }
  if (filterConditions.length > 0) {
    combined.push(`(${filterConditions.join(joinLogic)})`);
  }
  if (globalSearchParts.length > 0) {
    combined.push(...globalSearchParts);
  }
  return {
    whereClause: combined.length > 0 ? `WHERE ${combined.join(' AND ')}` : '',
    params,
  };
}

export async function runQuery<T = Record<string, unknown>>(
  sql: string,
  params: (string | number | null)[] = []
): Promise<T[]> {
  if (config.type === 'mysql') {
    const pool = getMySqlPool();
    const [rows] = await pool.query<MysqlDataRow[]>(sql, params);
    return rows as unknown as T[];
  }
  const database = getSqliteDb();
  return database.prepare(sql).all(...params) as T[];
}

export async function getTableData({
  tableName, page, pageSize, sortBy, sortDirection, filters, globalSearch, filterLogic, columns, limit, includeDeleted,
}: FetchDataOptions) {
  const tables = await getTables();
  validateTableName(tables, tableName);

  const schema = await getTableSchema(tableName);
  const columnNames = schema.map(col => col.name);

  if (sortBy && !columnNames.includes(sortBy)) {
    throw new Error(`Invalid sort column: ${sortBy}`);
  }

  let projection = '*';
  if (columns && columns.length > 0) {
    const safe = columns.filter(c => columnNames.includes(c));
    if (safe.length > 0) projection = safe.map(quoteIdent).join(', ');
  }

  const hideDeleted = !includeDeleted && columnNames.includes('deleted');
  const { whereClause, params } = buildWhere(schema, filters, globalSearch, filterLogic, columnNames, hideDeleted);
  const orderClause = sortBy ? `ORDER BY ${quoteIdent(sortBy)} ${sortDirection === 'desc' ? 'DESC' : 'ASC'}` : '';

  const useLimitOverride = typeof limit === 'number' && limit > 0;
  const effectiveLimit = useLimitOverride ? Math.min(limit!, 100000) : pageSize;
  const effectiveOffset = useLimitOverride ? 0 : (page - 1) * pageSize;

  const qi = quoteIdent(tableName);

  if (config.type === 'mysql') {
    const pool = getMySqlPool();
    const countQuery = `SELECT COUNT(*) as count FROM ${qi} ${whereClause}`;
    const dataQuery = `SELECT ${projection} FROM ${qi} ${whereClause} ${orderClause} LIMIT ? OFFSET ?`;

    const [countRows] = await pool.query<MysqlCountRow[]>(countQuery, params);
    const totalCount = countRows[0].count;

    const dataParams: (string | number | null)[] = [...params, effectiveLimit, effectiveOffset];
    const [rows] = await pool.query<MysqlDataRow[]>(dataQuery, dataParams);

    return {
      rows,
      totalCount,
      totalPages: Math.ceil(totalCount / pageSize),
    };
  }

  const database = getSqliteDb();
  const countQuery = `SELECT COUNT(*) as count FROM ${qi} ${whereClause}`;

  // COUNT(*) is a full scan on big tables (Mutations ~360k, Robotic_OD ~235k),
  // and running it as a separate statement scans the table twice for every
  // filtered/searched page. Instead, compute the filtered total in the same
  // pass as the page rows via a window function. Edge case: an empty page
  // (offset past the end) carries no rows, so the window count is unavailable
  // and we fall back to a standalone COUNT(*) for that request only.
  const isTrulyUnfiltered = params.length === 0 && whereClause === '';
  const isHideDeletedOnly = params.length === 0 && hideDeleted && whereClause === 'WHERE "deleted" = 0';
  // The full and public databases have different row counts for the same table
  // name, so the cache key must include the active SQLite path.
  const cacheKey = isTrulyUnfiltered
    ? countCacheKey(config.sqlitePath, tableName)
    : (isHideDeletedOnly ? countCacheKey(config.sqlitePath, `${tableName}\u0000live`) : null);

  let totalCount: number | null = cacheKey && countCache.has(cacheKey) ? countCache.get(cacheKey)! : null;

  let rows: Record<string, unknown>[];
  if (totalCount === null && !cacheKey) {
    // Single-pass: filtered total rides along with the page rows.
    const singlePassQuery = `SELECT COUNT(*) OVER () AS __lims_total__, ${projection} FROM ${qi} ${whereClause} ${orderClause} LIMIT ? OFFSET ?`;
    const pageRows = database.prepare(singlePassQuery).all(...params, effectiveLimit, effectiveOffset) as (Record<string, unknown> & { __lims_total__: number })[];
    if (pageRows.length > 0) {
      totalCount = Number(pageRows[0].__lims_total__);
      rows = pageRows.map(r => { const { __lims_total__, ...rest } = r; return rest; });
    } else {
      const countStmt = database.prepare(countQuery);
      totalCount = Number((countStmt.get(...params) as { count: number }).count);
      rows = [];
    }
  } else {
    if (totalCount === null) {
      const countStmt = database.prepare(countQuery);
      totalCount = Number((countStmt.get(...params) as { count: number }).count);
      countCache.set(cacheKey!, totalCount);
    }
    const dataQuery = `SELECT ${projection} FROM ${qi} ${whereClause} ${orderClause} LIMIT ? OFFSET ?`;
    rows = database.prepare(dataQuery).all(...params, effectiveLimit, effectiveOffset) as Record<string, unknown>[];
  }

  return {
    rows,
    totalCount,
    totalPages: Math.ceil(totalCount / pageSize),
  };
}
