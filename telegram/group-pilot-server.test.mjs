import { once } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mountTelegram } from '../src/telegram.js';
import { OWNER } from './command.mjs';

test('pilot HTTP routes isolate linked customers and keep adjacent groups off',async t=>{
  const secret='pilot-local-http-test-secret-not-production';
  const env={TELEGRAM_INTAKE_SECRET:process.env.TELEGRAM_INTAKE_SECRET,TELEGRAM_AI_PILOT_ENABLED:process.env.TELEGRAM_AI_PILOT_ENABLED};
  process.env.TELEGRAM_INTAKE_SECRET=secret;
  process.env.TELEGRAM_AI_PILOT_ENABLED='1';
  t.after(()=>{for(const [k,v] of Object.entries(env)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
  const first='-100000000026',second='-100000000078',
    a='00000000-0000-4000-8000-000000000026',b='00000000-0000-4000-8000-000000000078';
  const mapping={[first]:{scope:a,code:'026'},[second]:{scope:b,code:'78'}};
  const item=(name,client)=>({name,extra:[['Номер клиента',client],['Остаток, шт.','12']]});
  let setting=null,duplicate=false;
  const stock=[item('Тестовая коробка','026'),item('Чужая карточка','78')];
  async function query(sql,args=[]) {
    const q=sql.replace(/\s+/gu,' ').trim();
    if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK'||q.includes('FROM telegram_group WHERE singleton FOR UPDATE'))return {rows:[]};
    if(q.includes('SELECT value FROM settings WHERE key=$1'))return {rows:setting===null?[]:[{value:setting}]};
    if(q.includes('JOIN pickup_history_chats h USING(chat_id)'))return {rows:mapping[args[0]]?[mapping[args[0]]]:[]};
    if(q.includes('INSERT INTO settings (key,value)')){setting=args[1];return {rows:[]};}
    if(q.includes('DELETE FROM settings WHERE')){setting=null;return {rows:[]};}
    if(q.includes('SELECT id::text AS id, data::jsonb'))return {rows:duplicate?[{id:a,code:'026'},{id:b,code:'26'}]:[{id:a,code:'026'}]};
    if(q.includes("WHERE key='catalog'"))return {rows:[{value:JSON.stringify({products:stock})}]};
    if(q.includes('FROM pickups p LEFT JOIN LATERAL')){
      assert.equal(args[0],a);
      return {rows:[{number:900,stage:4,loaded:'40',unit:'шт.'}]};
    }
    throw Error('Unexpected mocked query '+q);
  }
  const db={query,connect:async()=>({query,release:()=>{}})};
  const app=express();mountTelegram(app,async()=>db);
  const srv=app.listen(0,'127.0.0.1');await once(srv,'listening');t.after(()=>srv.close());
  const base='http://127.0.0.1:'+srv.address().port+'/api/telegram/ai/';
  async function call(path,body,auth=true) {
    const r=await fetch(base+path,{method:body?'POST':'GET',headers:{...(auth?{Authorization:'Bearer '+secret}:{}),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    return {status:r.status,payload:(r.headers.get('content-type')??'').includes('json')?await r.json():null};
  }
  assert.equal((await call('pilot-selection',null,false)).status,401);
  assert.equal((await call('pilot-select',{chatId:first,enabled:true,senderId:'999'})).status,403);
  assert.deepEqual((await call('pilot-select',{chatId:first,enabled:true,senderId:OWNER})).payload,{ok:true});
  assert.deepEqual((await call('pilot-select',{chatId:second,enabled:true,senderId:OWNER})).payload,{ok:false,reason:'another'});
  assert.deepEqual((await call('pilot',{chatId:second,mode:'stock',scope:b})).payload,{active:false});
  assert.deepEqual((await call('pilot',{chatId:first,mode:'stock',scope:b})).payload,{active:false});
  const mine=(await call('pilot',{chatId:first,mode:'stock',scope:a})).payload;
  assert.deepEqual(mine.items,[{name:'Тестовая коробка',quantity:'12',origin:'catalog'}]);
  assert.equal((await call('pilot',{chatId:first,mode:'pickups',scope:a})).payload.orders[0].number,900);
  duplicate=true;
  assert.deepEqual((await call('pilot',{chatId:first,mode:'stock',scope:a})).payload,{active:false});
  mapping[first]={scope:b,code:'78'};
  assert.deepEqual((await call('pilot',{chatId:first,mode:'state'})).payload,{active:false});
  assert.deepEqual((await call('pilot-selection')).payload,{chatId:null});
  assert.deepEqual((await call('pilot-select',{chatId:second,enabled:true,senderId:OWNER})).payload,{ok:true});
  process.env.TELEGRAM_AI_PILOT_ENABLED='0';
  assert.deepEqual((await call('pilot-selection')).payload,{chatId:null});
});
