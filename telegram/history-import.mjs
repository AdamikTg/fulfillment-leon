import { pickupAmount, pickupQuantity } from './pickup-fields.mjs';

const verbs = [
  ['opening',/^(?:\u043d\u0430\u0447\u0430\u043b\u044c\u043d\u044b\u0439 \u043e\u0441\u0442\u0430\u0442\u043e\u043a|\u043e\u0441\u0442\u0430\u0442\u043e\u043a \u043d\u0430 \u043d\u0430\u0447\u0430\u043b\u043e)\s*[:—-]\s*/iu],
  ['pickup',/^(?:забрали|забрано)\s*[:—-]?\s+/iu],
  ['receipt',/^(?:приняли(?: на склад)?|принято(?: на склад)?|поступило(?: на склад)?)\s*[:—-]?\s+/iu],
  ['shipment',/^(?:отгрузили|отгружено|отправили(?: со склада)?)\s*[:—-]?\s+/iu],
];
const units = new Map([
  ['шт.','шт.'],['шт','шт.'],['штук','шт.'],['штуки','шт.'],['штука','шт.'],
  ['коробок','кор.'],['коробки','кор.'],['коробка','кор.'],['кор.','кор.'],
  ['кг','кг'],['кг.','кг'],['паллет','паллет'],['паллеты','паллет'],['паллета','паллет'],
  ['мест','мест'],['места','мест'],['место','мест'],['уп.','уп.'],['упаковок','уп.'],['упаковки','уп.'],
]);
const amount = '(\\d{1,12}(?:[.,]\\d{1,6})?)\\s+([\\p{L}.]+)';
const afterName = new RegExp('^(.{1,120}?)\\s*[—–:=]\\s*'+amount+'[.!]?$', 'u');
const afterAmount = new RegExp('^'+amount+'\\s+(?:товара\\s+|с товаром\\s+)?(.{1,120})$', 'iu');
const ambiguous = /(?:^|[\s,;])(?:завтра|планируем|план|планируется|будем|если|возможно|ожидаем|не|необходимо|хотим)(?=$|[\s,;.!?])/iu;
const whole = value => /^[1-9]\d{0,14}$/.test(String(value ?? ''));
const entityText = value => typeof value === 'string' ? value : Array.isArray(value) ?
  value.map(item=>typeof item==='string'?item:typeof item?.text==='string'?item.text:'').join('') : '';

export function historyMessage({id, text, unix, date, media}) {
  if (!whole(id)) return {entries:[],gap:false};
  const seconds = Number(unix);
  const moment = Number.isSafeInteger(seconds) && seconds>0 && seconds<4102444800 ? seconds :
    (typeof date==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(date) ? Date.parse(date+'Z')/1000 : 0);
  let gap = Boolean(media);
  const entries = [];
  for (const raw of entityText(text).split(/\r?\n/)) {
    const line = raw.trim();
    const verb = verbs.find(([,pattern])=>pattern.test(line));
    if (!verb) continue;
    if (ambiguous.test(line)) continue;
    const rest = line.replace(verb[1],'');
    const named = afterName.exec(rest);
    const counted = named ? null : afterAmount.exec(rest);
    if (!moment || (!named && !counted)) { gap=true; continue; }
    const [, name, rawQty, rawUnit] = named || (counted && [null,counted[3],counted[1],counted[2]]);
    const quantity = pickupAmount(rawQty,verb[0]==='opening');
    const unit = units.get(rawUnit.toLowerCase().replace(/(?<!шт|кор|уп)\.$/u,''));
    const product = name.trim().replace(/^[«"]|[»".!]$/g,'').trim();
    if (!quantity || !unit || !/\p{L}/u.test(product) || /^(?:из|на|для|с|в|до|со|всего)\s/iu.test(product)) {
      gap=true; continue;
    }
    const entry = {kind:verb[0],name:product,quantity,unit,moment,excerpt:line.slice(0,240)};
    if (!entries.some(other=>other.kind===entry.kind && other.name===entry.name && other.quantity===entry.quantity && other.unit===entry.unit)) {
      entries.push(entry);
    }
    if (entries.length===12) {gap=true; break;}
  }
  return {id:String(id),entries,gap};
}

