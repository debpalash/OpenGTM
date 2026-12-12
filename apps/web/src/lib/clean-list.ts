// The website and desktop install their own CSV parser; share the matching and export rules.
interface Csv {
  parse<T>(text: string, options: { skipEmptyLines: boolean; delimitersToGuess: string[]; preview: number }): {
    data: T[]; errors: { code: string }[]
  };
  unparse(data: unknown[][], options: { quotes: boolean; escapeFormulae: RegExp }): string;
}

export interface CompanySnapshot {
  domain: string;
  name: string;
  industry: string;
  country: string;
  employees: number;
  year: number;
  source: string;
}

export const maxBytes = 2 * 1024 * 1024;
const maxRows = 10_000;

export interface CompanyList {
  headers: string[];
  rows: string[][];
  column: number;
}

export interface AuditRow {
  values: string[];
  host: string | null;
  row: number;
  duplicateOf?: number;
  status: 'Review' | 'Duplicate' | 'Keep';
  account?: CompanySnapshot;
}

export function parseList(text: string, csv: Csv): CompanyList {
  if (new Blob([text]).size > maxBytes) throw new Error('Choose a file up to 2 MB.');
  if (/[\u0000\ufffd]/.test(text)) throw new Error('Save the file as UTF-8 CSV and try again.');
  const { data, errors } = csv.parse<string[]>(text, {
    skipEmptyLines: true, delimitersToGuess: [',', ';', '\t'], preview: maxRows + 2,
  });
  const [headers, ...rows] = data;
  if (errors.some(error => error.code !== 'UndetectableDelimiter')) throw new Error('Check the quotation marks in your CSV.');
  if (!rows.length) throw new Error('Include a header row and at least one company.');
  if (rows.length > maxRows || headers.length > 100) throw new Error('Use at most 10,000 rows and 100 columns.');
  if (headers.some(h => !h.trim()) || new Set(headers.map(h => h.trim().toLowerCase())).size !== headers.length) {
    throw new Error('Give every column a distinct, non-empty header.');
  }
  const mismatch = rows.findIndex(row => row.length !== headers.length);
  if (mismatch !== -1) throw new Error(`Data row ${mismatch + 1} has a different number of fields than the header.`);
  const column = headers.findIndex(h => /^(?:company[ _-]?)?(?:domain|website|url|web ?site url)$/i.test(h.trim()));
  return { headers, rows, column: column === -1 && headers.length === 1 ? 0 : column };
}

// Compare hostnames, not registrable domains: never merge shop.example.com with example.com.
export function companyHost(value: string): string | null {
  const input = value.trim().replace(/^https?:\/\//i, '');
  const host = input.split(/[/?#]/, 1)[0];
  if (!host || /[\s@\\%:]/.test(host) || host.length > 254) return null;
  let domain: string;
  try {
    domain = new URL(`https://${host}`).hostname.replace(/^www\./, '').replace(/\.$/, '');
  } catch {
    return null;
  }
  if (domain.length > 253 || !domain.includes('.') || /\.\d+$/.test(domain)) return null;
  return domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? domain : null;
}

export function auditList(rows: string[][], column: number, accounts: CompanySnapshot[]): AuditRow[] {
  const known = new Map(accounts.map(row => [row.domain, row]));
  const first = new Map<string, number>();
  return rows.map((values, index) => {
    const host = companyHost(values[column]);
    const duplicateOf = host ? first.get(host) : undefined;
    if (host && !duplicateOf) first.set(host, index + 1);
    return {
      values, host, duplicateOf, row: index + 1,
      status: !host ? 'Review' : duplicateOf ? 'Duplicate' : 'Keep',
      account: host ? known.get(host) : undefined,
    };
  });
}

export function reportCsv(headers: string[], rows: AuditRow[], csv: Csv) {
  const taken = new Set(headers.map(name => name.trim().toLowerCase()));
  const extra = ['host', 'status', 'row', 'duplicate_of', 'company', 'industry', 'country', 'employees', 'year', 'source'].map(key => {
    let name = `opengtm_${key}`;
    while (taken.has(name)) name += '_';
    return name;
  });
  return csv.unparse([
    [...headers, ...extra],
    ...rows.map(({ values, host, status, row, duplicateOf, account }) => [
      ...values, host, status, row, duplicateOf, account?.name, account?.industry,
      account?.country, account?.employees, account?.year, account?.source,
    ]),
  ], { quotes: true, escapeFormulae: /^[\s\u0000-\u001f]*[=+@\-＝＋＠－]|^[\t\r\n]/ });
}
