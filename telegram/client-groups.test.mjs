import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { mountTelegram } from '../src/telegram.js';
import { migrateDatabase,openDatabase } from '../src/database.js';
import { clientHistory,pendingHistory } from '../src/client-history.js';
import { createBot } from './bot.mjs';
import { createChatHistory } from './chat-history.mjs';
import { OWNER } from './command.mjs';

test('PostgreSQL: две клиентские группы, согласие владельца, история без смешивания', {
  skip: !process.env.TELEGRAM_GROUPS_TEST_DATABASE_URL,
},async()=>{
  const url=new URL(process.env.TELEGRAM_GROUPS_TEST_DATABASE_URL);
  assert.match(url.hostname,/^(localhost|127\.0\.0\.1)$/);
  assert.match(url.pathname,/^\/telegram_groups_test_[\w]+$/);
  const pool=openDatabase({DATABASE_URL:url.href});
  process.env.TELEGRAM_INTAKE_SECRET=randomBytes(32).toString('hex');
  let server;
  try {
    await migrateDatabase(pool);
    const ids=['a0000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000002'];
    await pool.query("INSERT INTO clients(id,name,inn,data) VALUES ($1,'Клиент А','1234567890','{}'),($2,'Клиент Б','1234567891','{}')",ids);
    const app=express();
    mountTelegram(app,async()=>pool);
    server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    async function site(path,body) {
      const result=await fetch('http://127.0.0.1:'+server.address().port+'/api/telegram'+path,{
        headers:{Authorization:'Bearer '+process.env.TELEGRAM_INTAKE_SECRET,'Content-Type':'application/json'},
        ...(body&&{method:'POST',body:JSON.stringify(body)}),
      });
      if(!result.ok)throw Object.assign(Error('HTTP '+result.status),{code:result.status});
      return result.json();
    }
    const calls=[];
    const telegram=async(method,body)=>{
      calls.push([method,body]);
      return method==='sendMessage'?{message_id:calls.length}:true;
    };
    const history=createChatHistory({telegram,site});
    const bot=createBot({telegram,site,history,username:'testbot',stats:{read:()=>0,error:()=>{}}});
    const work=-101,groupA=-1001234567890,groupB=-1001234567891,unknown=-1001234567892;
    const chat=(id,title='Клиентская')=>({id,title,type:'supergroup'});
    const now=Math.floor(Date.now()/1000);
    const join=(id,from=OWNER,old='left',status='member',title)=>bot.handle({my_chat_member:{
      chat:chat(id,title),from:{id:Number(from)},date:now,old_chat_member:{status:old},new_chat_member:{status},
    }});
    const msg=(id,text,num=77,from='765')=>bot.handle({message:{
      chat:chat(id),from:{id:Number(from)},text,message_id:num,date:now,
    }});
    const click=(data,from=OWNER)=>bot.handle({callback_query:{
      id:'test',data,from:{id:Number(from)},message:{chat:{type:'private',id:Number(from)}},
    }});
    await join(work);
    await join(groupA,OWNER,'left','member','Клиент А');
    await join(groupB,OWNER,'left','member','Клиент Б');
    await join(unknown,'765');
    assert.equal((await site('/status')).chat_id,String(work));
    assert.equal((await site('/status')).connected,3);
    await bot.handle({message:{chat:{id:Number(OWNER),type:'private'},from:{id:Number(OWNER)},text:'/admin'}});
    assert.match(calls.at(-1)[1].text,/Подключено групп: 3/);
    assert.deepEqual(calls.filter(([op])=>op==='leaveChat').map(([,b])=>b.chat_id),[unknown]);
    assert.equal(calls.filter(([op,b])=>op==='sendMessage' && b.chat_id<0).length,0);
    assert.equal(calls.filter(([,b])=>b.text?.includes('Это группа вашего клиента?')).length,0);
    await click('hist:menu:'+OWNER);
    assert.ok(calls.at(-1)[1].reply_markup.inline_keyboard.flat().some(b=>b.callback_data==='hist:chat:'+groupA));
    await join(groupA,OWNER,'member','administrator');
    await msg(groupA,'Забрали 3 коробки футболок');
    await msg(groupA,'/zabor');
    assert.match(calls.at(-1)[1].text,/Статус недоступен/);
    await click('hist:clienty:'+groupA,'765');
    assert.equal((await site('/history/status',{chat:String(groupA),senderId:OWNER})).consent,'asked');
    assert.equal((await pendingHistory(pool,0)).entries.length,0);
    await click('hist:clienty:'+groupA);
    assert.ok(calls.some(([,b])=>b.reply_markup?.inline_keyboard?.flat().some(x=>x.callback_data==='hist:pick:'+groupA+':'+ids[0])));
    await click('hist:pick:'+groupA+':'+ids[0]);
    await click('hist:loady:'+groupA);
    await click('hist:clienty:'+groupB);
    await click('hist:pick:'+groupB+':'+ids[1]);
    await click('hist:loady:'+groupB);
    assert.equal(calls.filter(([,b])=>b.text?.startsWith('Бот подключён')).length,2);
    await msg(groupA,'Забрали 3 коробки футболок');
    await msg(groupA,'Забрали 3 коробки футболок');
    await msg(groupB,'Приняли 9 коробок кружек');
    await msg(groupA,'Спасибо за помощь',78);
    await msg(groupA,'/schet Клиент А; упаковка; 2; 20',79,OWNER);
    await msg(work,'/schet Клиент А; упаковка; 2; 20',79,OWNER);
    const orderA='c0000000-0000-4000-8000-000000000033';
    const orderB='d0000000-0000-4000-8000-000000000034';
    await pool.query(`
      INSERT INTO pickups (id,client_id,client_name,number,submitted,collected,quantity,unit,address,phone)
      VALUES ($1,$2,'Клиент А',503,now(),now(),12,'кор.','Не публиковать','0999'),($3,$4,'Клиент Б',504,now(),now(),9,'шт.','Другой адрес','0888')`,
      [orderA,ids[0],orderB,ids[1]]);
    await pool.query(`INSERT INTO pickup_stages(pickup_id,stage,data)
      VALUES ($1,2,'{"quantity":"10"}'),($1,3,'{"work":"Внутренние работы"}'),
        ($1,4,'{"destination":"Склад Х","loadedQuantity":"8.50"}')`,[orderA]);
    await msg(groupA,'/zabor 503');
    assert.match(calls.at(-1)[1].text,/№503 · Отгрузили\nЗабрали: 12 кор\.\nПриняли: 10 кор\.\nЗагрузили: 8,5 кор\./);
    assert.doesNotMatch(calls.at(-1)[1].text,/0888|0999|Склад Х|Внутренние работы|504/);
    await msg(groupA,'/zabor 504');
    assert.match(calls.at(-1)[1].text,/Заявка не найдена в этой группе/);
    await msg(groupB,'/zabor');
    assert.match(calls.at(-1)[1].text,/№504 · Забрали\nЗабрали: 9 шт/);
    await join(groupB,OWNER,'administrator','left');
    assert.equal((await site('/status')).connected,2);
    const before=calls.length;
    await msg(groupB,'/zabor 504');
    await msg(groupB,'Приняли 11 коробок кружек',78);
    assert.equal(calls.length,before);
    const a=await clientHistory(pool,ids[0]);
    const b=await clientHistory(pool,ids[1]);
    assert.deepEqual(a.entries.filter(x=>x.evidence).map(x=>[x.evidence.kind,x.quantity]),[['pickup','3']]);
    assert.deepEqual(b.entries.filter(x=>x.evidence).map(x=>[x.evidence.kind,x.quantity]),[['receipt','9']]);
    assert.deepEqual((await pool.query('SELECT chat_id FROM telegram_requests')).rows.sort((a,b)=>a.chat_id.localeCompare(b.chat_id)),[{chat_id:String(groupA)},{chat_id:String(work)}].sort((a,b)=>a.chat_id.localeCompare(b.chat_id)));
    assert.equal(calls.filter(([op])=>op==='leaveChat').length,1);
  }finally{
    await new Promise(resolve=>server?server.close(resolve):resolve());
    await pool.end();
  }
});
