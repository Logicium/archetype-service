import * as XLSX from 'xlsx'

/**
 * Turns an uploaded spreadsheet (xlsx, xls, csv, tsv) into plain rows the
 * dashboard can map onto products. Parsing only: which column is the price
 * and which rows are section headings is decided in the browser, where the
 * owner can see and correct it before anything is written.
 */

export type ImportCell = string | number | null

export interface ImportSheet {
  name: string
  rows: ImportCell[][]
  /** Rows beyond the cap were dropped; the dashboard says so. */
  truncated: boolean
}

const MAX_ROWS = 5000
const MAX_COLS = 60

export function parseImportWorkbook(buffer: Buffer, filename: string): ImportSheet[] {
  const isText = /\.(csv|tsv|txt)$/i.test(filename)
  const wb = XLSX.read(buffer, { type: 'buffer', raw: false, cellDates: false, ...(isText ? { codepage: 65001 } : {}) })
  const sheets: ImportSheet[] = []
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name]
    if (!ws) continue
    // raw: true keeps numbers as numbers (prices, stock); strings stay strings.
    const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: false })
    const rows: ImportCell[][] = []
    for (const r of grid) {
      if (rows.length >= MAX_ROWS) break
      const cells = (r as unknown[]).slice(0, MAX_COLS).map(toCell)
      if (cells.every(c => c === null)) continue
      rows.push(cells)
    }
    if (rows.length) sheets.push({ name: name.trim() || 'Sheet', rows, truncated: grid.length > MAX_ROWS })
  }
  return sheets
}

function toCell(v: unknown): ImportCell {
  if (v === null || v === undefined) return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'boolean') return v ? 'yes' : 'no'
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  const s = String(v).replace(/\s+/g, ' ').trim()
  return s ? s.slice(0, 2000) : null
}
