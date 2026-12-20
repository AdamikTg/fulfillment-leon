import {once} from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import express from 'express';
import {OWNER} from '../telegram/command.mjs';
import {historyRouter} from '../src/chat-history.js';
import {createChatHistory} from '../telegram/chat-history.mjs';

test('one group selection and one numeric reply binds without other confirmation messages',async()=>{
  const sends=[];const routes=[];
  const h=createChatHistory({telegram:async(method,body)=>{
    if(method==='sendMessage'){sends.push(body);return {message_id:100};}
  },site:async(route,body)=>{
    routes.push([route,body]);
    if(route==='/history/status')return {chat_id:'-456',connection_id:'group:-456',consent:'asked',label:'Пример'};
    if(route==='/history/bind-number')return {status:'bound',number:'99001',name:'Учебный'};
    throw Error(route);
  }});
  const owner={id:Number(OWNER)};const privateChat={id:Number(OWNER),type:'private'};
  await h({callback_query:{id:'3',data:'hist:chat:-456',from:owner,message:{chat:privateChat}}});
  assert.match(sends.at(-1).text,/Ответьте внутренним номером/);
  const post={message:{from:owner,chat:privateChat,text:'99001',reply_to_message:{message_id:100}}};
  await h(post);
  assert.match(sends.at(-1).text,/подключена к клиенту №99001/);
  assert.deepEqual(routes.map(x=>x[0]),['/history/status','/history/bind-number']);
});

test('server binds one exact numeric match only and protects existing binding',{skip:!process.env.PGLITE_PATH},async()=>{
  const {PGlite}=await import(process.env.PGLITE_PATH);const pg=new PGlite();
  const fake='00000000-0000-4000-8000-000000000033',also='00000000-0000-4000-8000-000000000044';
  await pg.exec(await readFile(new URL('../postgres/0000_initial.sql',import.meta.url),'utf8'));
  await pg.query("INSERT INTO telegram_connected_groups (chat_id) VALUES (-456),(-457)");
  await pg.query("INSERT INTO pickup_history_chats (chat_id,connection_id,label,consent) VALUES (-456,'group:-456','Тест','asked'),(-457,'group:-457','Тест 2','asked')");
  await pg.query("INSERT INTO clients (id,name,inn,data) VALUES ($1,'Учебный','','{\"code\":\"99001\"}'),($2,'Другой','','{\"code\":\"99002\"}')",[fake,also]);
  const db={query:(s,v)=>pg.query(s,v),connect:async()=>({query:(s,v)=>pg.query(s,v),release(){}})};
  const app=express();app.use(historyRouter(async()=>db));
  const srv=app.listen(0,'127.0.0.1');await once(srv,'listening');
  try{
    const post=(number,chat='-456',senderId=OWNER)=>fetch('http://127.0.0.1:'+srv.address().port+'/bind-number',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({number,chat,senderId})
    });
    assert.equal((await post('99001','-456','2020')).status,403);
    assert.equal((await post('99001','456')).status,422);
    assert.equal((await post('9900').then(r=>r.json())).status,'not_found');
    assert.equal((await post('099001').then(r=>r.json())).status,'bound');
    assert.equal((await post('99002').then(r=>r.json())).status,'already_bound');
    assert.equal((await post('99001').then(r=>r.json())).status,'ready');
    await pg.query("UPDATE clients SET data='{\"code\":\"99001\"}' WHERE id=$1",[also]);
    assert.equal((await post('99001','-457').then(r=>r.json())).status,'ambiguous');
    const {rows}=await pg.query('SELECT chat_id,client_id,consent FROM pickup_history_chats ORDER BY chat_id DESC');
    assert.deepEqual(rows,[{chat_id:-456,client_id:fake,consent:'ready'},{chat_id:-457,client_id:null,consent:'asked'}]);
  }finally{await new Promise(r=>srv.close(r));await pg.close();}
});
