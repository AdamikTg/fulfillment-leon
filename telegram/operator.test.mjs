import assert from 'node:assert/strict';
import { randomBytes,randomUUID } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { createChatHistory } from './chat-history.mjs';
import { createOperator } from './operator.mjs';
import { desktopHistory,summarizeHistory } from './history-import.mjs';
import { OWNER } from './command.mjs';
import { migrateDatabase,openDatabase } from '../src/database.js';
import { digest,makeHash } from '../src/auth.js';
import { mountPickupSite } from '../src/pickup.js';
import { mountTelegram } from '../src/telegram.js';

const other='10101', approver='10201', peer='10301';
const msg=(id,text,date=1704067200)=>({id,type:'message',from_id:'user'+OWNER,date_unixtime:String(date),text});
const example={id:Number(peer),type:'personal_chat',messages:[
  msg(1,'Начальный остаток: Кабель — 5 шт.'),
  msg(2,'Завтра заберём 100 штук кабеля'),
  msg(3,'Забрали: Кабель — 20 шт.'),
  msg(4,'Приняли на склад: Кабель — 18 шт.'),
  msg(5,'По заявке №1 отгрузили: Кабель — 4 шт.'),
  msg(6,[{type:'bold',text:'Отгрузили:'},' Кабель — 1 шт.']),
]};

test('JSON одного чата, забор не увеличивает остаток, планы не считаются',()=>{
  const parsed=desktopHistory(example,peer,OWNER);
  assert.deepEqual(parsed.messages.map(m=>m.id),['1','2','3','4','5','6']);
  assert.throws(()=>desktopHistory(example,other,OWNER),/выбранного/);
  assert.throws(()=>desktopHistory({chats:{list:[example]}},peer,OWNER),/выбранного/);
  const rows=parsed.messages.map(({id,entries})=>({message_id:id,entries}));
  const report=summarizeHistory(rows,false);
  assert.match(report.summary,/Кабель — 18 шт\./);
  assert.match(report.lines.at(-1),/Сообщение №6: «Отгрузили: Кабель — 1 шт.»/);
  assert.doesNotMatch(summarizeHistory(rows,true).summary,/Кабель — 18 шт\./);
});

