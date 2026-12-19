import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGroupPilot,createManagedGroupPilot,operationalFact,pilotIntentTokens } from './group-pilot.mjs';

const base=1_800_000_000_000;
const own='-100000000026';
const alien='-100000000009';
const staff='111';
const owner='333';
const scope='00000000-0000-4000-8000-000000000026';
const selected=()=>({active:true,scope,code:'26',since:base-3600*1000});
function event(id,text,{group=own,from=staff,date=base/1000,extra={}}={}){
  return {message:{message_id:id,date,chat:{id:group,type:'supergroup'},from:{id:from},text,...extra}};
}
function fixture(custom={}){
  const sends=[], calls=[];let data=null;let ms=base;
  const settings={value:own};
  const store={read:async()=>structuredClone(data),write:async v=>{data=structuredClone(v);}};
  const site=async (path,body)=>{
    calls.push({path,body});
    if(path==='/ai/pilot-selection')return {chatId:settings.value};
    if(path==='/ai/pilot-select'){
      assert.equal(body.senderId,owner);
      settings.value=body.enabled?body.chatId:null;
      return {ok:true};
    }
    assert.equal(path,'/ai/pilot');
    assert.equal(body.chatId,own);
    if(body.mode==='state')return selected();
    if(body.mode==='stock')return {active:true,total:1,quantity:'35',items:[{name:'Тестовая коробка',quantity:'35'}]};
    if(body.mode==='pickups')return {linked:true,orders:[]};
    return {intent:'overview'};
  };
  return {sends,calls,settings,stored:()=>data,shift:delta=>ms+=delta,options:{
    chatId:own,username:'SellersGroupTestBot',botId:'567',owner,now:()=>ms,site,
    telegram:async (method,body)=>{assert.equal(method,'sendMessage');sends.push(body);},
    store,...custom,
  }};
}
test('passive observation only for one group, no answer, no raw text or messages from other clients',async()=>{
  const f=fixture(), handle=createGroupPilot(f.options);
  assert.equal(await handle(event(1,'Загрузили 48 коробок на Озон',{group:alien})),false);
  assert.deepEqual(f.calls,[]);
  await handle(event(2,'Клиент 99 загрузил 25 шт на ВБ'));
  await handle(event(3,'Завтра загрузим 36 шт'));
  await handle(event(4,'Приняли 15 шт, телефон 0000000000'));
  await handle(event(5,'Загрузили 12 коробок на Озон'));
  await handle(event(5,'Загрузили 12 коробок на Озон'));
  assert.equal(f.sends.length,0);
  assert.equal(f.stored().facts.length,1);
  assert.deepEqual(Object.keys(f.stored().facts[0]).sort(),['at','count','destination','id','kind','unit']);
  assert.equal(f.stored().facts[0].count,12);
  assert.equal(f.stored().facts[0].destination,'озон');
  assert.equal(await handle(event(6,'Сколько загрузили?')),false);
  await handle(event(7,'/ai сколько загрузили?',{extra:{message_thread_id:8}}));
  assert.equal(f.sends.length,1);
  assert.equal(f.sends[0].chat_id,own);
  assert.equal(f.sends[0].reply_parameters.message_id,7);
  assert.match(f.sends[0].text,/12 коробок · Ozon/);
  assert.equal(f.sends[0].message_thread_id,8);
});
test('redacts private details by never retaining them, ignores group crossover, and refuses other client requests',async()=>{
  const f=fixture(), handle=createGroupPilot(f.options);
  await handle(event(1,'/ai покажи товары клиента 99'));
  assert.match(f.sends[0].text,/только по операциям и товарам клиента этой группы/);
  assert.ok(f.calls.every(c=>c.body.mode==='state'));
  await handle(event(2,'/ai покажи остатки',{group:alien}));
  assert.equal(f.sends.length,1);
  f.shift(3500);
  await handle(event(3,'/ai какие остатки клиента 26?',{date:(base+3500)/1000|0}));
  assert.match(f.sends[1].text,/35 шт\./);
  assert.ok(f.calls.every(c=>c.body.chatId===own));
  assert.deepEqual(pilotIntentTokens(['остатки','Мария','8912345678','ссылка']),['остатки']);
  assert.equal(operationalFact('Загрузили 8 шт. и 4 коробки','26'),null);
});
test('owner-approved vocabulary affects only newer facts in this group; disabled binding cannot replay notes',async()=>{
  const f=fixture(), handle=createGroupPilot(f.options);
  await handle(event(1,'/ai_rule поехали коробки = loaded'));
  assert.equal(f.stored(),null);
  await handle(event(2,'/ai_rule поехали коробки = loaded',{from:owner}));
  await handle(event(3,'Поехали коробки 15 шт'));
  assert.equal(f.stored().facts[0].kind,'loaded');
  const disabled=createGroupPilot({...f.options,site:async()=>({active:false})});
  await disabled(event(4,'/ai сколько загрузили?'));
  assert.match(f.sends.at(-1).text,/не включён/);
  assert.doesNotMatch(f.sends.at(-1).text,/15/);
});
test('verified owner selects exactly one group; member cannot select or stop it, owner clears memory',async()=>{
  const f=fixture();f.settings.value=null;
  const managed=createManagedGroupPilot(f.options);
  await managed.refresh();
  await managed.handle(event(1,'/ai_pilot'));
  assert.equal(f.settings.value,null);
  await managed.handle(event(2,'/ai_pilot@SellersGroupTestBot',{from:owner}));
  assert.equal(f.settings.value,own);
  await managed.handle(event(3,'Загрузили 45 шт.'));
  assert.equal(f.stored().facts[0].count,45);
  await managed.handle(event(4,'/ai_pilot_off',{from:owner}));
  assert.equal(f.settings.value,null);
  assert.equal(f.stored(),null);
  await managed.handle(event(5,'Загрузили 15 шт.'));
  assert.equal(f.stored(),null);
});

