// An in-memory SQLite database with the D1 interface, for local mode and tests.
// It applies the same schema.sql that live mode applies to D1, so every query
// in the project runs unchanged in both modes.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { SqlDatabase } from './types.ts';

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

// Node 22-24 print "ExperimentalWarning: SQLite is an experimental feature" when
// node:sqlite loads. Silence that one warning so example output is the same on every Node version.
function loadSqlite(): typeof import('node:sqlite') {
  const emitWarning = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: never[]) => {
    if (!String(warning).includes('SQLite')) emitWarning.call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)('node:sqlite');
  } finally {
    process.emitWarning = emitWarning;
  }
}

export function createLocalDatabase(): SqlDatabase {
  const sqlite = new (loadSqlite().DatabaseSync)(':memory:');
  sqlite.exec(schema);
  return {
    prepare(query) {
      const statement = sqlite.prepare(query);
      return {
        bind: (...params) => ({
          all: async <T>() => ({ results: statement.all(...params) as T[] }),
          run: async () => statement.run(...params),
        }),
      };
    },
  };
}
