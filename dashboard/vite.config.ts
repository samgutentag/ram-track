import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const RAM_CSV = resolve(import.meta.dirname, '..', 'ram-log.csv')
const PROCS_CSV = resolve(import.meta.dirname, '..', 'ram-procs.csv')

// RFC-4180-ish CSV parser. Handles quoted fields with embedded commas and "" escapes.
const parseCsv = (text: string): string[][] => {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i++
        continue
      }
      field += c
      i++
      continue
    }
    if (c === '"') {
      inQuotes = true
      i++
      continue
    }
    if (c === ',') {
      row.push(field)
      field = ''
      i++
      continue
    }
    if (c === '\n' || c === '\r') {
      if (field.length > 0 || row.length > 0) {
        row.push(field)
        rows.push(row)
        row = []
        field = ''
      }
      // swallow CRLF as one boundary
      if (c === '\r' && text[i + 1] === '\n') i++
      i++
      continue
    }
    field += c
    i++
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

const numericExcept = new Set(['timestamp', 'command'])

const csvToJson = (path: string) => {
  const raw = readFileSync(path, 'utf-8')
  const rows = parseCsv(raw)
  if (rows.length === 0) return { samples: [] as Record<string, unknown>[], count: 0 }
  const [header, ...data] = rows
  const cols = header.map((c) => c.trim())
  const samples = data
    .filter((r) => r.length === cols.length && r.some((v) => v.length > 0))
    .map((r) => {
      const obj: Record<string, string | number> = {}
      cols.forEach((c, i) => {
        const v = r[i]
        obj[c] = numericExcept.has(c) ? v : Number(v)
      })
      return obj
    })
  return { samples, count: samples.length }
}

const csvApi = (): Plugin => ({
  name: 'csv-api',
  configureServer(server) {
    server.middlewares.use('/api/ram', (_req, res) => {
      try {
        const body = csvToJson(RAM_CSV)
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        res.end(JSON.stringify(body))
      } catch (err) {
        res.statusCode = 500
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: String(err) }))
      }
    })

    server.middlewares.use('/api/procs', (_req, res) => {
      try {
        const body = csvToJson(PROCS_CSV)
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        res.end(JSON.stringify(body))
      } catch (err) {
        res.statusCode = 500
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: String(err) }))
      }
    })
  },
})

export default defineConfig({
  plugins: [react(), csvApi()],
  server: { port: 5173, host: '127.0.0.1' },
})
