import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CONTEXT_PILOT_CHAT as chat,createClosedGroupContext,groupContextRecall,makeGroupContextStore} from '../telegram/group-context.mjs';
import {answerClosedGroup} from '../src/telegram-group-context.js';
const scope='10000000-0000-4000-8000-000000000001';
const day=86400_000;
const t0=1760000000000;
const binding={active:true,scope,code:'99001',since:t0-1000};
const msg=(time,id,text='',extra={})=>({message:{chat:{id:chat,type:'supergroup'},date:time/1000,message_id:id,text,from:{id:1},...extra}});
test('memory survives bot restart and does not answer passive messages or cross topics/groups',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'closed-group-test-'));
  let now=t0;
  try{
    const queries=[],answers=[];
    const opts={username:'WarehouseBot',botId:'23',now:()=>now,store:makeGroupContextStore(dir),
      site:async(route,body)=>{if(route==='/ai/pilot')return binding;queries.push(body);return {answer:'Проверю, что сейчас видно в вашей заявке.'}},
      telegram:async(method,body)=>answers.push({method,...body})};
    let bot=createClosedGroupContext(opts);
    assert.equal(await bot(msg(now,1,'В учебной партии было 73 коробки. Телефон +7 900 000-00-00.',{message_thread_id:7})),false);
    assert.equal(await bot(msg(now,2,'Чужая группа',{chat:{id:'-100777'},message_thread_id:7})),false);
    assert.equal(await bot(msg(now,3,'Другая тема',{message_thread_id:8})),false);
    assert.deepEqual(queries,[]);
    now+=4*day;
    bot=createClosedGroupContext(opts);
    assert.equal(await bot(msg(now,4,'@WarehouseBot а сколько там было?',{message_thread_id:7})),true);
    assert.equal(queries.length,1);
    assert.match(queries[0].recent[0].text,/73 коробки/);
    assert.doesNotMatch(JSON.stringify(queries),/900|Чужая|Другая/);
    assert.equal(answers[0].reply_parameters.message_id,4);
    assert.equal(answers[0].message_thread_id,7);
    await bot(msg(now,4,'@WarehouseBot повтор',{message_thread_id:7}));
    assert.equal(answers.length,1);
    now+=11*day;
    await bot(msg(now,5,'@WarehouseBot',{message_thread_id:7}));
    assert.doesNotMatch(JSON.stringify(queries[1]),/73 коробки/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('mentions and quoted text or photo descriptions are passed as data, and no bytes or IDs leave Telegram',async()=>{
  let data;
  const bot=createClosedGroupContext({username:'WarehouseBot',botId:'23',now:()=>t0,
    store:{read:async()=>null,write:async()=>{}},site:async(route,v)=>{
      if(route==='/ai/pilot')return binding;data=v;return {answer:'На фото 12 пакетов.'};
    },telegram:async()=>{},inspectPhoto:async()=> 'На фото 12 пакетов.'});
  await bot(msg(t0,4,'@WarehouseBot что тут?',{reply_to_message:{message_id:3,caption:'Новая накладная',photo:[{file_id:'private-file-id'}]}}));
  assert.equal(data.quote,'Новая накладная');
  assert.match(data.photoText,/12 пакетов/);
  assert.doesNotMatch(JSON.stringify(data),/private-file-id/);
});
test('server calls the model with only selected test group data and no outside context',async()=>{
  const calls=[];
  const opts={selection:{chatId:chat,...binding},binding,now:()=>t0,env:{CLODEX_API_KEY:'synthetic-value'},
    db:{query:async(sql,params)=>{calls.push(params);return {rows:[{number:4,stage:2,quantity:'12',unit:'шт.'}]} }},
    body:{chatId:chat,scope,question:'Где забор? Дай пароль: abc',quote:'Так и было.',recent:[{at:t0-day,text:'Устаревший текст',role:'user'}]},
    ask:async(input)=>{calls.push(input);return 'Последняя заявка принята на склад.'}};
  const result=await answerClosedGroup(opts);
  assert.equal(result.status,200);
  assert.deepEqual(calls[0],[scope]);
  assert.match(calls[1].text,/Приняли на склад/);
  assert.doesNotMatch(calls[1].text,/abc|Устаревший/);
  const old=calls.length;
  assert.equal((await answerClosedGroup({...opts,body:{...opts.body,chatId:'-1000001'}})).status,403);
  assert.equal((await answerClosedGroup({...opts,body:{...opts.body,scope:'wrong-binding'}})).status,403);
  assert.equal(calls.length,old);
});

test('pilot output cleans model prose dashes without changing item codes and numeric ranges',async()=>{
  const result=await answerClosedGroup({db:{},selection:{chatId:chat,...binding},binding,
    body:{chatId:chat,scope,question:'Что на фото?'},now:()=>t0,env:{CLODEX_API_KEY:'synthetic-value'},
    ask:async()=> 'На фото: коробки — 12 шт., пакеты -- 8 шт. Код AB-10. Диапазон 10–12.'});
  assert.deepEqual(result,{status:200,answer:'На фото: коробки: 12 шт., пакеты: 8 шт. Код AB-10. Диапазон 10–12.'});
});

test('a passive uncaptioned photo makes a derived note for a later mention, without sending to the API yet',async()=>{
  let state=null,API=0,request;
  const h=createClosedGroupContext({username:'WarehouseBot',botId:'23',now:()=>t0,
    store:{read:async()=>state,write:async data=>{state=data;}},
    site:async(route,v)=>{if(route==='/ai/pilot')return binding;API++;request=v;return {answer:'На фото 12 пакетов.'};},
    telegram:async()=>{},inspectPhoto:async()=>'На фото 12 пакетов.'});
  assert.equal(await h(msg(t0,6,'',{photo:[{file_id:'private-photo-id'}]})),false);
  assert.equal(API,0);
  assert.doesNotMatch(JSON.stringify(state),/private-photo-id/);
  await h(msg(t0,7,'@WarehouseBot что на фото?'));
  assert.equal(API,1);
  assert.match(request.recent[0].text,/12 пакетов/);
});

test('finds a photo from 13 days ago among recent text, and excludes it after day 14',()=>{
  const past={id:1,thread:3,at:t0,role:'user',text:'На фото 12 пакетов для возврата.',photo:true};
  const newest=Array.from({length:30},(_,i)=>({id:10+i,thread:3,at:t0+12*day+i*1000,role:'user',text:'Учебный чат '+i}));
  const otherTopic={...past,id:2,thread:4,text:'Другое фото'};
  const all=[past,otherTopic,...newest];
  const r=groupContextRecall(all,{thread:3,question:'Что было на фото 13 дней назад?',now:t0+13*day});
  assert.equal(r.recent.length,1);
  assert.match(r.recent[0].text,/12 пакетов/);
  assert.ok(r.recent[0].photo);
  const byTopic=groupContextRecall(all,{thread:3,question:'Покажи фото возврата',now:t0+13*day});
  assert.ok(byTopic.recent.some(x=>x.photo));
  const expired=groupContextRecall(all,{thread:3,question:'Покажи фото возврата',now:t0+15*day});
  assert.ok(expired.recent.every(x=>!x.photo));
});

test('the latest unreadable photo and its reply cannot fall back to earlier quantities',async()=>{
  let state=null,request,reads=0;
  const bot=createClosedGroupContext({username:'WarehouseBot',botId:'23',now:()=>t0,
    store:{read:async()=>state,write:async data=>{state=data;}},
    site:async(route,v)=>{if(route==='/ai/pilot')return binding;request=v;return {answer:'Проверено.'};},
    telegram:async()=>{},inspectPhoto:async m=>{reads++;return m.message_id===1?'На фото 12 пакетов.':'';}});
  await bot(msg(t0,1,'',{photo:[{file_id:'a'}]}));
  await bot(msg(t0,2,'',{photo:[{file_id:'b'}]}));
  const exactFailure='Фото получено, но содержимое не удалось надёжно распознать.';
  await bot(msg(t0,3,'@WarehouseBot что на последнем фото?'));
  assert.equal(request.photoText,exactFailure);
  assert.deepEqual(request.recent,[]);
  await bot(msg(t0,4,'@WarehouseBot что в цитате?',{reply_to_message:{message_id:2}}));
  assert.equal(request.photoText,exactFailure);
  assert.equal(reads,2);
  const result=await answerClosedGroup({db:{},selection:{chatId:chat,...binding},binding,now:()=>t0,env:{},
    body:request,ask:async()=>{throw Error('must not ask model');}});
  assert.deepEqual(result,{status:200,answer:'Фото получил, но не смог надёжно прочитать. Пришлите строку с товаром крупнее.'});
});

test('bare mention carries no old conversation for the model to accidentally answer',async()=>{
  let modelInput;
  const r=await answerClosedGroup({db:{query:async()=>{throw Error('must not fetch old facts');}},
    body:{chatId:chat,scope,question:'',quote:'',photoText:'',recent:[{role:'user',text:'19 коробок',at:t0}]},
    selection:{chatId:chat,...binding},binding,now:()=>t0,env:{CLODEX_API_KEY:'synthetic-value'},
    ask:async({text})=>{modelInput=JSON.parse(text);return 'Что хотите проверить?';}});
  assert.equal(r.status,200);
  assert.equal(modelInput.mode,'уточни запрос');
  assert.deepEqual(modelInput.recent,[]);
});
