import { readFile } from 'node:fs/promises';
import pg from 'pg';

export function openDatabase({DATABASE_URL,POSTGRES_URL} = process.env) {
  const connectionString=DATABASE_URL || POSTGRES_URL;
  if(!connectionString) throw Error('Укажите DATABASE_URL.');
  return new pg.Pool({connectionString,max:4,connectionTimeoutMillis:10000});
}

export async function transaction(pool,callback) {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const result=await callback(client);
    await client.query('COMMIT');
    return result;
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>{});
    throw error;
  } finally {
    client.release();
  }
}

export async function migrateDatabase(pool) {
  const schema=await readFile(new URL('../postgres/0000_initial.sql',import.meta.url),'utf8');
  await transaction(pool,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(179246431)');
    await client.query(schema);
  });
}

const toRunResult=result=>({meta:{changes:result.rowCount}});

export function databaseBinding(pool) {
  function prepare(sql,args=[]) {
    let parameter=0;
    const text=sql.replace(/\?/g,()=>'$'+(++parameter));
    const query={text,values:args};
    return {
      query,
      bind:(...values)=>prepare(sql,values.map(value=>value instanceof ArrayBuffer?Buffer.from(value):value)),
      async first(column) {
        const [row]=(await pool.query(query)).rows;
        return column ? row?.[column] ?? null : row ?? null;
      },
      async all() {return {results:(await pool.query(query)).rows};},
      async run() {return toRunResult(await pool.query(query));},
    };
  }
  return {
    prepare,
    batch:statements=>transaction(pool,async client=>{
      const results=[];
      for(const {query} of statements) results.push(toRunResult(await client.query(query)));
      return results;
    }),
  };
}