test('stock observations are scoped and the client sees both outcomes when freshness is unknown',async()=>{
  const f=fixture();
  const oldSite=f.options.site;
  f.options.site=async(path,body)=>{
    if(body?.mode!=='stock')return oldSite(path,body);
    assert.equal(body.chatId,own);
    assert.deepEqual(body.observations,[{by:'sku',key:'pk-10',quantity:'11',at:base}]);
    return {active:true,source:'catalog',total:1,quantity:'24',isExact:false,items:[{name:'Коробка',quantity:'24',origin:'catalog'}],
      uncertain:[{name:'Коробка',baseline:'24',group:'11'}],conflicts:1};
  };
  const handle=createGroupPilot(f.options);
  await handle(event(1,'Остаток артикул PK-10: 99 шт.',{group:alien}));
  await handle(event(2,'Остаток артикул PK-10: 11 шт.'));
  assert.equal(f.sends.length,0);
  await handle(event(3,'/ai сколько остаток?'));
  assert.match(f.sends[0].text,/Единого точного итога нет/);
  assert.match(f.sends[0].text,/24 \(каталог сайта\), 11 \(группа\)/);
});

test('after restart the pilot processes an unread queued message once, not the pre-activation archive',async()=>{
  const f=fixture();
  const first=createGroupPilot(f.options);
  const unreadDate=base/1000-20*60;
  const beforeActivation=base/1000-2*3600;
  await first(event(1,'Загрузили 97 шт.',{date:beforeActivation}));
  await first(event(2,'Загрузили 20 шт.',{date:unreadDate}));
  const restarted=createGroupPilot(f.options);
  await restarted(event(2,'Загрузили 20 шт.',{date:unreadDate}));
  await restarted(event(3,'Приняли 30 шт.',{date:unreadDate+1}));
  await restarted(event(4,'/ai сколько загрузили?',{date:unreadDate}));
  assert.deepEqual(f.stored().facts.map(r=>r.count),[20,30]);
  assert.deepEqual(f.stored().processed.map(r=>r.id),['2','3']);
  assert.deepEqual(f.sends,[]);
});

test('mention responds to a question and acknowledges a requested task without any write',async()=>{
  const f=fixture(), handle=createGroupPilot(f.options);
  await handle(event(1,'@SellersGroupTestBot какие остатки?'));
  assert.match(f.sends[0].text,/35 шт\./);
  f.shift(3500);
  await handle(event(2,'@SellersGroupTestBot передай сотрудникам задачу на завтра',{date:base/1000+3}));
  assert.match(f.sends[1].text,/не создал задачу/);
  assert.deepEqual(f.calls.map(x=>x.body.mode),['state','stock','state']);
});
