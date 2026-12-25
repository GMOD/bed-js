import { parse } from './autoSql.ts'
import { countListItems, numberList, toNumber } from './numbers.ts'
import {
  detectTypes,
  getBuiltinSchema,
  schemaFromColumnNames,
} from './schema.ts'

import type { AutoSqlSchema } from './schema.ts'

export type Feature = Record<string, string | number | string[] | number[]>

type DetectedField = AutoSqlSchema['fields'][number]

function parseStrand(strand: unknown) {
  if (typeof strand === 'number') {
    return Math.sign(strand) || 0
  }
  return strand === '+' ? 1 : strand === '-' ? -1 : 0
}

// decodes only well-formed %XX escapes: decodeURIComponent throws on a contig
// named like "chr%_test"
function decodeChrom(chrom: string) {
  return chrom.includes('%')
    ? chrom.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      )
    : chrom
}

// no decimal point, but an exponent: R writes 100000 as 1e+05
const wholeNumberList = /^[\d,\se+]*$/

// column 10 is a count matching the number of block sizes in column 11. A
// bedMethyl row of coverage 1 matches too, with its percent modified as the one
// size, so columns 11 and 12 must also be lists of whole numbers: modkit writes
// "100.00" in the first, and gemBS a genotype, "CG", in the second
function isBed12Like(fields: string[]) {
  if (fields.length < 12) {
    return false
  }
  const blockCount = Number.parseInt(fields[9]!, 10)
  return (
    !Number.isNaN(blockCount) &&
    wholeNumberList.test(fields[10]!) &&
    wholeNumberList.test(fields[11]!) &&
    countListItems(fields[10]!) === blockCount
  )
}

function parseColumn(rawColumn: string, field: DetectedField) {
  if (field.isNumeric) {
    const num = toNumber(rawColumn)
    if (num === 0 && rawColumn.trim() === '') {
      return undefined
    }
    return Number.isNaN(num) ||
      (field.type === 'bigint' && !Number.isSafeInteger(num))
      ? rawColumn
      : num
  } else if (field.isArray) {
    if (field.arrayIsNumeric) {
      return numberList(rawColumn)
    }
    const parts = rawColumn.split(',')
    if (parts.at(-1) === '') {
      parts.pop()
    }
    return parts
  } else {
    return rawColumn
  }
}

// a missing column, as in a track line, still gives NaN
function setCoordinate(feature: Feature, key: string, raw: string | undefined) {
  if (raw?.trim() !== '') {
    feature[key] = toNumber(raw)
  }
}

// columns whose meaning we can only guess at, for a line that doesn't look
// like BED12: score and strand are recognized by their contents, everything
// else keeps its column number. A '.' in name, score or strand is missing data
function parseGuessedBed(fields: string[]) {
  const feature: Feature = {}
  feature.chrom = fields[0]!
  setCoordinate(feature, 'chromStart', fields[1])
  setCoordinate(feature, 'chromEnd', fields[2])
  const field3 = fields[3]
  if (field3 !== undefined && field3 !== '.') {
    feature.name = field3
  }
  const field4 = fields[4]
  if (field4 !== undefined && field4 !== '.') {
    const asNum = field4.trim() === '' ? Number.NaN : toNumber(field4)
    if (Number.isNaN(asNum)) {
      feature.field4 = field4
    } else {
      feature.score = asNum
    }
  }
  const field5 = fields[5]
  if (field5 !== undefined && field5 !== '.') {
    feature[field5 === '+' || field5 === '-' ? 'strand' : 'field5'] = field5
  }
  for (let i = 6; i < fields.length; i++) {
    feature['field' + i] = fields[i]!
  }
  return feature
}

export default class BED {
  public autoSql: AutoSqlSchema

  private readonly attemptDefaultBed: boolean

  // the schema's own names of the form an extra column gets, usually none
  private readonly numberedNames: string[]

  constructor(
    opts: { autoSql?: string; type?: string; columnNames?: string[] } = {},
  ) {
    const { autoSql, type, columnNames } = opts
    this.attemptDefaultBed = !autoSql && !type && !columnNames?.length
    this.autoSql = detectTypes(
      autoSql
        ? parse(autoSql)
        : columnNames?.length
          ? schemaFromColumnNames(columnNames)
          : getBuiltinSchema(type ?? 'defaultBedSchema'),
    )
    this.numberedNames = this.autoSql.fields
      .map(f => f.name)
      .filter(name => /^field\d+$/.test(name))
  }

  parseLine(line: string | string[], options: { uniqueId?: string } = {}) {
    const { uniqueId } = options
    // a CRLF file split on '\n' leaves a '\r' on the last column
    const fields = Array.isArray(line)
      ? line
      : (line.endsWith('\r') ? line.slice(0, -1) : line).split('\t')

    const feature =
      this.attemptDefaultBed && !isBed12Like(fields)
        ? parseGuessedBed(fields)
        : this.parseWithSchema(fields)

    if (uniqueId !== undefined) {
      feature.uniqueId = uniqueId
    }
    feature.strand = parseStrand(feature.strand)

    const { chrom } = feature
    if (typeof chrom === 'string') {
      feature.chrom = decodeChrom(chrom)
    }
    return feature
  }

  private parseWithSchema(fields: string[]) {
    const schemaFields = this.autoSql.fields
    const feature: Feature = {}
    const end = Math.min(fields.length, schemaFields.length)
    for (let index = 0; index < end; index++) {
      const rawColumn = fields[index]!
      if (rawColumn !== '.') {
        const field = schemaFields[index]!
        const value = parseColumn(rawColumn, field)
        if (value !== undefined) {
          feature[field.name] = value
        }
      }
    }
    // columns past the schema's end are still data, so keep them the way the
    // guessed-BED path names its own, unless the schema uses that name itself
    for (let index = schemaFields.length; index < fields.length; index++) {
      const name = 'field' + index
      if (!this.numberedNames.includes(name)) {
        feature[name] = fields[index]!
      }
    }
    return feature
  }
}
