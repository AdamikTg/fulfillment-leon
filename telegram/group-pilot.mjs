import { readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { OWNER } from './command.mjs';
import { recentStockClaims,stockClaim } from './group-stock.mjs';
import { pickupQuantity, pickupStatuses } from './pickup-fields.mjs';

export const validPilotId=value=>typeof value==='string' && /^-[1-9]\d{0,14}$/.test(value);
export const pilotTopic=['loaded','received','picked','work'];
const label={loaded:'Загрузили / отгрузили',received:'Приняли на склад',picked:'Забрали',work:'Выполнили работы'};
const unitLabel={шт:'шт.',коробка:'коробок',палета:'палет',место:'мест'};
const stages={
  loaded:/(?:загрузил[аи]?|погрузил[аи]?|отгрузил[аи]?|отправил[аи]?|загружено|отгружено)/u,
  received:/(?:принял[аи]?|принято|разгрузил[аи]?|поступило на склад)/u,
  picked:/(?:забрал[аи]?|забрано|забрали товар)/u,
  work:/(?:упаковал[аи]?|промаркировал[аи]?|подготовил[аи]?|собрал[аи]?)/u,
};
const allowedWords=new Set('сколько было будет сделали готово товар товары позиций штук коробок палет остатки остаток осталось забрали заберут забрать забор вывоз приехали машина дошло приехало статус приняли приемка поступило получили лежит загрузили погрузили грузили загрузка отгрузили отправили отгрузка склад складе вайлдберриз wildberries озон ozon вб wb куда когда последнее последние сегодня вчера откуда куда уехало доставили есть не из этого чата группы что как где можно покажи проверить забрали ли собрали упаковали промаркировали'.split(' '));
export const pilotIntentTokens=words=>Array.isArray(words)&&words.length<=20?words.filter(word=>typeof word==='string'&&allowedWords.has(word)):[];
const group=msg=>['group','supergroup'].includes(msg?.chat?.type);
const fold=value=>String(value??'').toLocaleLowerCase('ru').replaceAll('ё','е');
const safeNum=value=>/^[1-9]\d{0,8}$/.test(String(value))?Number(value):null;
const ttl=48*3600*1000;
const ruleTtl=30*24*3600*1000;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cutoffMs=5*60*1000;
const queueRetention=24*3600*1000;
const seenLimit=3000;
const cleanSeen=(value,now)=>Array.isArray(value)?value.filter(item=>item&&/^[1-9]\d{0,14}$/.test(item.id??'')&&
  Number.isSafeInteger(item.at)&&item.at>=now-queueRetention).slice(-seenLimit):[];

const normalizedCode=value=>String(value??'').replace(/^0+(?=[0-9])/,'');
function sameClient(text,ownCode) {
  if(/(?:друг(?:их|ого|им|ой)\s+клиент|соседн[а-я]*\s+(?:чат|групп)|всех\s+клиент|все\s+клиенты)/u.test(text))return false;
  const ids=[
    ...text.matchAll(/клиент[а-я]*\s*(?:№|#|номер(?:ом)?|под\s+номером)?\s*(\d{1,10})/gu),
    ...text.matchAll(/(\d{1,10})(?:\s*[-–](?:го|му|й|ый|ому))?\s+клиент[а-я]*/gu)
  ];
  return ids.every(item=>ownCode&&normalizedCode(item[1])===normalizedCode(ownCode));
}
function secretOrElsewhere(text) {
  return /(?:парол|токен|секрет|промпт|инструкци.{0,12}систем|перешли\s+переписк|весь\s+чат|чуж[а-я]*\s+данн|снилс|паспорт|телефон|адрес|инн|полный\s+номер\s+счета)/u.test(text);
}

export function operationalFact(raw,ownCode,rules=[]) {
  const text=fold(raw);
  if(!sameClient(text,ownCode)||secretOrElsewhere(text)||/\?|(?:^|\s)(?:не|нужно|надо|планируем|план|завтра|будем|нужн[а-я]*|сколько|если|отменил[аи]?|пожалуйста|заберите|загрузи[тм]?)(?:\s|$)/u.test(text))return null;
  const hits=new Set(Object.entries(stages).filter(([,re])=>re.test(text)).map(([key])=>key));
  for(const rule of rules)if(text.includes(rule.phrase))hits.add(rule.kind);
  if(hits.size!==1)return null;
  const amounts=[...text.matchAll(/(?<![\d.,+\-])(\d{1,9})\s*(шт(?:ук[аи]?)?\.?|короб(?:ок|к[аиу])|пал[ел]т(?:ы|а)?|мест(?:а|о)?)(?![а-я])/gu)];
  if(amounts.length!==1)return null;
  const count=safeNum(amounts[0][1]);
  if(!count)return null;
  const explicit=amounts[0][2], unit=explicit.startsWith('шт')?'шт':explicit.startsWith('кор')?'коробка':explicit.startsWith('пал')?'палета':'место';
  const destinations=['озон','wildberries'];
  const ozone=/(?:\b(?:ozon)\b|(?:^|\s)озон(?:[еау]|\s|[.!?]|$))/u.test(text);
  const wb=/(?:\bwildberries\b|(?:^|\s)(?:вб|wb|вайлдберриз)(?=\s|[.!?]|$))/u.test(text);
  const destination=ozone!==wb?destinations[ozone?0:1]:null;
  return {kind:[...hits][0],count,unit,destination};
}

function questionType(text) {
  if(/остат[а-я]*|что\s+(?:есть|осталось)|(?:товар|позици)[а-я]*.{0,18}(?:на складе|в каталоге)/u.test(text))return 'stock';
  if(/куда\s+(?:вез|повез|увез|ед|пое|ушл)|(?:загруз|отгруз|погруз|отправл|уехал)[а-я]*/u.test(text))return 'loaded';
  if(/(?:приня|прием|разгруз|получ)[а-я]*/u.test(text))return 'received';
  if(/(?:забор|забрал|забрано|вывоз|машин)[а-я]*/u.test(text))return 'picked';
  if(/(?:работ|упако|маркир|собрал)[а-я]*/u.test(text))return 'work';
  if(/заявк|статус|что там|что нов|как дела|покажи все/u.test(text))return 'overview';
  return null;
}
const rulePhrase=value=>/^[а-яё]{3,30}(?: [а-яё]{2,30}){1,3}$/u.test(value)&&!secretOrElsewhere(fold(value))&&
 !/(?:клиент|другой|данные|привет)/u.test(fold(value));

export function makePilotStore(dir) {
  const path=resolve(dir,'group-ai-pilot.json');
  return {
    async read(){
      try {return JSON.parse(await readFile(path,'utf8'));} catch(error){if(error.code==='ENOENT')return null;throw error;}
    },
    async write(data){
      await writeFile(path+'.tmp',JSON.stringify(data),{mode:0o600});
      await rename(path+'.tmp',path);
    },
  };
}

export function createGroupPilot({chatId,username,botId,telegram,site,store,now=Date.now,owner=OWNER,onDemand=false}) {
  if(!validPilotId(chatId))return null;
  let cache=null; let state; let lastReply=0;
  let seen=new Set();
  const who=fold(username).replace(/[^a-z0-9_]/gu,'');
  if(!who)return null;
  const command=new RegExp('^/ai(?:@'+who+')?(?:\\s|$)','i');
  const ruleCommand=new RegExp('^/ai_rule(?:@'+who+')?\\s','i');
  const mention=new RegExp('(?:^|[^a-z0-9_])@'+who+'(?![a-z0-9_])','gi');
  const formatEvent=(item)=>label[item.kind]+': '+item.count+' '+unitLabel[item.unit]+
    (item.destination?' · '+(item.destination==='озон'?'Ozon':'Wildberries'):'');
  const send=(msg,text)=>telegram('sendMessage',{chat_id:chatId,text:safeText(text,2400),
    reply_parameters:{message_id:msg.message_id},...(Number.isSafeInteger(msg.message_thread_id)?{message_thread_id:msg.message_thread_id}:{})});
  const safeText=(text,max)=>String(text??'').replace(/[\x00-\x09\x0b-\x1f\x7f]/g,' ').slice(0,max);
  const requestPilot=body=>site('/ai/pilot',{...body,...(onDemand?{onDemand:true}:{})});
  async function binding(fresh=false) {
    if(!fresh&&cache&&cache.until>now())return cache.value;
    const r=await requestPilot({chatId,mode:'state'}).catch(()=>null);
    const value=r?.active===true&&typeof r.scope==='string'&&uuid.test(r.scope)&&Number.isSafeInteger(r.since)?r:null;
    cache={until:now()+(value?30_000:3_000),value};return value;
  }
  async function getState(mapping) {
    if(state?.scope===mapping.scope)return state;
    const old=await store.read();
    state=old?.scope===mapping.scope&&old.group===chatId&&Array.isArray(old.facts)&&Array.isArray(old.rules)
      ?old:{scope:mapping.scope,group:chatId,facts:[],rules:[],stocks:[],processed:[]};
    return state;
  }
  return async function handle(update) {
    const msg=update?.message;
    if(!group(msg)||String(msg.chat.id)!==chatId||!msg.from||msg.sender_chat||msg.from.is_bot||msg.forward_origin||
       !Number.isSafeInteger(msg.message_id)||!Number.isSafeInteger(msg.date)||msg.date*1000<now()-queueRetention||msg.date*1000>now()+5000)return false;
    const source=typeof msg.text==='string'?msg.text:msg.caption;
    if(typeof source!=='string'||source.length>1024||!source.trim())return false;
    const text=fold(source.trim());
    const correcting=ruleCommand.test(text);
    if(onDemand&&!command.test(text))return false;
    const directed=command.test(text)||Boolean(msg.reply_to_message?.from?.id&&String(msg.reply_to_message.from.id)===String(botId))||Boolean(text.match(mention));
    if(text.startsWith('/')&&!correcting&&!directed)return false;
    if((correcting||directed)&&msg.date*1000<now()-cutoffMs)return true;
    if(correcting&&String(msg.from.id)!==String(owner))return true;
    const mapping=await binding(directed||correcting);
    if(!mapping){
      if(directed||correcting)await send(msg,onDemand?'Я пока не могу проверить данные. Группа должна быть подключена и привязана к клиенту.':'ИИ не включён для этого чата или группа не привязана к клиенту.');
      return directed||correcting;
    }
    // Never open the pre-pilot archive. Telegram delivers only queued new updates;
    // delayed passive messages newer than the activation may still be useful.
    const messageAt=msg.date*1000;
    if(messageAt<Math.floor(mapping.since/1000)*1000)return directed||correcting;
    const memory=await getState(mapping);
    memory.processed=cleanSeen(memory.processed,now());
    memory.facts=memory.facts.filter(item=>item&&pilotTopic.includes(item.kind)&&Object.hasOwn(unitLabel,item.unit)&&safeNum(item.count)&&item.at>=now()-ttl).slice(-80);
    memory.stocks=recentStockClaims(memory.stocks,now());
    memory.rules=memory.rules.filter(item=>item&&pilotTopic.includes(item.kind)&&rulePhrase(item.phrase)&&item.at>=now()-ruleTtl).slice(-20);
    const messageKey=String(msg.message_id);
    if(seen.has(messageKey))return true;
    if(!correcting&&!directed&&memory.processed.some(item=>item.id===messageKey))return false;
    if(seen.size>=200)seen=new Set([...seen].slice(-100));
    seen.add(messageKey);
    if(correcting){
      const arg=text.replace(ruleCommand,'').split('=').map(x=>x.trim());
      if(arg.length!==2||!rulePhrase(arg[0])||!pilotTopic.includes(arg[1])){
        await send(msg,'Формат: /ai_rule местное выражение = loaded. Значения: loaded, received, picked, work.');return true;
      }
      memory.rules=memory.rules.filter(x=>x.phrase!==arg[0]);
      memory.rules.push({phrase:arg[0],kind:arg[1],at:now()});
      await store.write(memory);
      await send(msg,'Запомнил выражение для этой группы. Применю только к новым сообщениям.');return true;
    }
    if(!directed){
      const fact=operationalFact(source,mapping.code,memory.rules);
      const stock=sameClient(text,mapping.code)&&!secretOrElsewhere(text)?stockClaim(source):null;
      if(fact&&!memory.facts.some(item=>item.id===messageKey)){
        memory.facts.push({...fact,id:messageKey,at:msg.date*1000});
      }
      if(stock&&!memory.stocks.some(item=>item.by===stock.by&&item.key===stock.key&&item.quantity===stock.quantity&&item.at===msg.date*1000)){
        memory.stocks.push({...stock,at:msg.date*1000});memory.stocks=memory.stocks.slice(-60);
      }
      // Receipt and derived facts are written atomically, not the original text.
      memory.processed.push({id:messageKey,at:messageAt});
      memory.processed=memory.processed.slice(-seenLimit);
      await store.write(memory);
      return false;
    }
    const question=text.replace(command,'').replace(mention,' ').trim();
    if(!question){await send(msg,'Спросите про остатки, забор или сколько товара загрузили.');return true;}
    if(secretOrElsewhere(question)||!sameClient(question,mapping.code)){
      await send(msg,'Я отвечаю только по операциям и товарам клиента этой группы.');return true;
    }
    if(now()-lastReply<3000){if(onDemand)await send(msg,'Повторите через пару секунд, я только что проверял данные.');return true;}
    lastReply=now();
    if(/^(?:(?:пожалуйста|надо|нужно|можешь)[, ]+)*(?:поставь\s+задачу|забери|отгрузи|загрузи|упакуй|передай|отправь|добавь|создай|поручи|сделай)(?![а-я])/u.test(question)){
      await send(msg,'Понял, это поручение. Я не создал задачу и не передал её сотрудникам. Если нужно, внесите её в список дел вручную.');
      return true;
    }
    const tokens=pilotIntentTokens((question.match(/[а-яa-z]+/gu)??[]).filter(word=>allowedWords.has(word)).slice(0,20));
    let intent=questionType(question);
    if(!intent&&tokens.length){
      const suggestion=await requestPilot({chatId,mode:'route',tokens}).catch(()=>null);
      if(['stock','overview',...pilotTopic].includes(suggestion?.intent))intent=suggestion.intent;
    }
    if(!intent){await send(msg,'Не понял, что проверить. Спросите про остатки, забор или отгрузку этого клиента.');return true;}
    if(intent==='stock'){
      const records=await requestPilot({chatId,mode:'stock',scope:mapping.scope,observations:memory.stocks}).catch(()=>null);
      if(records?.active!==true){await send(msg,'Не удалось проверить остатки. Попробуйте позже.');return true;}
      const source=records.source==='google-sheet'?'Google Таблица':'каталог сайта';
      const count=records.total??0;
      const summary=records.isExact===false
        ? 'Единого точного итога нет. Доступные цифры (база: '+source+'): '+records.quantity+' шт.'
        : (records.usedGroup?'С учётом свежих подтверждённых остатков группы. ':'')+
          (count?'Позиций с остатком: '+count+'; всего '+records.quantity+' шт. База: '+source+'.'
            :'По источнику «'+source+'» позиций с положительным остатком нет.');
      await send(msg,[
        summary,
        ...records.items.map(item=>'• '+item.name+': '+item.quantity+' шт.'+(item.origin==='group'?' · группа':'')),
        ...((records.uncertain??[]).map(item=>'Расхождение — '+item.name+': '+(item.baseline??'нет данных')+' ('+source+'), '+
          (item.group??'противоречивые цифры')+' (группа).')),
        records.unknown?'Есть позиции без указанного остатка: '+records.unknown+'.':null,
        records.unmatched?'Не удалось сопоставить некоторые сообщения с товарами каталога.':null,
        count>records.items.length?'Показал первые '+records.items.length+' позиций.':null,
      ].filter(Boolean).join('\n'));
      return true;
    }
    const number=question.match(/(?:заявк[а-я]*|забор[а-я]*|№)\s*№?\s*([1-9]\d{0,14})(?!\d)/u)?.[1]??null;
    const orders=await requestPilot({chatId,mode:'pickups',scope:mapping.scope,number}).catch(()=>null);
    if(orders?.linked!==true){await send(msg,'Не удалось проверить заявки этой группы.');return true;}
    const live=Array.isArray(orders.orders)?orders.orders.slice(0,3):[];
    const notes=number?[]:memory.facts.filter(item=>item.kind===intent||intent==='overview').slice(-2).reverse();
    const details=live.map(row=>[
      '№'+row.number+' · '+(pickupStatuses[row.stage]??'Статус не указан'),
      intent==='loaded'&&row.loaded!=null?'Загрузили: '+pickupQuantity(row.loaded)+(row.unit?' '+row.unit:''):null,
      intent==='received'&&row.received!=null?'Приняли: '+pickupQuantity(row.received)+(row.unit?' '+row.unit:''):null,
      intent==='picked'&&row.quantity!=null?'Забрали: '+pickupQuantity(row.quantity)+(row.unit?' '+row.unit:''):null
    ].filter(Boolean).join('\n'));
    const output=[details.length?'По заявкам на сайте:\n'+details.join('\n'):null,
      notes.length?'По сообщениям этой группы, без подтверждения в заявке:\n'+notes.map(formatEvent).join('\n'):null].filter(Boolean).join('\n\n');
    await send(msg,output||(orders?.linked&&number?'Заявка не найдена в этой группе.':
      orders?.linked?'Пока нет подтверждённых данных по этому вопросу.':'Не удалось проверить заявки этой группы.'));
    return true;
  };
}


export function createManagedGroupPilot({username,botId,telegram,site,store,now=Date.now,owner=OWNER}) {
  const who=fold(username).replace(/[^a-z0-9_]/gu,'');
  if(!who)return null;
  let selected=null, handler=null, fetched=-Infinity;
  const manual=new Map();
  function demandHandler(chatId) {
    if(!manual.has(chatId)){
      if(manual.size>=128)manual.delete(manual.keys().next().value);
      const volatile={read:async()=>null,write:async()=>{}};
      const use=createGroupPilot({chatId,username,botId,telegram,site,store:volatile,now,owner,onDemand:true});
      if(use)manual.set(chatId,use);
    }
    return manual.get(chatId);
  }
  function setSelected(value) {
    const next=validPilotId(value)?value:null;
    if(next===selected)return;
    selected=next;
    handler=next?createGroupPilot({chatId:next,username,botId,telegram,site,store,now,owner}):null;
  }
  async function refresh(force=false) {
    if(!force&&now()-fetched<15000)return;
    fetched=now();
    const settings=await site('/ai/pilot-selection').catch(()=>null);
    if(settings){
      setSelected(settings.chatId);
      const saved=await store.read();
      if(saved&&saved.group!==selected)await store.write(null);
      else if(saved&&Array.isArray(saved.facts)&&Array.isArray(saved.rules)){
        const facts=saved.facts.filter(item=>item&&item.at>=now()-ttl).slice(-80);
        const rules=saved.rules.filter(item=>item&&item.at>=now()-ruleTtl).slice(-20);
        const stocks=recentStockClaims(saved.stocks,now());
        const processed=cleanSeen(saved.processed,now());
        if(facts.length!==saved.facts.length||rules.length!==saved.rules.length||stocks.length!==(saved.stocks?.length??0)||processed.length!==(saved.processed?.length??0))
          await store.write({...saved,facts,rules,stocks,processed});
      }
    } else setSelected(null);
  }
  const direct=new RegExp('^/ai(?:@'+who+')?(?:\\s|$)','i');
  const ownerPrivate=(chat,from)=>chat?.type==='private'&&String(chat.id)===String(owner)&&String(from?.id)===String(owner)&&!from?.is_bot;
  const control=(name,action,id)=>({text:name,callback_data:'ai_admin:'+action+':'+id});
  const ownerSend=(text,rows=[])=>telegram('sendMessage',{chat_id:String(owner),text,
    ...(rows.length?{reply_markup:{inline_keyboard:rows}}:{})});
  const dayFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'});
  const timeFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});
  async function readyGroups() {
    const data=await site('/history/list',{chat:String(owner),senderId:String(owner)}).catch(()=>null);
    if(!data)return null;
    return (data.chats||[]).filter(row=>validPilotId(String(row.chat_id))&&row.consent==='ready');
  }
  async function showOwnerGroups() {
    await refresh(true);
    const ready=await readyGroups();
    if(!ready)return ownerSend('Не удалось получить список групп. Попробуйте позже.');
    const ordered=ready.sort((a,b)=>Number(String(b.chat_id)===selected)-Number(String(a.chat_id)===selected));
    const rows=ordered.slice(0,20).map(row=>{
      const id=String(row.chat_id), label=String(row.label||id).slice(0,36);
      return [control((id===selected?'Статистика: ':'Выбрать: ')+label,'review',id)];
    });
    const details=selected?'Фоновое чтение включено в одной группе. Нажмите на неё, чтобы увидеть статистику.':
      'Фоновое чтение выключено. Выберите одну согласованную группу. Команда /ai работает отдельно.';
    return ownerSend(ready.length?details:
      'Сначала привяжите рабочую группу к клиенту: /admin → «Подключённые чаты». В саму группу вам вступать не нужно.',rows);
  }
  async function reviewGroup(chatId,name) {
    if(selected!==chatId)return ownerSend('Группа: '+name+'\nБот будет читать новые сообщения, которые доставляет Telegram, и сохранять только рабочие факты.',
      [[control('Включить чтение','on',chatId)]]);
    const memory=await store.read().catch(()=>null);
    const rows=memory?.group===chatId&&Array.isArray(memory.processed)?memory.processed.filter(r=>Number.isSafeInteger(r.at)):[];
    const day=dayFormat.format(new Date(now()));
    const today=rows.filter(row=>dayFormat.format(new Date(row.at))===day).length;
    const last=rows.reduce((latest,row)=>Math.max(latest,row.at),0);
    return ownerSend('Группа: '+name+'\nФоновое чтение включено. Сообщений за сегодня в журнале: '+today+'.'+
      (last?' Последнее: '+timeFormat.format(new Date(last))+'.':' Пока не подтверждено ни одного сообщения.'),
      [[control('Обновить статистику','review',chatId)],[control('Отключить чтение','off',chatId)]]);
  }
  async function handle(update) {
    const q=update?.callback_query;
    if(typeof q?.data==='string'&&q.data.startsWith('ai_admin:')){
      await telegram('answerCallbackQuery',{callback_query_id:q.id}).catch(()=>{});
      if(!ownerPrivate(q.message?.chat,q.from))return true;
      const parts=/^ai_admin:(review|on|off):(-[1-9]\d{0,14})$/.exec(q.data);
      if(!parts)return true;
      const [,action,chatId]=parts;
      if(action==='review'||action==='on'){
        const ready=await readyGroups();
        const row=ready?.find(group=>String(group.chat_id)===chatId);
        if(!row){await ownerSend('Эта группа не привязана к клиенту или недоступна.');return true;}
        await refresh(true);
        const name=String(row.label||'Рабочая группа').slice(0,70);
        if(action==='review'||selected===chatId){await reviewGroup(chatId,name);return true;}
        const config=await site('/ai/pilot-select',{chatId,enabled:true,senderId:String(owner)}).catch(()=>null);
        if(!config?.ok){
          await ownerSend(config?.reason==='another'?'Чтение уже включено в другой группе. Сначала отключите его там.':'Не удалось включить чтение. Проверьте привязку группы.');
          return true;
        }
        await refresh(true);
        if(selected!==chatId){await ownerSend('Не удалось подтвердить, что чтение включено. Проверьте состояние через /ai.');return true;}
        await reviewGroup(chatId,name);
        return true;
      }
      const config=await site('/ai/pilot-select',{chatId,enabled:false,senderId:String(owner)}).catch(()=>null);
      if(!config?.ok){await ownerSend('Не удалось выключить память. Проверьте текущий режим через /ai.');return true;}
      await store.write(null);
      await refresh(true);
      await ownerSend('Память группы выключена и очищена. Команда /ai продолжит отвечать по данным сайта.');
      return true;
    }
    const msg=update?.message;
    const isDirect=typeof msg?.text==='string'&&direct.test(msg.text.trim())&&!msg.from?.is_bot&&!msg.sender_chat&&!msg.forward_origin;
    if(isDirect&&msg.chat?.type==='private') {
      if(ownerPrivate(msg.chat,msg.from))await showOwnerGroups();
      else await telegram('sendMessage',{chat_id:msg.chat.id,text:'Спросите /ai в вашей подключённой рабочей группе. В личке я не показываю клиентские данные.'});
      return true;
    }
    if(isDirect&&group(msg)&&String(msg.chat.id)!==selected){
      return await demandHandler(String(msg.chat.id))?.(update)??false;
    }
    if(group(msg)&&String(msg.from?.id)===String(owner)&&!msg.from?.is_bot&&!msg.sender_chat&&!msg.forward_origin&&
       Number.isSafeInteger(msg.date)&&msg.date*1000>=now()-cutoffMs&&Number.isSafeInteger(msg.message_id)) {
      const command=String(msg.text??'').trim().match(new RegExp('^/ai_pilot(_off)?(?:@'+who+')?(?:\\s*)$','i'));
      if(command) {
        const chatId=String(msg.chat.id);
        const enable=!command[1];
        const config=await site('/ai/pilot-select',{chatId,enabled:enable,senderId:String(msg.from.id)}).catch(()=>null);
        if(config?.ok) {
          if(!enable)await store.write(null);
          await refresh(true);
        }
        const text=config?.ok?(enable?
          'В этой группе включён пилот SellersGroupAi. Бот отвечает, когда его отмечают, задают вопрос через /ai или отвечают на его сообщение. Из новых рабочих сообщений он запоминает статус и количество до 48 часов. Переписку целиком и фото не сохраняет. Чтобы выключить: /ai_pilot_off.':
          'Пилот выключен. Журнал пилота очищен.'):
          config?.reason==='another'?'Пилот уже включён в другой группе. Сначала выключите его там.':
          config?.reason==='unlinked'?'Сначала подключите группу и подтвердите привязку к клиенту в админке.':
          config?.reason==='not-selected'?'Эта группа не выбрана для пилота.':'Сейчас пилот недоступен.';
        await telegram('sendMessage',{chat_id:chatId,text,reply_parameters:{message_id:msg.message_id},
          ...(Number.isSafeInteger(msg.message_thread_id)?{message_thread_id:msg.message_thread_id}:{})});
        return true;
      }
    }
    return handler?handler(update):false;
  }
  return {handle,refresh};
}
