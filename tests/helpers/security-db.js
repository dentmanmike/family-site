import {DatabaseSync} from 'node:sqlite';
import {readFileSync, existsSync} from 'node:fs';
export function securityDB(path = ':memory:') {
 const sqlite = new DatabaseSync(path);
 sqlite.exec('PRAGMA busy_timeout=5000');
 const schema = new URL('../../migrations/0001_security.sql', import.meta.url);
 if (existsSync(schema)) sqlite.exec(readFileSync(schema, 'utf8'));
 const db = {
  sqlite,
  prepare(sql) {
   const stmt = sqlite.prepare(sql);
   const make = args => ({
    bind: (...values) => make(values),
    async first(column) { const row = stmt.get(...args); return column ? row?.[column] ?? null : row ?? null; },
    async run() { const result = stmt.run(...args); return {success:true, meta:{changes:Number(result.changes)}}; },
    _run: () => stmt.run(...args),
   });
   return make([]);
  },
  async batch(statements) {
   sqlite.exec('BEGIN IMMEDIATE');
   try { const results = statements.map(s => ({success:true, meta:{changes:Number(s._run().changes)}})); sqlite.exec('COMMIT'); return results; }
   catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  },
 };
 return db;
}
