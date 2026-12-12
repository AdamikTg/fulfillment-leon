import { createServer } from 'node:http';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { makeHash } from '../src/auth.js';
import worker from '../dist/server/index.js';

const root=process.env.REESTR_LOCAL_DIR || '.local';
await mkdir(root,{recursive:true});
const db=new DatabaseSync(root+'/reestr.sqlite');
db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS applied (file TEXT PRIMARY KEY)`);
for(const file of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()) {
  if(db.prepare('SELECT file FROM applied WHERE file=?').get(file)) continue;
  db.exec('BEGIN');
  try {
    db.exec(await readFile('drizzle/'+file,'utf8'));
    db.prepare('INSERT INTO applied VALUES (?)').run(file);
    db.exec('COMMIT');
  } catch(error) {db.exec('ROLLBACK');throw error;}
}
const wrap=(sql,values=[])=>({
  bind:(...values)=>wrap(sql,values.map(value=>value instanceof ArrayBuffer?new Uint8Array(value):value)),
  first:key=>{
    const row=db.prepare(sql).get(...values);
    return key?row?.[key] ?? null:row ?? null;
  },
  all:()=>({results:db.prepare(sql).all(...values)}),
  run:()=>({meta:db.prepare(sql).run(...values)}),
});
const port=Number(process.env.PORT || 4173);
const origin='http://127.0.0.1:'+port;
const env={
  ...process.env,
  INITIAL_PASSWORD_HASH:process.env.INITIAL_PASSWORD_HASH ||
    (process.env.REESTR_TEST_PASSWORD ? await makeHash(process.env.REESTR_TEST_PASSWORD) : undefined),
  DEMO_DATA:process.env.DEMO_DATA || '1',SITE_ORIGIN:process.env.SITE_ORIGIN || origin,
  DB:{prepare:wrap,batch:async statements=>{
    db.exec('BEGIN');
    try {
      const result=statements.map(statement=>statement.run());
      db.exec('COMMIT');
      return result;
    } catch(error) {db.exec('ROLLBACK');throw error;}
  }},
};
createServer(async (req,res)=>{
  try {
    const url=new URL(req.url,origin);
    const init={method:req.method,headers:req.headers};
    if(!['GET','HEAD'].includes(req.method)) {init.body=req;init.duplex='half';}
    const result=await worker.fetch(new Request(url,init),env);
    res.writeHead(result.status,Object.fromEntries(result.headers));
    res.end(Buffer.from(await result.arrayBuffer()));
  } catch(error) {
    console.error(error.message);
    res.writeHead(500).end();
  }
}).listen(port,'127.0.0.1',()=>console.log('Фулфилмент: '+origin));
