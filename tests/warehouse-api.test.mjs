import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {makeHash} from '../src/auth.js';
import worker from '../dist/server/index.js';
import {answerClosedGroup} from '../src/telegram-group-context.js';
import {CONTEXT_PILOT_CHAT as chat} from '../telegram/group-context.mjs';

test('real built worker auth, stock API, catalog API, movement history and scoped group prompt',async()=>{
const raw=new DatabaseSync(':memory:');raw.exec('PRAGMA foreign_keys=ON');for(const file of (await readdir(new URL('../drizzle/',import.meta.url))).filter(x=>x.endsWith('.sql')).sort())raw.exec(await readFile(new URL('../drizzle/'+file,import.meta.url),'utf8'));
const wrap=(sql,values=[])=>({bind:(...args)=>wrap(sql,args),first:key=>{const r=raw.prepare(sql).get(...values);return key?r?.[key]??null:r??null;},all:()=>({results:raw.prepare(sql).all(...values)}),run:()=>({meta:{changes:Number(raw.prepare(sql).run(...values).changes)}})});
const env={DB:{prepare:wrap,batch:async stmts=>{raw.exec('BEGIN');try{const result=stmts.map(s=>s.run());raw.exec('COMMIT');return result;}catch(e){raw.exec('ROLLBACK');throw e;}}},STAFF_PASSWORD_HASH:await makeHash('demo-employee-123'),MANAGEMENT_PASSWORD_HASH:await makeHash('demo-manager-123')};
const request=(path,method='GET',body,cookie)=>worker.fetch(new Request('https://warehouse.test'+path,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(method==='GET'?{}:{'Content-Type':'application/json'})},...(method==='GET'?{}:{body:JSON.stringify(body??{})})}),env);
const getCookie=async password=>{const r=await request('/api/login','POST',{password});assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0];};
try{
assert.equal((await request('/api/warehouse')).status,401);const manager=await getCookie('demo-manager-123'),staff=await getCookie('demo-employee-123');
const products=[{name:'Учебные пакеты',sku:'PK',unit:'шт.',extra:[['Номер клиента','99001'],['Остаток, шт.','12']]},{name:'Чужая карточка',sku:'OTHER',unit:'шт.',extra:[['Номер клиента','99002'],['Остаток, шт.','87']]}];
let r=await request('/api/catalog','PUT',{version:null,products},manager);assert.equal(r.status,200);const version=(await r.json()).version;
assert.equal((await request('/api/warehouse/suppliers','POST',{name:'Учебный поставщик'},staff)).status,403);
r=await request('/api/warehouse/suppliers','POST',{name:'Учебный поставщик'},manager);assert.equal(r.status,201);const supplierId=(await r.json()).id;
const body={id:crypto.randomUUID(),version,index:0,kind:'receipt',quantity:'3',reason:'Тестовая накладная',supplierId};r=await request('/api/warehouse','POST',body,staff);assert.equal(r.status,201);assert.equal((await r.json()).movement.after,15);
r=await request('/api/catalog','GET',null,staff);const current=await r.json();assert.equal(current.products[0].extra.find(x=>x[0]==='Остаток, шт.')[1],'15');
r=await request('/api/warehouse','GET',null,staff);const state=await r.json();assert.equal(state.products[0].stock,15);assert.equal(state.movements.length,3);assert.equal((await request('/api/warehouse','POST',{...body,id:crypto.randomUUID(),version:state.version,kind:'inventory',quantity:'0',supplierId:null},staff)).status,403);
r=await request('/api/assistant/ask','POST',{question:'Покажи движения клиента 99001'},staff);assert.equal(r.status,200);const reply=await r.json();assert.match(reply.message,/12 → 15/);assert.doesNotMatch(reply.message,/Чужая карточка|87/);
const scope=crypto.randomUUID(),binding={code:'99001',scope,since:Date.now()-10000},selection={...binding,chatId:chat};let observed;
const group=await answerClosedGroup({db:{query:async(sql,params)=>({rows:raw.prepare(sql.replace(/\$\d+/g,'?')).all(...(params??[]))})},selection,binding,env:{CLODEX_API_KEY:'synthetic'},body:{chatId:chat,scope,question:'Какие движения и остатки?'},ask:async input=>{observed=JSON.parse(input.text);return 'Учебные пакеты: 15 шт.';}});
assert.equal(group.status,200);assert.equal(observed.siteStock.items[0].stock,'15');assert.equal(observed.siteMovements[0].after,'15');assert.doesNotMatch(JSON.stringify(observed),/Чужая карточка|OTHER|87/);
}finally{raw.close();}
});
