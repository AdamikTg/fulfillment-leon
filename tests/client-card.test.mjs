import {once} from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import express from 'express';
import {digest} from '../src/auth.js';
import {mountPickupSite} from '../src/pickup.js';
import {renderClientCard} from '../web/client-card.js';

const c='00000000-0000-4000-8000-000000000001', other='00000000-0000-4000-8000-000000000002';
const p='00000000-0000-4000-8000-000000000010', done='00000000-0000-4000-8000-000000000011';
const when='2026-12-19T13:00:00Z';
const escaped=v=>String(v??'').replace(/[<>"&']/g,c=>'&#'+c.charCodeAt(0)+';');

test('client card renders the four stages, links, exact fields and escapes records',()=>{
  const text=renderClientCard({pickup:{id:p,number:4,submitted:when,collected:when,quantity:'100',unit:'шт.',collected_comment:'У ворот склада',stage:4,stages:[
    {stage:2,confirmed:when,data:{quantity:'99',reason:'Одной не было'}},
    {stage:3,confirmed:when,data:{work:'<img onerror=alert(1)> Упаковали'}},
    {stage:4,confirmed:when,data:{destination:'Склад',loadedQuantity:'98',tracking:'ABC',comment:'Водитель уехал'}}
  ]},waybill:{id:done,number:5,file_name:'Накладная.pdf'},documents:[{id:c,number:'001',type:'invoice',date:'2026-12-19',total:'100'}],next:null},{escape:escaped});
  for(const item of ['Процесс забора','99 шт.','Одной не было','У ворот склада','98 шт.','Трек-номер','ABC','Водитель уехал',
    'накладную из другой заявки'.toLowerCase(),'/api/pdf/'+c,'/api/pickups/'+done+'/file']){
    assert.ok(text.toLowerCase().includes(item.toLowerCase()),item);
  }
  assert.equal((text.match(/aria-current="step"/g)??[]).length,1);
  assert.equal((text.match(/class="client-stage-arrow"/g)??[]).length,3);
  assert.ok(!text.includes("Упаковали"));
  assert.ok(!text.includes('<img onerror='));
});

test('authenticated client-card API uses real PostgreSQL semantics and keeps other client records out',{skip:!process.env.PGLITE_PATH},async t=>{
  const {PGlite}=await import(process.env.PGLITE_PATH);
  const pg=new PGlite();
  const auth='test-card-auth';
  const token='a'.repeat(64);
  try{
    await pg.exec(await readFile(new URL('../postgres/0000_initial.sql',import.meta.url),'utf8'));
    await pg.query('INSERT INTO settings (key,value) VALUES ($1,$2)',['password',auth]);
    await pg.query('INSERT INTO sessions (token,auth_version,expires) VALUES ($1,$2,$3)',[await digest(token),await digest(auth),Date.now()+60_000]);
    await pg.query("INSERT INTO clients (id,name,inn,data) VALUES ($1,'Учебный клиент','','{}'),($2,'Другой','','{}')",[c,other]);
    await pg.query(`INSERT INTO pickups (id,client_id,client_name,number,submitted,address,collected,quantity,unit,collected_comment,file_name,attachment) VALUES
      ($1,$3,'Учебный клиент',1,now(),'Ворота 2',now(),100,'шт.','Проверили',NULL,NULL),
      ($2,$3,'Учебный клиент',2,now(),NULL,now(),3,'шт.',NULL,'Файл.pdf',decode('1234','hex'))`,[p,done,c]);
    await pg.query(`INSERT INTO pickup_stages (pickup_id,stage,data)
      VALUES ($1,2,'{"quantity":"92","reason":"Проверили"}'),($2,4,'{"destination":"Склад","loadedQuantity":"2"}')`,[p,done]);
    for(const [id,name,client,num] of [[p,'Старое имя',c,'001'],[done,'Учебный клиент',null,'002'],[other,'Учебный клиент',other,'003']]){
      await pg.query(`INSERT INTO documents (id,type,number,number_key,date,client,total,pdf,request_key,client_id)
        VALUES ($1,'invoice',$4,$4,'2026-12-19',$2,'100',decode('1234','hex'),$1,$3)`,[id,name,client,num]);
    }
    await pg.query("INSERT INTO pickup_stages (pickup_id,stage,data,delivery) VALUES ($1,3,'{\"work\":\"Legacy notes\"}',NULL)",[p]);
    const app=express();
    const conn={query:async(sql,params)=>typeof sql==='object'?pg.query(sql.text,sql.values):pg.query(sql,params),release(){}};
    mountPickupSite(app,async()=>({...conn,connect:async()=>conn}));
    const srv=app.listen(0,'127.0.0.1');await once(srv,'listening');
    try{
      const url='http://127.0.0.1:'+srv.address().port+'/api/pickups/clients/'+c+'/card';
      assert.equal((await fetch(url)).status,401);
      const opts={headers:{Cookie:'reestr_session='+token}};
      const resp=await fetch(url,opts);
      assert.equal(resp.status,200,await resp.clone().text());
      const card=await resp.json();
      assert.equal(card.pickup.id,p);
      assert.equal(card.waybill.id,done);
      assert.equal(card.pickup.stages[0].data.quantity,'92');
      assert.deepEqual(card.documents.map(x=>[x.number,x.legacy]).sort(),[['001',false],['002',true]]);
      await pg.query("UPDATE clients SET name='Учебный клиент' WHERE id=$1",[other]);
      const ambiguous=await fetch(url,opts).then(x=>x.json());
      assert.deepEqual(ambiguous.documents.map(x=>x.number),['001']);
      assert.equal(ambiguous.pickup.stage,2);
      assert.equal(ambiguous.pickup.stages.length,1);
      const at=url.split('/clients')[0]+'/'+p+'/stage';
      const stage=body=>fetch(at,{method:'POST',headers:{...opts.headers,'Content-Type':'application/json'},body:JSON.stringify(body)});
      assert.equal((await stage({stage:3,work:'Не записывается'})).status,422);
      assert.equal((await stage({stage:4,destination:'Учебный склад'})).status,200);
      assert.equal((await stage({stage:4,destination:'Повтор'})).status,409);
      const old=await pg.query('SELECT data FROM pickup_stages WHERE pickup_id=$1 AND stage=3',[p]);
      assert.equal(old.rows[0].data.work,'Legacy notes');
    }finally{await new Promise(r=>srv.close(r));}
  }finally{await pg.close();}
});
