import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';

export const CONTEXT_PILOT_CHAT='-1005738163892';
export const CONTEXT_PILOT_CLIENT='99001';
const day=24*60*60*1000;
export const CONTEXT_RETENTION=14*day;
const maxMemory=600;
const maxIncomingAge=24*60*60*1000;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const escapePattern=v=>v.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

export function scrubGroupText(value,limit=800){
  if(typeof value!=='string')return '';
  return value.replace(/[\x00-\x1f\x7f]+/g,' ')
    .replace(/\b(?:https?:\/\/|www\.|t\.me\/)[^\s]+/giu,'[ссылка]')
    .replace(/\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/giu,'[почта]')
    .replace(/@[\p{L}\p{N}_]{3,}/gu,'[пользователь]')
    .replace(/(?:пароль|токен|api[ -]?key|ключ доступа|код входа)\s*[:=]\s*\S+/giu,'[секрет]')
    .replace(/\b(?:\d{5,}:[\w-]{15,}|sk-[\w-]{12,})\b/gu,'[секрет]')
    .replace(/(?:\+?\d[ ()-]*){8,}/gu,'[номер скрыт]')
    .replace(/\s+/gu,' ').trim().slice(0,limit);
}
const threadOf=m=>Number.isSafeInteger(m?.message_thread_id)?m.message_thread_id:0;
const textOf=m=>m?.text??m?.caption??'';
const hasPhoto=msg=>Array.isArray(msg?.photo)&&msg.photo.length>0;
const failedPhoto='Фото получено, но содержимое не удалось надёжно распознать.';
const wantsLatestPhoto=question=>/последн|свеж|самое новое|только что/iu.test(question)&&
  /фото|сним|картин|изображ|скрин|накладн/iu.test(question);
const trimMemory=(previous,{scope,since},now)=>previous?.scope===scope&&previous?.since===since?
  (previous.messages??[]).filter(x=>x&&Number.isSafeInteger(x.at)&&x.at>=now-CONTEXT_RETENTION&&x.at>=since).slice(-maxMemory):[];
const moscowDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'});
const tokens=text=>(text.toLocaleLowerCase('ru').match(/[a-zа-яё\d]{3,}/gu)??[])
  .filter(word=>!['что','было','какое','какие','покажи','напомни','которое','фото','накладная','накладной','пожалуйста'].includes(word));
