import {pickupFileBytes} from './pickup-fields.mjs';
import {photoMedia,parsePhotoText} from './context-photo-parser.mjs';

const group=/^-[1-9]\d{0,14}$/u;
const code=/^\d{1,10}$/u;
const normalize=v=>typeof v==='string'&&code.test(v)&&/[1-9]/u.test(v)?v.replace(/^0+/u,''):null;
export const groupIdValid=v=>typeof v==='string'&&group.test(v);
export function identifyGroup(title='',avatar=''){
  const t=String(title).trim(), a=String(avatar).trim();
  if(/^(?:тест\s*[:·-]?\s*)?забор(?:\s+товар(?:а|ов))?$/iu.test(t))return {role:'dispatch',number:null};
  const labelled=[...t.matchAll(/(?:клиент\s*(?:№|#|номер)?\s*|(?:№|#)\s*)(\d{1,10})(?!\d)/giu)].map(m=>normalize(m[1]));
  const plain=t.match(/^\d{1,10}$/u)?.[0]??t.match(/^[\p{L}][\p{L} ._-]{1,70}\s+(\d{1,3})$/u)?.[1];
  const candidates=new Set([...labelled,normalize(plain),normalize(a)].filter(Boolean));
  if(candidates.size>1)return {role:'ambiguous',number:null};
  return candidates.size?{role:'client',number:[...candidates][0]}:{role:'unknown',number:null};
}
export function parseRoutes(raw){
  if(!raw)return new Map();
  let value;try{value=JSON.parse(raw);}catch{return new Map();}
  if(!Array.isArray(value)||value.length>500)return new Map();
  const sources=new Set(value.map(x=>x?.source)), map=new Map();
  if(sources.size!==value.length)return new Map();
  for(const x of value){
    if(!groupIdValid(x?.source)||!groupIdValid(x.dispatch)||sources.has(x.dispatch)||!normalize(x.client)||typeof x.test!=='boolean')return new Map();
    map.set(x.source,{source:x.source,client:normalize(x.client),dispatch:x.dispatch,test:x.test});
  }
  return map;
}
// Document classification is based on image OCR, not merely a caption or a number.
export function recognizeWaybill(text,confidence){
  if(typeof text!=='string'||text.length>24000||!Number.isFinite(confidence)||confidence<55)return {status:'unknown',rows:[]};
  if(!/(?:^|\n)\s*(?:товарная\s+|товарно[- ]транспортная\s+)?накладная(?=[\s№#]|$)/imu.test(text))return {status:'unknown',rows:[]};
  if(!/количество|кол[-.]?\s?во/iu.test(text)||!/(?:название|наименование|товар)/iu.test(text))return {status:'unknown',rows:[]};
  const parsed=parsePhotoText(text);
  if(confidence<85||parsed.state!=='items'||!parsed.items.length)return {status:'review',rows:[]};
  return {status:'recognized',rows:parsed.items.map(x=>({name:x.name,ordered:x.quantity,unit:x.unit,received:null,price:null}))};
}
function media(msg){
  if(Array.isArray(msg.photo)&&msg.photo.length){
    const p=[...msg.photo].reverse().find(x=>x.file_size==null||x.file_size<=pickupFileBytes);
    if(p?.file_id)return {id:p.file_id,unique:p.file_unique_id,method:'sendPhoto',key:'photo'};
  }
  const d=msg.document;
  if(d?.file_id&&['image/jpeg','image/png'].includes(d.mime_type)&&(d.file_size==null||d.file_size<=pickupFileBytes))return {id:d.file_id,unique:d.file_unique_id,method:'sendDocument',key:'document'};
  return null;
}
export function createGroupWaybill({telegram,site,download,now=Date.now}){
  async function handle({message:msg}){
    const chat=msg?.chat, image=msg&&media(msg);
    if(!['group','supergroup'].includes(chat?.type)||!image||!msg.from||msg.from.is_bot||msg.sender_chat||
       !Number.isSafeInteger(msg.message_id)||!Number.isSafeInteger(msg.date)||msg.date*1000<now()-24*3600_000||msg.date*1000>now()+5000)return false;
    const chatId=String(chat.id), messageId=String(msg.message_id);
    if(!groupIdValid(chatId))return false;
    const route=await site('/waybill/route',{chatId}).catch(()=>null);
    if(!route?.active)return false;
    // Do not copy protected content to another conversation.
    if(msg.has_protected_content||chat.has_protected_content)return true;
    const encoded=await download(image.id).catch(()=>null);
    if(typeof encoded!=='string'||!photoMedia(Buffer.from(encoded,'base64')))return true;
    const saved=await site('/waybill/intake',{chatId,messageId,photo:encoded,unique:image.unique??null}).catch(()=>null);
    if(!saved)return true;
    if(!['created','existing'].includes(saved.status))return false;
    if(saved.review&&saved.status==='created'){await telegram('sendMessage',{chat_id:chat.id,text:'Накладная прикреплена к забору №'+saved.number+'. Проверьте перечень товаров на сайте.',reply_parameters:{message_id:msg.message_id}}).catch(()=>{});}
    else if(saved.status==='created'){await telegram('sendMessage',{chat_id:chat.id,text:'Накладная прикреплена к забору №'+saved.number+'.',reply_parameters:{message_id:msg.message_id}}).catch(()=>{});}
    // Claim once on the backend, after the pickup is committed. A timeout is not permission to resend.
    const claim=await site('/waybill/claim',{chatId,messageId,pickupId:saved.id}).catch(()=>null);
    if(!claim?.dispatch||claim.dispatch!==route.dispatch||claim.dispatch===chatId)return true;
    let outcome='unknown';
    try{
      const target=await telegram('getChat',{chat_id:claim.dispatch});
      if(String(target.id)!==claim.dispatch||!['group','supergroup'].includes(target.type)||identifyGroup(target.title).role!=='dispatch'||route.test&&!/^тест(?=\s|[:·-])/iu.test(target.title))throw Error('Destination not verified');
      const posted=await telegram(image.method,{chat_id:claim.dispatch,[image.key]:image.id,
        caption:(route.test?'ТЕСТ. Выезд не требуется.\n':'')+'Забор №'+saved.number+'\nКлиент №'+route.client+(saved.review?'\nНужно проверить позиции накладной.':'')});
      if(Number.isSafeInteger(posted?.message_id))outcome='sent';
    }catch(error){if([400,403].includes(error.code))outcome='failed';}
    await site('/waybill/result',{chatId,pickupId:saved.id,outcome}).catch(()=>{});
    if(outcome!=='sent')await telegram('sendMessage',{chat_id:chat.id,text:'Забор №'+saved.number+' сохранён на сайте. Передача в группу «Забор» не подтверждена.',reply_parameters:{message_id:msg.message_id}}).catch(()=>{});
    return true;
  }
  async function discover({chat,from}){
    if(!['group','supergroup'].includes(chat?.type)||!groupIdValid(String(chat.id)))return;
    const group=await site('/waybill/discovery-state',{chatId:String(chat.id)}).catch(()=>null);
    if(!group?.allowed)return;
    const info=await telegram('getChat',{chat_id:chat.id}).catch(()=>null);
    if(!info||String(info.id)!==String(chat.id))return;
    const avatar=info.photo?.big_file_id?await download(info.photo.big_file_id).catch(()=>null):null;
    const result=await site('/waybill/suggest',{chatId:String(chat.id),title:info.title||chat.title||'',photo:avatar}).catch(()=>null);
    // Suggestions never grant access or choose a destination. Already bound groups keep their binding.
    if(result?.suggestion&&group.owner)await telegram('sendMessage',{chat_id:group.owner,text:'Новая группа «'+String(info.title||'').slice(0,120)+'». '+result.suggestion}).catch(()=>{});
  }
  return {handle,discover};
}
