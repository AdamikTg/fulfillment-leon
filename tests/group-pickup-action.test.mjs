import {once} from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import express from 'express';
import {createGroupPickupAction,parseGroupPickupAction} from '../telegram/group-pickup-action.mjs';
import {mountTelegram} from '../src/telegram.js';
import {mountPickupSite} from '../src/pickup.js';
import {digest} from '../src/auth.js';
import {OWNER,STAFF} from '../telegram/command.mjs';

test('recognizes explicit group requests without reacting to conversation, negatives or other bots',()=>{
  const question='/ai@FakeBot создай забор для клиента 99001, место назначения Бутово';
  assert.deepEqual(parseGroupPickupAction(question,'FakeBot'),{clientNumber:'99001',address:'Бутово'});
  assert.deepEqual(parseGroupPickupAction('/ai пожалуйста, оформи учебную заявку на забор в Бутово','FakeBot'),{clientNumber:null,address:'Бутово'});
  for(const s of ['Завтра создай забор в Бутово','/ai не создавай забор в Бутово','/ai как создать забор','/ai@OtherBot создай забор в Бутово','/ai создай счет и забор в Бутово']){
    assert.equal(parseGroupPickupAction(s,'FakeBot'),null);
  }
});
test('Telegram test message writes one real numbered request to the same database read by the site and bot',{skip:!process.env.PGLITE_PATH},async()=>{
  const {PGlite}=await import(process.env.PGLITE_PATH);const pg=new PGlite();
  const client='00000000-0000-4000-8000-000000000033';
  const other='00000000-0000-4000-8000-000000000044';
  const token='c'.repeat(64), secret='synthetic-integration-key-not-a-production-secret', password='synthetic-local';
  const prevSecret=process.env.TELEGRAM_INTAKE_SECRET,prevScope=process.env.TELEGRAM_ACTION_TEST_SCOPE;
  process.env.TELEGRAM_INTAKE_SECRET=secret;process.env.TELEGRAM_ACTION_TEST_SCOPE='-456:99001';
  await pg.exec(await readFile(new URL('../postgres/0000_initial.sql',import.meta.url),'utf8'));
  await pg.query("INSERT INTO settings (key,value) VALUES ('password',$1)",[password]);
  await pg.query('INSERT INTO sessions (token,auth_version,expires) VALUES ($1,$2,$3)',[await digest(token),await digest(password),Date.now()+60_000]);
  await pg.query("INSERT INTO clients (id,name,inn,data) VALUES ($1,'Учебный клиент — тест группового ИИ','','{\"code\":\"99001\"}'),($2,'Другой','','{\"code\":\"99002\"}')",[client,other]);
  await pg.query("INSERT INTO telegram_connected_groups (chat_id) VALUES (-456),(-457)");
  await pg.query("INSERT INTO pickup_history_chats (chat_id,connection_id,label,consent,client_id) VALUES (-456,'group:-456','Тест','ready',$1),(-457,'group:-457','Другой','ready',$2)",[client,other]);
  const conn={query:(sql,params)=>typeof sql==='object'?pg.query(sql.text,sql.values):pg.query(sql,params),release(){}};
  const pool={...conn,connect:async()=>conn};
  const app=express();mountTelegram(app,async()=>pool);mountPickupSite(app,async()=>pool);
  const srv=app.listen(0,'127.0.0.1');await once(srv,'listening');
  try{
    const root='http://127.0.0.1:'+srv.address().port;
    const site=async(path,body,authorized=true)=>{
      const r=await fetch(root+'/api/telegram'+path,{method:'POST',headers:{'Content-Type':'application/json',
        ...(authorized?{Authorization:'Bearer '+secret}:{})},body:JSON.stringify(body)});
      if(!r.ok)throw Object.assign(Error('http'),{code:r.status});
      return r.json();
    };
    const manual={chatId:'-456',senderId:OWNER,messageId:'14',clientNumber:'99001',address:'Бутово'};
    await assert.rejects(site('/group-pickup-action',manual,false),{code:401});
    assert.equal((await site('/group-pickup-action',{...manual,chatId:'-457'})).status,'disabled');
    assert.equal((await site('/group-pickup-action',{...manual,clientNumber:'99002'})).status,'wrong_client');
    await assert.rejects(site('/group-pickup-action',{...manual,senderId:'9876543'}),{code:403});
    const messages=[];const now=Date.now();
    const bot=createGroupPickupAction({site,username:'FakeBot',now:()=>now,telegram:async(method,body)=>{
      assert.equal(method,'sendMessage');messages.push(body);
    }});
    const testMessage={chat:{type:'supergroup',id:-456},from:{id:Number(STAFF)},message_id:14,date:Math.floor(now/1000),
      text:'/ai@FakeBot Создай забор для клиента 99001, место назначения Бутово'};
    assert.equal(await bot({message:{...testMessage,forward_origin:{type:'user'}}}),false);
    assert.equal(await bot({message:testMessage}),true);
    assert.match(messages.at(-1).text,/Создал на сайте учебную заявку №1.*№99001.*Бутово/u);
    assert.equal(messages.at(-1).reply_parameters.message_id,14);
    await bot({message:testMessage});
    assert.match(messages.at(-1).text,/уже на сайте: №1/u);
    const list=await fetch(root+'/api/pickups/',{headers:{Cookie:'reestr_session='+token}}).then(r=>r.json());
    assert.equal(list.length,1);assert.equal(Number(list[0].number),1);assert.equal(list[0].stage,0);assert.match(list[0].address,/Бутово/);
    const status=await site('/group-pickups',{chatId:'-456',number:'1'});
    assert.equal(status.linked,true);assert.equal(Number(status.orders[0].number),1);
    const none=await site('/group-pickups',{chatId:'-457',number:'1'});
    assert.equal(none.orders.length,0);
    const check=await pg.query('SELECT phone,telegram_id,delivery FROM pickups');
    assert.deepEqual(check.rows,[{phone:null,telegram_id:null,delivery:null}]);
  }finally{
    await new Promise(r=>srv.close(r));await pg.close();
    if(prevScope===undefined)delete process.env.TELEGRAM_ACTION_TEST_SCOPE;else process.env.TELEGRAM_ACTION_TEST_SCOPE=prevScope;
    if(prevSecret===undefined)delete process.env.TELEGRAM_INTAKE_SECRET;else process.env.TELEGRAM_INTAKE_SECRET=prevSecret;
  }
});