test('рабочий доступ и импорт двух отказов, старого JSON и дублей', {
  skip:!process.env.OPERATOR_TEST_DATABASE_URL,
},async()=>{
  const url = new URL(process.env.OPERATOR_TEST_DATABASE_URL);
  assert.match(url.hostname,/^(localhost|127\.0\.0\.1)$/);
  assert.match(url.pathname,/^\/operator_test_[\w]+$/);
  const pool=openDatabase({DATABASE_URL:url.href});
  process.env.TELEGRAM_INTAKE_SECRET=randomBytes(32).toString('hex');
  process.env.PICKUP_BOT_USERNAME='PickupTestBot';
  const app=express();
  mountTelegram(app,async()=>pool);
  mountPickupSite(app,async()=>pool);
  let server;
  try {
    await migrateDatabase(pool);
    process.env.STAFF_PASSWORD_HASH=await makeHash('fictional-staff-password');
    process.env.MANAGEMENT_PASSWORD_HASH=await makeHash('fictional-management-password');
    const cookie=randomBytes(32).toString('hex');
    const version=await digest('role:staff:'+process.env.STAFF_PASSWORD_HASH);
    await pool.query('INSERT INTO sessions (token,auth_version,expires,role) VALUES ($1,$2,$3,$4)',
      [await digest(cookie),version,Math.floor(Date.now()/1000)+3600,'staff']);
    const client=randomUUID();
    await pool.query("INSERT INTO clients (id,name,inn,data) VALUES ($1,'Учебный клиент','0000000000','{}'),($2,'Учебный клиент','1111111111','{}')",[client,randomUUID()]);
    await pool.query('INSERT INTO pickup_links VALUES ($1,$2)',[peer,client]);
    const pickup=randomUUID();
    await pool.query("INSERT INTO pickups (id,number,submitted,address,phone,client_id,client_name,telegram_id) VALUES ($1,1,now(),'Учебный склад','+70000000000',$2,'Учебный клиент',$3)",[pickup,client,peer]);
    server=await new Promise(resolve=>{const srv=app.listen(0,'127.0.0.1',()=>resolve(srv));});
    const origin='http://127.0.0.1:'+server.address().port;
    const site=async(path,data)=>{
      const response=await fetch(origin+'/api/telegram'+path,{
        method:'POST',headers:{Authorization:'Bearer '+process.env.TELEGRAM_INTAKE_SECRET,'Content-Type':'application/json'},
        body:JSON.stringify(data),
      });
      if(!response.ok)throw Object.assign(Error('http'),{code:response.status});
      return response.json();
    };
    const calls=[];
    let next=1;
    const telegram=async(method,body)=>{
      if(method==='getBusinessConnection') return {is_enabled:true,user:{id:Number(body.business_connection_id==='owner' ? OWNER : other)}};
      calls.push({method,...body});
      return {message_id:next++};
    };
    const bot=createOperator({telegram,site,username:'PickupTestBot'});
    const history=createChatHistory({telegram,site,download:async()=>Buffer.from(JSON.stringify(example)).toString('base64')});
    const privateChat=id=>({id:Number(id),type:'private'});
    const user=(id,username)=>({id:Number(id),username});
    const text=(id,value,username)=>({message:{chat:privateChat(id),from:user(id,username),text:value}});
    const press=(id,data)=>({callback_query:{id:'q',from:user(id),message:{chat:privateChat(id)},data}});
    const hit=(id,message_id=4,connection='owner',text='Приняли на склад: Кабель — 18 шт.')=>({business_message:{chat:{...privateChat(id),first_name:'Учебный клиент'},from:user(id),
      business_connection_id:connection,message_id,date:1704067200,text}});
    const last=()=>calls.filter(x=>x.method==='sendMessage').at(-1);
    const host=(path,id,body={})=>site('/operator'+path,{...body,senderId:id});
    assert.equal(await bot(text(approver,'/admin','LeonPacha01')),false);
    await assert.rejects(host('/grant',approver),{code:403});
    const {invite}=await host('/grant',OWNER);
    await assert.rejects(host('/claim',other,{username:'Other',invite}),{code:403});
    await bot(text(approver,'/start w_'+invite,'LeonPacha01'));
    assert.equal((await host('/access',approver)).allowed,false);
    await bot(press(OWNER,'work:approve:'+approver));
    assert.equal((await host('/access',approver)).allowed,true);
    assert.equal((await host('/access',other)).allowed,false);
    await bot(press(approver,'work:open:'+pickup));
    assert.match(last().text,/№1[\s\S]+Принята/);
    await bot(press(approver,'work:step:0:'+pickup));
    await host('/'+pickup+'/collect',OWNER,{quantity:'20',unit:'коробок'});
    await bot({message:{...text(approver,'19 коробок').message,reply_to_message:{message_id:next-1}}});
    assert.match(last().text,/Забрали 20 коробок/);
    const employee='10601';
    await assert.rejects(host('/login',employee,{password:'fictional-management-password'}),{code:401});
    await bot(press(employee,'work:login'));
    await bot({message:{...text(employee,'fictional-staff-password').message,message_id:500,reply_to_message:{message_id:next-1}}});
    assert.equal((await host('/access',employee)).employee,true);
    assert.ok(calls.some(call=>call.method==='deleteMessage'&&call.message_id===500));
    assert.equal(last().reply_markup.inline_keyboard.flat().some(button=>button.callback_data==='work:invite'),false);
    await assert.rejects(host('/invite',employee,{clientId:client}),{code:403});
    await bot(press(employee,'work:update'));
    await bot({message:{...text(employee,'0000000000').message,reply_to_message:{message_id:next-1}}});
    await bot(press(employee,'work:client:'+client));
    assert.match(last().text,/Выберите активную заявку/);
    await bot(press(employee,'work:step:1:'+pickup));
    await bot({message:{...text(employee,'18; Внутренняя сверка').message,reply_to_message:{message_id:next-1}}});
    assert.equal((await host('/detail',approver,{id:pickup})).order.stage,2);
    await assert.rejects(site('/history/status',{senderId:approver,chat:peer}),{code:403});

    await history(hit(other,1,'owner','Привет! Как дела?'));
    await history(hit(other,2,'owner','Завтра заберём 20 коробок'));
    await history(hit(other,1,'nonowner'));
    assert.equal((await pool.query('SELECT chat_id FROM pickup_history_chats')).rowCount,0);
    await history(hit(other));
    assert.equal(last().chat_id,OWNER);
    await history(press(approver,'hist:clienty:'+other));
    await history(press(OWNER,'hist:clientn:'+other));
    const afterNo=calls.length;
    await history(hit(other,2));
    assert.equal(calls.length,afterNo);
    const second='10401';
    await history(hit(second));
    await history(press(OWNER,'hist:clienty:'+second));
    assert.equal(last().reply_markup.inline_keyboard.filter(buttons=>buttons[0].callback_data.includes(':pick:')).length,1);
    const unlinked=(await pool.query("SELECT id FROM clients WHERE inn='1111111111'")).rows[0].id;
    await history(press(OWNER,'hist:pick:'+second+':'+unlinked));
    await history(press(OWNER,'hist:loadn:'+second));
    assert.equal((await pool.query('SELECT * FROM pickup_history_evidence')).rowCount,0);
    await history(hit(peer));
    await history(press(OWNER,'hist:clienty:'+peer));
    await history(press(OWNER,'hist:pick:'+peer+':'+client));
    await history(press(OWNER,'hist:loady:'+peer));
    const document={message:{chat:privateChat(OWNER),from:user(OWNER),reply_to_message:{message_id:next-1},
      document:{file_id:'made-up-file',file_name:'result.json',file_size:200}}};
    await history(document);
    assert.equal((await pool.query('SELECT * FROM pickup_history_evidence')).rowCount,6);
    await history(document);
    assert.equal((await pool.query('SELECT * FROM pickup_history_evidence')).rowCount,6);
    const systemAndChat=await host('/client-history',employee,{clientId:client});
    const website=await fetch(origin+'/api/pickups/clients/'+client+'/history',{headers:{Cookie:'reestr_session='+cookie}});
    assert.equal(website.status,200);
    assert.deepEqual(await website.json(),systemAndChat);
    assert.equal(systemAndChat.entries.filter(entry=>entry.source==='chat'&&entry.evidence.kind==='shipment'&&entry.evidence.number==='1'&&entry.number===null).length,1);
    const pending=systemAndChat.entries.find(entry=>entry.evidence?.kind==='planned');
    assert.equal(pending.number,null);
    assert.equal(pending.quantity,'100');
    assert.equal((await host('/detail',employee,{id:pickup})).order.stage,2);
    const denied=await fetch(origin+'/api/pickups/review',{headers:{Cookie:'reestr_session='+cookie}});
    assert.equal(denied.status,403);
    const managerCookie=randomBytes(32).toString('hex');
    await pool.query('INSERT INTO sessions (token,auth_version,expires,role) VALUES ($1,$2,$3,$4)',
      [await digest(managerCookie),await digest('role:management:'+process.env.MANAGEMENT_PASSWORD_HASH),Math.floor(Date.now()/1000)+3600,'management']);
    const managerHeaders={Cookie:'reestr_session='+managerCookie,'Content-Type':'application/json'};
    const queue=await fetch(origin+'/api/pickups/review',{headers:managerHeaders});
    assert.equal(queue.status,200);
    assert.ok((await queue.json()).entries.some(entry=>entry.key===pending.key));
    const review=await fetch(origin+'/api/pickups/review',{method:'POST',headers:managerHeaders,
      body:JSON.stringify({chat:peer,message:'5',position:0,number:'1'})});
    assert.equal(review.status,200);
    assert.equal((await host('/detail',employee,{id:pickup})).order.stage,2);
    await history(press(OWNER,'hist:bind:'+peer+':6:0'));
    assert.ok(last().reply_markup.inline_keyboard.flat().some(button=>button.callback_data==='hist:put:'+peer+':6:0:1'));
    await history(press(OWNER,'hist:put:'+peer+':6:0:1'));
    await assert.rejects(site('/history/link-record',{senderId:OWNER,chat:peer,message:'6',position:0,number:'1'}),{code:409});
    const linked=await host('/client-history',employee,{clientId:client});
    assert.equal(linked.entries.filter(entry=>entry.source==='chat'&&entry.evidence.kind==='shipment'&&entry.number==='1').length,2);
    assert.equal(systemAndChat.entries.find(entry=>entry.stage===2).comment,'Внутренняя сверка');
    await bot(press(employee,'work:history:'+client));
    assert.match(last().text,/Внутренняя сверка/);
    assert.match(last().text,/Из старой переписки/);
    const customer=await site('/pickups/detail',{telegramId:peer,id:pickup});
    assert.doesNotMatch(JSON.stringify(customer),/Внутренняя сверка|Из старой переписки/);
    await assert.rejects(site('/pickups/detail',{telegramId:other,id:pickup}),{code:403});
    const stageUpdate=await fetch(origin+'/api/pickups/'+pickup+'/stage',{method:'POST',headers:managerHeaders,
      body:JSON.stringify({stage:3,work:'Учебная маркировка'})});
    assert.equal(stageUpdate.status,422);
    await bot(press(employee,'work:open:'+pickup));
    assert.match(last().text,/Приняли на склад/);
    assert.ok(last().reply_markup.inline_keyboard.flat().some(row=>/Подтвердить отгрузку/.test(row.text)));
    const refreshed=await fetch(origin+'/api/pickups/clients/'+client+'/history',{headers:managerHeaders});
    assert.ok(!(await refreshed.json()).entries.some(entry=>entry.stage===3));
    await bot(press(employee,'work:logout'));
    assert.equal((await host('/access',employee)).allowed,false);
    assert.ok(calls.filter(x=>x.method==='sendMessage').every(x=>!x.business_connection_id));
    assert.ok(calls.some(x=>x.text?.includes('Новых сообщений с подтверждениями: 0.')));
    assert.equal((await pool.query('SELECT number FROM pickups')).rowCount,1);
    const blocked='10701';
    for(let i=0;i<5;i++) await assert.rejects(host('/login',blocked,{password:'wrong'}),{code:401});
    await assert.rejects(host('/login',blocked,{password:'fictional-staff-password'}),{code:429});
    assert.equal((await pool.query('SELECT id FROM documents')).rowCount,0);
  } finally {
    if(server) await new Promise(resolve=>server.close(resolve));
    await pool.end();
  }
});
