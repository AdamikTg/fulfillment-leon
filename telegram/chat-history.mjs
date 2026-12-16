import { OWNER } from './command.mjs';
import { desktopHistory,historyMessage,summarizeHistory } from './history-import.mjs';

export const historyFileBytes=12_000_000;
const key=(text,action)=>({text,callback_data:'hist:'+action});
const ownerMenu=[[key('📥 Подключённые чаты','menu:'+OWNER)]];
const confirm=(step,chat)=>[[key('✅ Да',step+'y:'+chat),key('Нет',step+'n:'+chat)]];

export function createChatHistory({telegram,site,download}) {
  let reply;
  const api=(path,chat,data={})=>site('/history'+path,{...data,chat,senderId:OWNER});
  const send=(text,keys,force)=>telegram('sendMessage',{
    chat_id:OWNER,text,...(force?{reply_markup:{force_reply:true,selective:true}}:keys?{reply_markup:{inline_keyboard:keys}}:{}),
  });
  const business=async id=>{
    if (!id) return false;
    const link=await telegram('getBusinessConnection',{business_connection_id:id}).catch(()=>null);
    return link?.is_enabled===true && String(link.user?.id)===OWNER;
  };
  async function observe(msg) {
    const chat=String(msg.chat?.id);
    const connection=msg.business_connection_id;
    if (msg.chat?.type!=='private'||chat===OWNER||msg.from?.is_bot||String(msg.from?.id)!==chat&&String(msg.from?.id)!==OWNER) return;
    if (!await business(connection)) return;
    const displayName=[msg.chat.first_name,msg.chat.last_name].filter(Boolean).join(' ').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,160);
    const label=msg.chat.username?'@'+msg.chat.username:displayName||'Telegram ID '+chat;
    if (String(msg.from.id)===OWNER) {
      const current=await api('/status',chat).catch(()=>null);
      if (current?.consent!=='ready'||current.connection_id!==connection) return;
    }
    const observed=await api('/observe',chat,{label,displayName,connection});
    if (observed.prompt) {
      await send('👤 '+label+' ваш клиент?',confirm('client',chat));
    } else if (observed.consent==='ready' && !msg.forward_origin) {
      const result=historyMessage({id:msg.message_id,text:msg.text||msg.caption,unix:msg.date,media:msg.document||msg.photo});
      if (result.entries.length||result.gap) {
        const messages=result.entries.length?[{id:result.id,entries:result.entries}]:[];
        await api('/draft',chat,{connection,messages,gap:result.gap});
      }
    }
  }

  async function candidates(chat,query) {
    const {clients,more}=await api('/candidates',chat,query?{query}:{});
    const names=clients.map(client=>[key(client.name.slice(0,42)+(client.inn?' · '+client.inn:''),'pick:'+chat+':'+client.id)]);
    return send('👤 '+(clients.length?'Выберите точную карточку клиента.':'Точного совпадения не найдено.')+
      (more?' Уточните название или ИНН.':''),[...names,[key('🔎 Поиск карточки','search:'+chat)],...ownerMenu]);
  }
  async function filePrompt(chat) {
    const record=await api('/status',chat);
    if (record.consent!=='ready'||!await business(record.connection_id)) return send('Доступ к этому чату отключён.');
    const sent=await send('📥 В Telegram Desktop откройте только чат с '+record.label+
      ', выберите «Экспорт истории чата» и формат JSON. Отключите файлы и медиа, если они не нужны. Ответьте на это сообщение файлом result.json. Размер до 12 МБ.',null,true);
    reply={chat,kind:'file',message:sent?.message_id,expires:Date.now()+1_800_000};
  }
  async function report(chat,page=0) {
    const evidence=[];
    let chunk=await api('/report',chat);
    const {name,gap}=chunk;
    for (;;) {
      evidence.push(...chunk.evidence);
      if (!chunk.after) break;
      chunk=await api('/report',chat,{after:chunk.after});
    }
    const result=summarizeHistory(evidence,gap);
    const pages=[];
    for (const line of result.lines) {
      if (!pages.length || pages.at(-1).length+line.length>3200) pages.push(line);
      else pages[pages.length-1]+='\n\n'+line;
    }
    const links=[...(page>0?[[key('⬅️ Предыдущая','report:'+chat+':'+(page-1))]]:[]),
      ...(page<pages.length-1?[[key('➡️ Следующие записи','report:'+chat+':'+(page+1))]]:[]),
      [key('📥 Загрузить JSON','file:'+chat)],...ownerMenu];
    if (!page) await send((name+'\n\n'+result.summary).slice(0,3900),pages.length?undefined:links);
    if (pages.length) await send((page+1)+'/'+pages.length+'\n\n'+(pages[page]||''),links);
  }
  async function action(kind,chat,extra) {
    if (kind==='menu') {
      const {chats}=await api('/list',OWNER);
      return send('📥 Импорт истории\n'+(chats.length?'Выберите чат.':'Подключите в «Автоматизациях» Telegram только выбранный чат.'),
        chats.map(c=>[key(c.label.slice(0,46),'chat:'+c.chat_id)]));
    }
    const record=await api('/status',chat);
    if (!await business(record.connection_id)) return send('Доступ к этому чату отключён.');
    if (kind==='chat') {
      if (record.consent==='asked') return send('👤 '+record.label+' ваш клиент?',confirm('client',chat));
      if (record.consent==='select') return candidates(chat);
      if (record.consent==='verify') return send('📥 Загрузить поставки и историю этого клиента?',confirm('load',chat));
      if (record.consent==='ready') return report(chat);
    }
    if (kind==='clienty'||kind==='clientn') {
      await api('/answer',chat,{step:'asked',accept:kind==='clienty'});
      if (kind==='clienty') return candidates(chat);
      return send('Чат пропущен. Переписка не сохранена.');
    }
    if (kind==='pick') {
      const client=await api('/select',chat,{clientId:extra});
      return send('📥 Загрузить поставки и историю этого клиента?\n'+client.name,confirm('load',chat));
    }
    if (kind==='search') {
      const sent=await send('🔎 Ответьте точным названием или ИНН клиента.',null,true);
      reply={chat,kind:'search',message:sent?.message_id,expires:Date.now()+300_000};
      return;
    }
    if (kind==='loady'||kind==='loadn') {
      await api('/answer',chat,{step:'verify',accept:kind==='loady'});
      if (kind==='loady') return filePrompt(chat);
      return send('Импорт отменён. Переписка не сохранена.');
    }
    if (kind==='file') return filePrompt(chat);
    if (kind==='report' && /^\d{1,4}$/.test(extra)) return report(chat,Number(extra));
  }
  async function importFile(message,current) {
    if (!message.document?.file_name?.toLowerCase().endsWith('.json')||message.document.file_size>historyFileBytes) {
      return send('Прикрепите JSON выбранного чата размером до 12 МБ.');
    }
    const record=await api('/status',current.chat);
    if (record.consent!=='ready'||!await business(record.connection_id)) return send('Импорт этого чата недоступен.');
    let parsed;
    try {
      const raw=Buffer.from(await download(message.document.file_id,historyFileBytes),'base64');
      if (raw.length>historyFileBytes) throw Error();
      parsed=desktopHistory(JSON.parse(raw.toString('utf8').replace(/^\uFEFF/,'')),current.chat,OWNER);
    } catch { return send('Файл не прочитан. Выгрузите именно выбранный личный чат в JSON и повторите.'); }
    const {messages,gap}=parsed;
    let added=0;
    for (let offset=0;offset<Math.max(messages.length,1);offset+=20) {
      const result=await api('/draft',current.chat,{connection:record.connection_id,messages:messages.slice(offset,offset+20),gap});
      added+=result.added;
      if (result.truncated) break;
    }
    await send('Новых сообщений с подтверждениями: '+added+'. Повторные сообщения не добавляются.');
    await report(current.chat);
  }

  return async function handle(update) {
    if (update.business_connection) return true;
    if (update.business_message) {
      await observe(update.business_message).catch(()=>{console.error('Не удалось обработать событие подключённого чата.');});
      return true;
    }
    const query=update.callback_query;
    const message=query?.message??update.message;
    const from=query?.from??message?.from;
    const callback=query?.data?.startsWith('hist:');
    const current=reply;
    const isOwner=message?.chat?.type==='private'&&String(message.chat.id)===OWNER&&String(from?.id)===OWNER;
    const isReply=!query&&isOwner&&current?.expires>Date.now()&&current.message&&message.reply_to_message?.message_id===current.message;
    if (!callback&&!isReply) return false;
    if (callback) await telegram('answerCallbackQuery',{
      callback_query_id:query.id,...(!isOwner?{text:'Действие доступно только владельцу.'}:{}),
    }).catch(()=>{});
    if (!isOwner) return true;
    try {
      if (callback) await action(...query.data.split(':').slice(1));
      else if (current.kind==='file') await importFile(message,current);
      else if (message.text) await candidates(current.chat,message.text.trim());
    } catch { await send('Действие недоступно или подтверждение устарело. Откройте «Подключённые чаты».',ownerMenu); }
    return true;
  };
}
