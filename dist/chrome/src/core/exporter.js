/**
 * AFW Universal Data Exporter (JSON, CSV RFC 4180, NDJSON).
 */

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Convert array of records (or single object) to RFC 4180 CSV string.
 */
export function toCsv(records) {
  const rows = Array.isArray(records) ? records : [records];
  if (rows.length === 0) return '';

  const columnSet = new Set();
  for (const row of rows) {
    if (row && typeof row === 'object') {
      for (const key of Object.keys(row)) {
        columnSet.add(key);
      }
    }
  }
  const columns = [...columnSet];
  const header = columns.map(escapeCsvCell).join(',');
  const lines = rows.map((row) =>
    columns.map((col) => escapeCsvCell(row && typeof row === 'object' ? row[col] : '')).join(',')
  );

  return [header, ...lines].join('\r\n');
}

/**
 * Convert array of records to NDJSON (newline-delimited JSON).
 */
export function toNdjson(records) {
  const rows = Array.isArray(records) ? records : [records];
  return rows.map((r) => JSON.stringify(r)).join('\n');
}

/**
 * Convert data to formatted JSON string.
 */
export function toPrettyJson(data) {
  return JSON.stringify(data, null, 2);
}
