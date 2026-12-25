import { autoSqlSchemas } from './as/autoSqlSchemas.ts'
import { parse } from './autoSql.ts'

import type { AutoSqlField } from './autoSql.ts'

export interface AutoSqlPreSchema {
  type?: string
  name?: string
  comment?: string
  fields: AutoSqlField[]
}

const numericTypes = new Set([
  'uint',
  'int',
  'short',
  'ushort',
  'byte',
  'ubyte',
  'float',
  'double',
  'bigint',
])

export function detectTypes(autoSql: AutoSqlPreSchema) {
  return {
    ...autoSql,
    fields: autoSql.fields.map(autoField => ({
      ...autoField,
      isArray: !!autoField.size && autoField.type !== 'char',
      arrayIsNumeric: !!autoField.size && numericTypes.has(autoField.type),
      isNumeric: !autoField.size && numericTypes.has(autoField.type),
    })),
  }
}

export type AutoSqlSchema = ReturnType<typeof detectTypes>

const cache = new Map<string, AutoSqlPreSchema>()

// what a header calls the coordinates when it does not use UCSC's names
const coordinateAliases = ['start', 'end']

let columnTypes: Map<string, AutoSqlField> | undefined

// a BED file with a header line names its columns but says nothing about their
// types, so the types come from the standard columns of the same name
function getColumnTypes() {
  if (!columnTypes) {
    columnTypes = new Map(
      coordinateAliases.map(name => [
        name,
        { name, type: 'uint', comment: '' },
      ]),
    )
    // defaultBedSchema last, so its types win where the two disagree
    for (const type of ['bigGenePred', 'defaultBedSchema']) {
      for (const field of getBuiltinSchema(type).fields) {
        columnTypes.set(field.name, field)
      }
    }
  }
  return columnTypes
}

export function schemaFromColumnNames(columnNames: string[]) {
  const known = getColumnTypes()
  return {
    fields: columnNames.map(
      name => known.get(name) ?? { name, type: 'string', comment: '' },
    ),
  }
}

// parsed on first use: parsing every builtin schema up front costs several ms
// of import time for schemas a given consumer never asks for
export function getBuiltinSchema(type: string) {
  let schema = cache.get(type)
  if (!schema) {
    const source = autoSqlSchemas[type]
    if (source === undefined) {
      throw new Error(`Type not found: ${type}`)
    }
    schema = parse(source)
    cache.set(type, schema)
  }
  return schema
}
