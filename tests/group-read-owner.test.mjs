import test from 'node:test';
import assert from 'node:assert/strict';
import {createManagedGroupPilot} from '../telegram/group-pilot.mjs';

test('owner enables reading in DM without a Telegram rights prompt; only the selected mapped group is recorded',async()=>{
  const owner='1234567', id='-100000000001', other='-100000000002', scope='00000000-0000-4000-8000-000000000033';
  let selected=null, saved=null;const sends=[];const routes=[];
  const now=Date.parse('2026-12-20T15:00:00Z');
  const bot=createManagedGroupPilot({owner,username:'FakeBot',botId:76543,now:()=>now,
    telegram:async(method,body)=>{
      assert.ok(['sendMessage','answerCallbackQuery'].includes(method));
      if(method==='sendMessage')sends.push(body);
    },
    site:async(route,body)=>{
      routes.push([route,body]);
      if(route==='/ai/pilot-selection')return {chatId:selected};
      if(route==='/history/list')return {chats:[{chat_id:id,label:'Учебный чат',consent:'ready'},{chat_id:other,label:'Другой чат',consent:'pending'}]};
      if(route==='/ai/pilot-select'){assert.equal(body.chatId,id);selected=body.enabled?id:null;return {ok:true};}
      if(route==='/ai/pilot')return {active:true,scope,code:'33',since:now-1};
      throw Error(route);
    },store:{read:async()=>saved,write:async data=>{saved=data;}}
  });
  const msg=(type,id,text,num=1)=>({message:{chat:{type,id:Number(id)},from:{id:Number(owner)},text,message_id:num,date:now/1000}});
  const cb=(actor,command)=>({callback_query:{id:'query',data:'ai_admin:'+command,from:{id:Number(actor)},message:{chat:{type:'private',id:Number(actor)}}}});
  await bot.handle(msg('private',owner,'/ai'));
  assert.match(sends.at(-1).text,/Фоновое чтение выключено/);
  assert.equal(sends.at(-1).reply_markup.inline_keyboard.length,1);
  await bot.handle(cb('9999999','on:'+id));
  assert.equal(selected,null);
  await bot.handle(cb(owner,'review:'+id));
  assert.equal(selected,null);
  await bot.handle(cb(owner,'on:'+id));
  assert.equal(selected,id);
  await bot.handle(msg('supergroup',other,'Приняли 85 штук',2));
  assert.equal(saved,null);
  await bot.handle(msg('supergroup',id,'Приняли 16 штук',3));
  assert.equal(saved.processed.length,1);
  assert.equal(saved.facts[0].count,16);
  await bot.handle(cb(owner,'review:'+id));
  assert.match(sends.at(-1).text,/Сообщений за сегодня в журнале: 1/);
  assert.ok(sends.every(message=>String(message.chat_id)===owner));
  assert.equal(routes.filter(([p])=>p==='/ai/pilot-select').length,1);
});