export function desktopHistory(root, chat, owner) {
  if (root?.type!=='personal_chat' || String(root.id)!==chat || !Array.isArray(root.messages) ||
      root.messages.length>100_000 || root.chats || root.personal_information) throw Error('Нужен JSON только выбранного личного чата.');
  const senders = [chat,owner].map(id=>'user'+id);
  const evidence = new Map();
  let gap=false;
  for (const item of root.messages) {
    if (item?.type!=='message' || !senders.includes(item.from_id) || item.forwarded_from || item.via_bot) continue;
    const parsed=historyMessage({id:item.id,text:item.text ?? item.text_entities,unix:item.date_unixtime,date:item.date,
      media:Boolean(item.file || item.photo || item.media_type)});
    if (parsed.entries.length) evidence.set(parsed.id,parsed);
    if (parsed.gap) gap=true;
  }
  return {messages:[...evidence.values()].map(({id,entries})=>({id,entries})),gap};
}

const scaled = n => {
  const [whole,fraction='']=n.split('.');
  return BigInt(whole)*1_000_000n+BigInt(fraction.padEnd(6,'0'));
};
const fmt = n => pickupQuantity((n/1_000_000n)+'.'+String(n%1_000_000n).padStart(6,'0'));
export function summarizeHistory(evidence, gap) {
  const items = evidence.flatMap(row=>row.entries.map(entry=>({...entry,id:row.message_id})))
    .sort((a,b)=>a.moment-b.moment || Number(a.id)-Number(b.id));
  const titles={opening:'Начальный остаток',pickup:'Забрали',receipt:'Приняли',shipment:'Отгрузили'};
  const date=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeZone:'Europe/Moscow'});
  const lines=items.map(x=>date.format(new Date(x.moment*1000))+' · '+titles[x.kind]+' · '+x.name+' · '+
    pickupQuantity(x.quantity)+' '+x.unit+'\nСообщение №'+x.id+': «'+x.excerpt+'»');
  const sums=new Map();
  for (const row of items) {
    if (row.kind==='pickup') continue;
    const key=row.name.normalize('NFKC').toLowerCase().replace(/\s+/g,' ')+'\t'+row.unit;
    const current=sums.get(key) ?? {name:row.name,unit:row.unit,stock:null};
    if (row.kind==='opening') current.stock=scaled(row.quantity);
    else if (current.stock!==null) {
      current.stock+=scaled(row.quantity)*(row.kind==='shipment'?-1n:1n);
      if (current.stock<0n) current.stock=null;
    }
    sums.set(key,current);
  }
  const balances=[...sums.values()].filter(x=>!gap && x.stock!==null).map(x=>x.name+' — '+fmt(x.stock)+' '+x.unit);
  const missing=[...sums.values()].filter(x=>x.stock===null).map(x=>x.name+' ('+x.unit+')');
  const summary=[
    '📦 Черновик движения товара',
    'Подтверждённых записей: '+items.length+'.',
    'Забор показан отдельным этапом. Приходом считается только приёмка.',
    balances.length?'Остаток по подтверждённым данным:\n'+balances.join('\n'):'Достаточных данных для расчёта остатка нет.',
    missing.length?'Не хватает начального остатка или промежуточных движений: '+missing.join(', ')+'.':'',
    gap?'Есть неоднозначные записи или непрочитанные вложения. Для расчёта остатка нужны недостающие данные из переписки или накладных.':'',
    'Это черновик. В рабочий учёт он не записан.',
  ].filter(Boolean).join('\n\n');
  return {summary,lines};
}