function wantedDay(question,now){
  if(/позавчера/iu.test(question))return moscowDay.format(now-2*day);
  if(/вчера/iu.test(question))return moscowDay.format(now-day);
  const ago=question.match(/(?:^|\s)(\d{1,2})\s+(?:день|дня|дней)\s+назад/iu);
  if(ago&&Number(ago[1])<=14)return moscowDay.format(now-Number(ago[1])*day);
  const printed=question.match(/(?:^|\s)(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?(?![\d.])/u);
  if(!printed)return '';
  const [,d,m,y]=printed,current=moscowDay.format(now).slice(0,4);
  const iso=(y??current)+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0');
  if(iso>moscowDay.format(now)&&!y)return (Number(current)-1)+iso.slice(4);
  return iso;
}
// Send recent turns and only a few relevant older records; never send the whole memory file.
export function groupContextRecall(memory,{thread,question='',quote='',now=Date.now(),skipId}){
  const needle=question+' '+quote, date=wantedDay(needle,now), terms=[...new Set(tokens(needle))].slice(0,10);
  const wantPhoto=/фото|сним|картин|изображ|скрин|накладн/iu.test(needle);
  const eligible=memory.filter(x=>x.thread===thread&&x.id!==skipId&&x.at>=now-CONTEXT_RETENTION);
  const focus=date?eligible.filter(x=>moscowDay.format(x.at)===date):eligible;
  const scored=focus.map(x=>{
    const words=tokens(x.text);
    const matches=terms.filter(t=>words.some(w=>t===w||Math.min(t.length,w.length)>=5&&t.slice(0,5)===w.slice(0,5))).length;
    return {x,score:matches*3+(wantPhoto&&x.photo?5:0)};
  }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score||b.x.at-a.x.at).slice(0,8).map(x=>x.x);
  const dedup=[...new Set([...scored,...focus.slice(-6)])].sort((a,b)=>a.at-b.at).slice(0,14);
  return {date,recent:dedup.map(x=>({role:x.role,text:scrubGroupText(x.text),at:x.at,photo:x.photo===true})).filter(x=>x.text)};
}
export function makeGroupContextStore(dir){
  const path=resolve(dir,'closed-group-context.json');
  return {
    read:()=>readFile(path,'utf8').then(JSON.parse,error=>{if(error.code==='ENOENT')return null;throw error;}),
    async write(data){
      await mkdir(dirname(path),{recursive:true,mode:0o700});
      await writeFile(path+'.tmp',JSON.stringify(data),{mode:0o600});
      await rename(path+'.tmp',path);
    }
  };
}
export function createClosedGroupContext({site,telegram,store,username,botId,now=Date.now,inspectPhoto}){
  const who=escapePattern(username);
  const tag=new RegExp('(^|[^a-z0-9_])@'+who+'(?![a-z0-9_])','gi');
  const command=new RegExp('^/ai(?:@'+who+')?(?:\\s|$)','i');
  let gate,expires=0,tail=Promise.resolve();
  async function binding(fresh){
    if(!fresh&&now()<expires)return gate;
    const r=await site('/ai/pilot',{chatId:CONTEXT_PILOT_CHAT,mode:'state'}).catch(()=>null);
    gate=r?.active&&r.code===CONTEXT_PILOT_CLIENT&&uuid.test(r.scope)&&Number.isSafeInteger(r.since)?r:null;
    expires=now()+15_000;return gate;
  }
  async function readPhoto(photo,scope){
    if(!photo||!inspectPhoto)return '';
    let timeout;
    try{
      return scrubGroupText(await Promise.race([inspectPhoto(photo,scope),new Promise(resolve=>{timeout=setTimeout(()=>resolve(''),9000);})]),600);
    }catch{return '';}
    finally{clearTimeout(timeout);}
  }
  async function handle(update){
    const m=update?.message,at=m?.date*1000;
    if(String(m?.chat?.id)!==CONTEXT_PILOT_CHAT||!m?.from||m.from.is_bot||m.sender_chat||m.forward_origin||
       !Number.isSafeInteger(m.message_id)||!Number.isSafeInteger(at)||at<now()-maxIncomingAge||at>now()+5000)return false;
    const source=textOf(m),mentioned=Boolean(source.match(tag)),reply=m.reply_to_message;
    const directed=command.test(source)||mentioned||String(reply?.from?.id??'')===String(botId);
    if(source.startsWith('/')&&!command.test(source))return false;
    if(!source.trim()&&!hasPhoto(m)&&!directed)return false;
    const access=await binding(directed);
    if(!access||at<Math.floor(access.since/1000)*1000)return false;
    if(directed&&at<now()-120_000)return true;
    const since=Math.floor(access.since/1000)*1000,scope=access.scope,thread=threadOf(m);
    let memory=trimMemory(await store.read(),{scope,since},now());
    if(memory.some(x=>x.id===m.message_id&&x.role==='user'))return directed;
    const question=scrubGroupText(source.replace(command,'').replace(tag,'$1'));
    const photo=hasPhoto(m)?m:hasPhoto(reply)&&!reply.forward_origin&&threadOf(reply)===thread?reply:null;
    if(!directed){
      const content=scrubGroupText(source);
      const photoNote=hasPhoto(m)?await readPhoto(m,scope)||failedPhoto:'';
      if(content||photoNote){
        memory.push({id:m.message_id,role:'user',thread,at,photo:hasPhoto(m),photoNote,text:scrubGroupText([content,photoNote].filter(Boolean).join(' '))});
        await store.write({scope,since,messages:memory.slice(-maxMemory)});
      }
      return false;
    }
    const quote=scrubGroupText(reply&&!reply.forward_origin&&threadOf(reply)===thread?textOf(reply):'');
    const {recent,date:recallDate}=groupContextRecall(memory,{thread,question,quote,now:now(),skipId:reply?.message_id});
    const sameThread=memory.filter(x=>x.thread===thread&&x.role==='user'&&x.photo&&x.id!==m.message_id);
    const citedPhoto=reply&&!reply.forward_origin&&threadOf(reply)===thread?sameThread.find(x=>x.id===reply.message_id):null;
    const latestPhoto=!reply&&!recallDate&&wantsLatestPhoto(question)?sameThread.sort((a,b)=>b.at-a.at||b.id-a.id)[0]:null;
    const selectedPhoto=hasPhoto(m)?null:citedPhoto||latestPhoto;
    const storedNote=selectedPhoto?.photoNote??selectedPhoto?.text;
    const photoText=(storedNote&&storedNote!==failedPhoto?storedNote:'')||
      (photo?await readPhoto(photo,scope)||failedPhoto:storedNote||'');
    // Record the incoming event to prevent replay on a bot restart. Do not retain attachment bytes or identifiers.
    const saveText=(question||'Упомянули помощника.')+(quote?' Ответ на сообщение: '+quote:'')+(photoText?' '+photoText:'');
    memory.push({id:m.message_id,role:'user',thread,at,photo:hasPhoto(m),photoNote:hasPhoto(m)?photoText:'',text:scrubGroupText(saveText)});
    await store.write({scope,since,messages:memory.slice(-maxMemory)});
    const result=await site('/ai/group-context',{chatId:CONTEXT_PILOT_CHAT,scope,question,quote,photoText,recent:photoText?[]:recent,recallDate}).catch(()=>null);
    const answer=scrubGroupText(result?.answer,1800)||'Не получилось получить ответ. Можете повторить вопрос чуть позже?';
    await telegram('sendMessage',{chat_id:CONTEXT_PILOT_CHAT,text:answer,reply_parameters:{message_id:m.message_id},...(thread?{message_thread_id:thread}:{})});
    memory.push({id:m.message_id,role:'assistant',thread,at:now(),text:answer});
    await store.write({scope,since,messages:memory.slice(-maxMemory)});
    return true;
  }
  return update=>{
    if(String(update?.message?.chat?.id)!==CONTEXT_PILOT_CHAT)return Promise.resolve(false);
    const job=tail.catch(()=>{}).then(()=>handle(update));
    tail=job;return job;
  };
}
