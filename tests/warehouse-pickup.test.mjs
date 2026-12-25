import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {postPickupReceipt} from '../src/warehouse-pickup.js';

test('actual pickup rows post one stock receipt, reject unconfirmed, stale, unknown and duplicate client quantities',{skip:!process.env.PGLITE_PATH},async()=>{
const {PGlite}=await import(process.env.PGLITE_PATH),pg=new PGlite();await pg.exec(await readFile(new URL('../postgres/0000_initial.sql',import.meta.url),'utf8'));
const conn={query:(sql,args)=>pg.query(sql,args),release(){}},pool={...conn,connect:async()=>conn};const client=crypto.randomUUID(),id=crypto.randomUUID(),other=crypto.randomUUID();
const items=[{name:'Учебные пакеты',unit:'шт.',ordered:'10',received:'8',price:null},{name:'Учебные коробки',unit:'шт.',ordered:'5',received:'3',price:null}];
const product=(name,client,stock)=>({name,sku:'',unit:'шт.',extra:[['Номер клиента',client],...(stock===null?[]:[['Остаток, шт.',String(stock)]])]});
async function catalog(stock){const products=[product(items[0].name,'99001',10),product(items[1].name,'99001',stock),product(items[0].name,'99002',200)];await pg.query("INSERT INTO settings (key,value) VALUES ('catalog',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[JSON.stringify({version:crypto.randomUUID(),products})]);}
const balances=async()=>JSON.parse((await pg.query("SELECT value FROM settings WHERE key='catalog'")).rows[0].value).products.map(p=>p.extra.find(x=>x[0]==='Остаток, шт.')?.[1]??null);
try{await catalog(null);await pg.query("INSERT INTO clients(id,name,inn,data) VALUES ($1,'Учебный клиент','',$2),($3,'Другой учебный клиент','',$4)",[client,JSON.stringify({code:'99001'}),other,JSON.stringify({code:'99002'})]);
await pg.query('INSERT INTO pickups(id,client_id,client_name,number,submitted,collected,line_items,line_items_revision,waybill_version,line_items_waybill_version) VALUES ($1,$2,$3,990001,now(),now(),$4,2,1,1)',[id,client,'Учебный клиент',JSON.stringify(items)]);
assert.equal((await postPickupReceipt(pool,id,2,1,'staff')).status,409);
await pg.query('INSERT INTO pickup_stages(pickup_id,stage,data) VALUES($1,2,$2)',[id,JSON.stringify({quantity:'11'})]);
assert.equal((await postPickupReceipt(pool,id,1,1,'staff')).status,409);assert.equal((await postPickupReceipt(pool,id,2,1,'staff')).status,422);assert.deepEqual(await balances(),['10',null,'200']);assert.equal((await pg.query('SELECT count(*)::int AS n FROM warehouse_movements')).rows[0].n,0);
await catalog(5);const result=await postPickupReceipt(pool,id,2,1,'staff');assert.equal(result.status,201);assert.equal(result.positions,2);assert.deepEqual(await balances(),['18','8','200']);assert.equal((await postPickupReceipt(pool,id,2,1,'staff')).replayed,true);assert.deepEqual(await balances(),['18','8','200']);assert.equal((await pg.query('SELECT count(*)::int AS n FROM warehouse_movements')).rows[0].n,2);
await pg.query('UPDATE pickups SET line_items_revision=3 WHERE id=$1',[id]);assert.equal((await postPickupReceipt(pool,id,3,1,'staff')).replayed,true);
}finally{await pg.close();}
});
