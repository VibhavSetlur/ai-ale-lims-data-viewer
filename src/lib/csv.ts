/**
 * Minimal RFC 4180 CSV reader.
 *
 * The published-dataset tables ship as plain CSV files under `public/data` so
 * the same artifacts can be downloaded verbatim and served by the static build.
 * They contain quoted fields with embedded commas, quotes and newlines (long
 * DNA/protein sequences, wrapped source notes), so a naive `split(',')` is not
 * enough. This reader keeps the parsed text byte-for-byte; formatting is the
 * renderer's job.
 */

export interface ParsedCsv {
  /** Column names from the first non-empty record. */
  header: string[];
  /** Body rows, already aligned to `header` length. */
  rows: string[][];
}

const BOM = '\uFEFF';

/**
 * Parse CSV text into a header plus body rows.
 *
 * - Accepts `\n`, `\r\n` and `\r` line endings.
 * - `""` inside a quoted field is a literal quote.
 * - Blank trailing lines are ignored; interior blank lines are dropped.
 * - Short rows are padded and long rows are kept intact so a malformed file
 *   surfaces as visible extra content instead of silently losing data.
 */
export function parseCsv(text: string): ParsedCsv {
  const source = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  const records: string[][] = [];

  let field = '';
  let record: string[] = [];
  let inQuotes = false;
  let fieldStarted = false;

  const endField = () => {
    record.push(field);
    field = '';
    fieldStarted = false;
  };
  const endRecord = () => {
    endField();
    // Drop records that are completely empty (blank lines between blocks).
    if (record.length > 1 || record[0] !== '') records.push(record);
    record = [];
  };

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];

    if (inQuotes) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }
    if (char === ',') {
      endField();
      continue;
    }
    if (char === '\r' || char === '\n') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      endRecord();
      continue;
    }

    field += char;
    fieldStarted = true;
  }

  // Flush a final record that was not newline-terminated.
  if (field !== '' || record.length > 0) endRecord();

  if (records.length === 0) return { header: [], rows: [] };

  const [header, ...body] = records;
  const width = header.length;
  const rows = body.map(row => {
    if (row.length === width) return row;
    if (row.length < width) return [...row, ...Array(width - row.length).fill('')];
    return row;
  });

  return { header, rows };
}

/** Parse CSV text into records keyed by header name (duplicate names get a suffix). */
export function parseCsvRecords(text: string): Record<string, string>[] {
  const { header, rows } = parseCsv(text);
  const keys = header.map((name, index) => {
    if (header.indexOf(name) === index) return name;
    return `${name} (${index + 1})`;
  });
  return rows.map(row => {
    const record: Record<string, string> = {};
    keys.forEach((key, index) => {
      record[key] = row[index] ?? '';
    });
    return record;
  });
}
