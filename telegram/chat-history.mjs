import { OWNER } from './command.mjs';
import { desktopHistory,historyMessage,summarizeHistory } from './history-import.mjs';

export const historyFileBytes=12_000_000;
const key=(text,action)=>({text,callback_data:'hist:'+action});
const ownerMenu=[[key('📥 Подключённые чаты','menu:'+OWNER)]];
const confirm=(step,chat)=>[[key('✅ Да',step+'y:'+chat),key('Нет',step+'n:'+chat)]];

export function createChatHistory({telegram,site,download,username=''} ) {
  let reply,pendingChoice;
  const examples=new Map();
  const api=(path,chat,data={})=>site('/history'+path,{...data,chat,senderId:OWNER});
  const send=(text,keys,force)=>telegram('sendMessage',{
    chat_id:OWNER,text,...(force?{reply_markup:{force_reply:true,selective:true}}:keys?{reply_markup:{inline_keyboard:keys}}:{}),
  });
  const business=async id=>{
    if (!id) return false;
    const link=await telegram('getBusinessConnection',{business_connection_id:id}).catch(()=>null);
    return link?.is_enabled===true && String(link.user?.id)===OWNER;
  };
  const groupChat=chat=>['group','supergroup'].includes(chat?.type);
  const confirmLoad=chat=>chat.startsWith('-') ? 'Привязать группу к клиенту? Журнал будет сохранять новые сообщения о товаре. По /zabor участники группы смогут узнать этапы и количество по его заявкам.' : '📥 Загрузить поставки и историю в «Забор товара»?';
  const canAccess=record=>String(record.chat_id).startsWith('-') ?
    record.connection_id==='group:'+record.chat_id : business(record.connection_id);
  async function observeGroup(msg) {
    if (!groupChat(msg?.chat) || !msg.from || msg.from.is_bot || msg.sender_chat || msg.forward_origin) return;
    const chat=String(msg.chat.id);
    const link=msg.chat.username ? 'https://t.me/'+msg.chat.username+'/'+msg.message_id :
      chat.startsWith('-100') ? 'https://t.me/c/'+chat.slice(4)+'/'+msg.message_id : null;
    const result=historyMessage({id:msg.message_id,text:msg.text||msg.caption,unix:msg.date,media:msg.document||msg.photo,link});
    result.entries=result.entries.filter(entry=>!['opening','planned'].includes(entry.kind));
    if (!result.entries.length) return;
    const record=await api('/status',chat).catch(error=>{if(error.code===409)return null;throw error;});
    if (record?.consent!=='ready' || !await canAccess(record)) return;
    await saveEvidence(chat,record.connection_id,result);
  }
  async function observe(msg) {
    const chat=String(msg.chat?.id);
    const connection=msg.business_connection_id;
    if (msg.chat?.type!=='private'||chat===OWNER||msg.from?.is_bot||String(msg.from?.id)!==chat&&String(msg.from?.id)!==OWNER) return;
    if (msg.forward_origin) return;
    const result=historyMessage({id:msg.message_id,text:msg.text||msg.caption,unix:msg.date,media:msg.document||msg.photo});
    if (!result.entries.some(entry=>entry.kind!=='opening')||!await business(connection)) return;
    const displayName=[msg.chat.first_name,msg.chat.last_name].filter(Boolean).join(' ').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,160);
    const label=msg.chat.username?'@'+msg.chat.username:displayName||'Telegram ID '+chat;
    if (result.entries.every(entry=>entry.kind==='planned'||entry.kind==='opening')) {
      const current=await api('/status',chat).catch(()=>null);
      if (current?.consent!=='ready'||current.connection_id!==connection) return;
    }
    const observed=await api('/observe',chat,{label,displayName,connection});
    if (observed.prompt) {
      examples.set(chat,result);
      if (examples.size>20) examples.delete(examples.keys().next().value);
      await send('👤 Это ваш клиент? '+label+'\nПример: «'+result.entries.find(entry=>entry.kind!=='opening').excerpt+'»',confirm('client',chat));
    } else if (observed.consent==='ready') {
      const saved=await saveEvidence(chat,connection,result);
      if (saved.added && saved.attached<result.entries.filter(entry=>entry.kind!=='opening').length) {
        await send('📥 Есть черновик из чата '+label+'. Выберите заявку для привязки.',
          [[key('Открыть черновики','report:'+chat+':0')]]);
      }
    }
  }

  const saveEvidence=(chat,connection,result)=>api('/draft',chat,{connection,
    messages:[{id:result.id,entries:result.entries}],gap:result.gap});

  async function groupNumber(chat,label,hint='') {
    const sent=await send((hint?hint+'\n':'')+'Группа «'+label+'». Ответьте внутренним номером клиента, например 26.',null,true);
    reply={chat,label,kind:'group-number',message:sent?.message_id,expires:Date.now()+900_000};
  }
  async function bindNumber(current,raw,clientId=null) {
    const number=raw.trim();
    if(!/^(?:(?:№|#|номер\s+)\s*)?\d{1,10}$/iu.test(number)||!/[1-9]/u.test(number))
      return groupNumber(current.chat,current.label,'Нужен номер без имени и лишних символов.');
    const {status,name,number:confirmed,clients}=await api('/bind-number',current.chat,{number,...(clientId?{clientId}:{})});
    reply=undefined;pendingChoice=undefined;
    if(status==='ambiguous'&&Array.isArray(clients)&&clients.length>1){
      pendingChoice={...current,number,clients:clients.map(c=>c.id),expires:Date.now()+300_000};
      return send('Номер '+confirmed+' найден в нескольких карточках. Выберите конкретного клиента.',[...clients.map(c=>[key(c.name.slice(0,42)+(c.code?' · №'+c.code:' · номер в названии'),'card:'+current.chat+':'+c.id)]),...ownerMenu]);
    }
    if(status==='bound'||status==='ready')
      return send('Группа «'+current.label+'» подключена к клиенту №'+confirmed+' ('+name+'). В группе можно использовать /ai и /zabor.',ownerMenu);
    if(status==='not_found'||status==='ambiguous')return groupNumber(current.chat,current.label,status==='ambiguous'?
      'Такой номер указан у нескольких клиентов. Уточните номер на сайте. Ничего не привязал.':
      'Клиента с таким номером не нашёл. Ничего не привязал.');
    return send(status==='already_bound'?'У этой группы уже выбран другой клиент. Чтобы не перепутать данные, я ничего не изменил.':
      'Группа недоступна для подключения.',ownerMenu);
  }
  async function candidates(chat,query) {
    const {clients,more}=await api('/candidates',chat,query?{query}:{});
    const names=clients.map(client=>[key(client.name.slice(0,42)+(client.code?' · №'+client.code:''),'pick:'+chat+':'+client.id)]);
    return send('👤 '+(clients.length?'Выберите точную карточку клиента.':'Точного совпадения не найдено.')+
      (more?' Уточните внутренний номер или имя и фамилию.':''),[...names,[key('🔎 Поиск карточки','search:'+chat)],...ownerMenu]);
  }
  async function filePrompt(chat) {
    const record=await api('/status',chat);
    if (chat.startsWith('-')) return send('Новые сообщения появятся после подключения группы. Старую переписку этот режим не загружает.',ownerMenu);
    if (record.consent!=='ready'||!await canAccess(record)) return send('Доступ к этому чату отключён.');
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
    for (let i=0;i<result.lines.length;i+=6) pages.push(result.lines.slice(i,i+6));
    const items=result.items.slice(page*6,page*6+6);
    const bind=items.flatMap((item,i)=>item.linked||item.kind==='opening'?[]:
      [[key('🔗 Привязать запись '+(i+1),'bind:'+chat+':'+item.id+':'+item.position)]]);
    const links=[...bind,...(page>0?[[key('⬅️ Предыдущая','report:'+chat+':'+(page-1))]]:[]),
      ...(page<pages.length-1?[[key('➡️ Следующие записи','report:'+chat+':'+(page+1))]]:[]),
      ...(chat.startsWith('-')?[]:[[key('📥 Загрузить JSON','file:'+chat)]]),...ownerMenu];
    if (!page) await send((name+'\n\n'+result.summary).slice(0,3900),pages.length?undefined:links);
    if (pages.length) await send((page+1)+'/'+pages.length+'\n\n'+(pages[page]||[]).map((line,i)=>
      (i+1)+'. '+line+(items[i].linked?'\nИз переписки · заявка №'+items[i].linked:'\nЧерновик')).join('\n\n'),links);
  }
  async function action(kind,chat,extra,index,number) {
    if (kind==='menu') {
      pendingChoice=undefined;
      const {chats}=await api('/list',OWNER);
      return send('📥 Импорт истории\n'+(chats.length?'Выберите чат.':'Вам не нужно вступать в группу. Попросите её администратора добавить бота, если его ещё нет, и отправить /zabor_setup'+(username?'@'+username:'')+'. Администратор передаст вам код. Отправьте полученную команду /group_accept в этот личный чат, затем выберите клиента в «Подключённых чатах».'),
        chats.map(c=>[key(c.label.slice(0,46),'chat:'+c.chat_id)]));
    }
    const record=await api('/status',chat);
    if (!await canAccess(record)) return send('Доступ к этому чату отключён.');
    if (kind==='card') {
      const choice=pendingChoice;
      if(!choice||choice.chat!==chat||choice.expires<=Date.now()||!choice.clients.includes(extra))return send('Выбор устарел. Откройте подключённые чаты заново.',ownerMenu);
      return bindNumber(choice,choice.number,extra);
    }
    if (kind==='chat') {
      pendingChoice=undefined;
      if(chat.startsWith('-')&&['asked','select'].includes(record.consent))return groupNumber(chat,record.label);
      if (record.consent==='asked') return send('👤 Это ваш клиент? '+record.label,confirm('client',chat));
      if (record.consent==='select') return candidates(chat);
      if (record.consent==='verify') return send(confirmLoad(chat),confirm('load',chat));
      if (record.consent==='ready') return report(chat);
    }
    if (kind==='clienty'||kind==='clientn') {
      await api('/answer',chat,{step:'asked',accept:kind==='clienty'});
      if (kind==='clienty') return candidates(chat);
      examples.delete(chat);
      return send('Чат пропущен. Переписка не сохранена.');
    }
    if (kind==='pick') {
      const client=await api('/select',chat,{clientId:extra});
      return send(confirmLoad(chat)+'\n'+client.name,confirm('load',chat));
    }
    if (kind==='search') {
      const sent=await send('🔎 Ответьте внутренним номером клиента, например 10, либо именем и фамилией.',null,true);
      reply={chat,kind:'search',message:sent?.message_id,expires:Date.now()+300_000};
      return;
    }
    if (kind==='loady'||kind==='loadn') {
      if (record.consent!=='verify') return send('Подтверждение уже обработано.',ownerMenu);
      if (kind==='loady' && chat.startsWith('-')) {
        await telegram('sendMessage',{chat_id:chat,text:'Бот подключён к истории поставок. Новые сообщения о движении товара могут сохраняться в карточке клиента. Обычная переписка не сохраняется.'});
      }
      await api('/answer',chat,{step:'verify',accept:kind==='loady'});
      const sample=examples.get(chat);
      examples.delete(chat);
      if (kind==='loady') {
        if (sample) await saveEvidence(chat,record.connection_id,sample);
        if (sample) await report(chat);
        if (chat.startsWith('-')) return send('Группа подключена. Новые записи появятся в истории клиента. Старые сообщения не загружаются.',ownerMenu);
        return filePrompt(chat);
      }
      return send('Импорт отменён. Переписка не сохранена.');
    }
    if (kind==='bind') {
      const {orders}=await api('/orders',chat,{message:extra,position:Number(index)});
      return send('🔗 Выберите заявку клиента.',[...orders.map(item=>
        [key('№'+item.number,'put:'+chat+':'+extra+':'+index+':'+item.number)]),
        [key('Указать номер','number:'+chat+':'+extra+':'+index)]]);
    }
    if (kind==='number') {
      const sent=await send('Ответьте номером заявки этого клиента.',null,true);
      reply={chat,kind:'number',record:extra,position:Number(index),message:sent?.message_id,expires:Date.now()+300_000};
      return;
    }
    if (kind==='put') {
      await api('/link-record',chat,{message:extra,position:Number(index),number});
      return report(chat);
    }
    if (kind==='file') return filePrompt(chat);
    if (kind==='report' && /^\d{1,4}$/.test(extra)) return report(chat,Number(extra));
  }
  async function importFile(message,current) {
    if (!message.document?.file_name?.toLowerCase().endsWith('.json')||message.document.file_size>historyFileBytes) {
      return send('Прикрепите JSON выбранного чата размером до 12 МБ.');
    }
    const record=await api('/status',current.chat);
    if (current.chat.startsWith('-')||record.consent!=='ready'||!await canAccess(record)) return send('Импорт этого чата недоступен.');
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

  async function handle(update) {
    if (update.business_connection) return true;
    if (update.business_message) {
      await observe(update.business_message).catch(()=>{console.error('Не удалось обработать событие подключённого чата.');});
      return true;
    }
    if (groupChat(update.message?.chat) && !update.message?.text?.startsWith('/')) {
      await observeGroup(update.message).catch(()=>console.error('Не удалось обработать запись клиентской группы.'));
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
      else if(current.kind==='group-number'&&message.text)await bindNumber(current,message.text);
      else if (current.kind==='number' && message.text) {
        const record=await api('/status',current.chat);
        if (!await canAccess(record)) return true;
        await api('/link-record',current.chat,{message:current.record,position:current.position,number:message.text.trim().replace(/^№\s*/,'')});
        reply=undefined;
        await report(current.chat);
      } else if (message.text) await candidates(current.chat,message.text.trim());
    } catch { await send('Действие недоступно или подтверждение устарело. Откройте «Подключённые чаты».',ownerMenu); }
    return true;
  }
  handle.registerGroup=async (group,{notify=true}={})=>{
    const chat=String(group.id);
    const label=(group.title||('Группа '+chat)).replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,160);
    const status=await api('/register-group',chat,{label}).catch(error=>{if(error.code===409)return null;throw error;});
    if (!status || status.consent==='no') return false;
    if (notify && status.prompt) await send('👥 Это группа вашего клиента? '+label+
      '\nЕсли да, выберите карточку и отдельно подтвердите сбор новых сообщений о товаре.',confirm('client',chat)).catch(error=>{
        if(![400,403].includes(error.code))throw error;
      });
    return true;
  };
  return handle;
}
