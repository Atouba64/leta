/**
 * Streaming RFC 4180 CSV parser: quoted fields, "" escapes, CR/LF/CRLF, and newlines inside
 * quoted fields (SAM.gov's Description column is multi-line). Feed it decoded text chunks
 * split anywhere; it yields complete rows. Bounded field size guards against unterminated quotes.
 */
export class CsvStreamParser {
  constructor({ maxFieldChars = 1_000_000 } = {}) {
    this.maxFieldChars = maxFieldChars;
    this.field = '';
    this.row = [];
    this.inQuotes = false;
    this.quotePending = false; // saw a quote while in quotes: either "" escape or closing quote
    this.lastWasCR = false;
  }

  /** @param {string} chunk  @returns {string[][]} completed rows */
  push(chunk) {
    const rows = [];
    let { field } = this;
    for (let i = 0; i < chunk.length; i += 1) {
      const c = chunk[i];
      if (this.quotePending) {
        this.quotePending = false;
        if (c === '"') {
          field += '"';
          continue;
        }
        this.inQuotes = false; // the previous quote closed the field; fall through
      }
      if (this.inQuotes) {
        if (c === '"') this.quotePending = true;
        else field += c;
      } else if (c === '"') {
        if (field === '') this.inQuotes = true;
        else field += c; // stray quote inside an unquoted field: keep literally
      } else if (c === ',') {
        this.row.push(field);
        field = '';
      } else if (c === '\n' || c === '\r') {
        if (c === '\n' && this.lastWasCR) {
          this.lastWasCR = false;
          continue;
        }
        this.lastWasCR = c === '\r';
        this.row.push(field);
        field = '';
        rows.push(this.row);
        this.row = [];
        continue;
      } else field += c;
      this.lastWasCR = false;
      if (field.length > this.maxFieldChars) throw new Error(`CSV field longer than ${this.maxFieldChars} characters (unterminated quote?)`);
    }
    this.field = field;
    return rows;
  }

  /** Flush the final row (file without trailing newline). */
  end() {
    if (this.quotePending) this.inQuotes = false;
    if (this.field !== '' || this.row.length) {
      this.row.push(this.field);
      const r = this.row;
      this.row = [];
      this.field = '';
      return [r];
    }
    return [];
  }
}

/** Convenience for small inputs/tests. */
export function parseCsvText(text) {
  const p = new CsvStreamParser();
  return [...p.push(text), ...p.end()];
}
