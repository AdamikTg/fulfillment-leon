import { createClient } from '@libsql/client';

export function openDatabase({TURSO_DATABASE_URL:url,TURSO_AUTH_TOKEN:authToken} = process.env) {
  if(!url) throw Error('Укажите TURSO_DATABASE_URL.');
  if(!url.startsWith('file:') && !authToken) throw Error('Укажите TURSO_AUTH_TOKEN.');
  return createClient({url,authToken});
}

const toRunResult=result=>({meta:{changes:result.rowsAffected}});

export function databaseBinding(client) {
  function prepare(sql,args=[]) {
    const statement={sql,args};
    return {
      statement,
      bind:(...values)=>prepare(sql,values),
      async first(column) {
        const [row]= (await client.execute(statement)).rows;
        return column ? row?.[column] ?? null : row ?? null;
      },
      async all() {return {results:(await client.execute(statement)).rows};},
      async run() {return toRunResult(await client.execute(statement));},
    };
  }
  return {
    prepare,
    async batch(statements) {
      return (await client.batch(statements.map(item=>item.statement),'write')).map(toRunResult);
    },
  };
}
