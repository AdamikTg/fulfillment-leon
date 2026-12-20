import { OWNER,parseCommand } from './command.mjs';
import { describeHistory } from './client-history.mjs';
import { pickupQuantity,pickupStatuses,pickupDisplayStage,pickupNextStage } from './pickup-fields.mjs';

const labels=['🚚 К забору','📥 К приёмке','📦 К отгрузке','✅ Завершённые'];
const steps=['🚚 Подтвердить забор','📥 Принять на склад','📦 Подтвердить отгрузку'];
const prompts=[
  'Ответьте количеством и единицей. Комментарий можно добавить через «;». Пример: 20 коробок; пересчитали на месте.',
  'Ответьте количеством в той же единице, что при заборе. Комментарий можно добавить через «;». Пример: 18; Две коробки не поступили.',
  'Ответьте, куда отправили товар. Формат: адрес; трек-номер; количество: 18; комментарий. Трек-номер, количество и комментарий необязательны. Если трека нет, оставьте поле пустым.',
];
const key=(text,action)=>({text,callback_data:'work:'+action});
const rootKeys=access=>[[key('🔄 Обновить статус','update'),key('📋 Заявки','orders')],
  ...(access.canInvite?[[key('👤 Пригласить клиента','invite')]]:[]),
  ...(access.employee?[[key('Выйти','logout')]]:[])];
const privateUser = (chat,from)=>chat?.type==='private' && chat.id===from?.id && !from.is_bot;

export function createOperator({telegram,site,username}) {
  const waiting=new Map();
  const api=(path,senderId,body={})=>site('/operator'+path,{...body,senderId});
  const send=(chat,text,buttons,force)=>telegram('sendMessage',{
    chat_id:chat,text,...(force?{reply_markup:{force_reply:true,selective:true}}:buttons?{reply_markup:{inline_keyboard:buttons}}:{}),
  });

  async function ask(id,state,text) {
    const prompt=await send(id,text,null,true);
    waiting.set(id,{...state,message:prompt?.message_id,expires:Date.now()+900_000});
  }
  async function show(id,order,access) {
    const stage=pickupDisplayStage(order.stage);
    const text=['📦 Заявка №'+order.number,order.client_name,'Статус: '+pickupStatuses[order.stage],
      order.address?'Место забора: '+order.address:'',
      order.collected?'Забрали '+pickupQuantity(order.quantity)+' '+order.unit: '',
    ].filter(Boolean).join('\n');
    return send(id,text,[...(steps[stage]?[[key(steps[stage],'step:'+stage+':'+order.id)]]:[]),...rootKeys(access)]);
  }
  async function inviteStaff(id,username) {
    const {active,invite}=await api('/staff-invite',id,{username});
    if(active)return '@'+username+' — доступ уже активен.';
    return '@'+username+': https://t.me/'+botUsername+'?start=s_'+invite;
  }
  const botUsername=username;
  async function flow(id,access,action,arg,more) {
    if (action?.startsWith('staff_') && !access.owner) return send(id,'Действие доступно только владельцу.');
    if (action==='staff_add')return ask(id,{action},'Ответьте @username сотрудника. Бот подготовит ссылку только для этого аккаунта.');
    if (action==='staff_list') {
      const {people}=await api('/staff-list',id);
      return send(id,'Сотрудники: '+(people.length?'выберите, чтобы отозвать доступ.':'список пуст.'),[
        ...people.map(p=>[key('@'+p.username+(p.id?' · активен':' · ждёт входа'),'staff_manage:'+p.username)]),
        [key('Добавить права сотрудника','staff_add')],
      ]);
    }
    if(action==='staff_manage')return send(id,'Отозвать или отменить приглашение @'+arg+'?',
      [[key('Отозвать','staff_revoke:'+arg),key('Назад','staff_list')]]);
    if(action==='staff_revoke'){await api('/staff-revoke',id,{username:arg});return flow(id,access,'staff_list');}
    if (action==='grant') {
      const {invite}=await api('/grant',id);
      return send(id,'🔐 Передайте одноразовую ссылку только @LeonPacha01. Доступ откроется после вашего подтверждения.\nhttps://t.me/'+username+'?start=w_'+invite);
    }
    if (action==='approve' || action==='reject') {
      await api('/confirm',id,{candidate:arg,accept:action==='approve'});
      return send(id,action==='approve'?'✅ Доступ подтверждён. Сотрудник может открыть /admin.':'Запрос отклонён.');
    }
    if (action==='revoke') return send(id,'Отозвать рабочий доступ сотрудника?',[[key('Отозвать','revoke_yes'),key('Отмена','menu')]]);
    if (action==='revoke_yes') {
      await api('/revoke',id);
      return send(id,'Рабочий доступ отозван.');
    }
    if (action==='menu') return send(id,'🧰 Рабочая админка',rootKeys(access));
    if (action==='orders') return send(id,'📋 Заявки по этапам',[0,1,2,4].map((stage,i)=>[key(labels[i],'list:'+stage)]));
    if (action==='list') {
      const stage=pickupDisplayStage(arg);
      const {orders,before}=await api('/list',id,{stage,before:more||null});
      const links=orders.map(o=>[key('№'+o.number+' · '+o.client_name.slice(0,40),'open:'+o.id)]);
      if (before) links.push([key('➡️ Следующие','list:'+stage+':'+before)]);
      return send(id,labels[[0,1,2,4].indexOf(stage)]+'\n'+(orders.length?'Выберите заявку.':'Заявок на этом этапе нет.'),[...links,...rootKeys(access)]);
    }
    if (action==='open') return show(id,(await api('/detail',id,{id:arg})).order,access);
    if (action==='step') {
      const {order}=await api('/detail',id,{id:more});
      const stage=pickupDisplayStage(order.stage);
      if (stage!==pickupDisplayStage(arg) || !steps[stage]) return show(id,order,access);
      if(arg==='3') return show(id,order,access);
      return ask(id,{action:'step',order},steps[stage]+'\n'+prompts[stage]);
    }
    if (action==='invite'||action==='update') return ask(id,{action,inviteOnly:action==='invite'},'👤 Ответьте внутренним номером клиента, например 10, либо именем и фамилией.');
    if (action==='client') {
      const {name,orders,before}=await api('/client-orders',id,{clientId:arg,before:more||null});
      const links=orders.map(o=>[key('№'+o.number+' · '+pickupStatuses[o.stage],'open:'+o.id)]);
      if(before) links.push([key('➡️ Следующие','client:'+arg+':'+before)]);
      return send(id,'👤 '+name+'\n'+(orders.length?'Выберите активную заявку.':'Активных заявок нет.'),
        [...links,[key('🕓 История клиента','history:'+arg)],...rootKeys(access)]);
    }
    if (action==='history') {
      const page=Number(more||0);
      const result=await api('/client-history',id,{clientId:arg,page});
      const lines=result.entries.map(item=>{
        const row=describeHistory(item);
        return [row.date+' · '+row.heading,row.source,row.details.slice(0,320),row.link].filter(Boolean).join('\n');
      });
      return send(id,'🕓 История клиента · '+result.name+'\n\n'+(lines.join('\n\n')||'Записей пока нет.'),[
        ...(page?[[key('⬅️ Предыдущие','history:'+arg+':'+(page-1))]]:[]),
        ...(result.next!==null?[[key('➡️ Следующие','history:'+arg+':'+result.next)]]:[]),
        [key('К заявкам клиента','client:'+arg)],...rootKeys(access),
      ]);
    }
    if (action==='link') {
      const {url}=await api('/invite',id,{clientId:arg});
      return send(id,'🔗 Одноразовая ссылка клиента, действует 24 часа:\n'+url,rootKeys(access));
    }
    return send(id,'Откройте /admin и повторите действие.');
  }
  async function reply(id,state,text,access) {
    if (state.action==='staff_add') {
      if(!access.owner)return;
      const name=/^@?([a-z][a-z0-9_]{4,31})$/i.exec(text)?.[1];
      if(!name)return ask(id,state,'Пришлите один Telegram @username, без ссылки.');
      waiting.delete(id);
      return send(id,'Передайте ссылку только сотруднику. Она действует 24 часа.\n'+await inviteStaff(id,name));
    }
    if (state.action==='invite'||state.action==='update') {
      const {clients,more}=await api('/clients',id,{query:text,inviteOnly:state.inviteOnly});
      waiting.delete(id);
      return send(id,clients.length ? '👤 Выберите клиента.'+(more?' Уточните внутренний номер или имя и фамилию, если нужного клиента нет в списке.':'') :
        'Клиенты с таким номером или именем не найдены.',[
          ...clients.map(c=>[key(c.name.slice(0,38)+(c.code?' · №'+c.code:''),(state.inviteOnly?'link:':'client:')+c.id)]),...rootKeys(access),
        ]);
    }
    const {order}=state, stage=pickupNextStage(order.stage);
    const [main,...extra]=text.split(';').map(part=>part.trim());
    const amount=/^(\d+(?:[.,]\d+)?)\s+(.+)$/u.exec(main);
    const loaded=stage===4 ? /^количество\s*:\s*(.*)$/iu.exec(extra[1]||'') : null;
    const data=stage===1 ? {quantity:amount?.[1],unit:amount?.[2],comment:extra.join('; ')} :
      stage===2 ? {quantity:main,comment:extra.join('; ')} :
      {destination:main,tracking:extra[0]||'',...(loaded?{loadedQuantity:loaded[1]||'0'}:{}),comment:extra.slice(loaded?2:1).join('; ')};
    try {
      await api('/'+order.id+(stage===1?'/collect':'/stage'),id,{...data,stage});
    } catch (error) {
      if (error.code===422) return ask(id,state,'Проверьте данные.\n'+prompts[pickupDisplayStage(order.stage)]);
      if (error.code!==409) throw error;
    }
    waiting.delete(id);
    return show(id,(await api('/detail',id,{id:order.id})).order,access);
  }

  return async function handle(update) {
    const query=update.callback_query;
    const message=query?.message ?? update.message;
    const from=query?.from ?? message?.from;
    const id=String(from?.id);
    const action=query?.data?.startsWith('work:')?query.data.split(':').slice(1):null;
    const command=query?null:parseCommand(message?.text,username);
    const invite=command?.name==='start' && command.args.startsWith('w_') ? command.args.slice(2) : null;
    const staffInvite=command?.name==='start' && command.args.startsWith('s_') ? command.args.slice(2) : null;
    const state=waiting.get(id);
    const text=message?.text?.trim();
    const isReply=!query && state && state.expires>Date.now() && text && state.message &&
      message.reply_to_message?.message_id===state.message;
    if (!action && !invite && !staffInvite && !isReply && !(command?.name==='admin' && id!==OWNER)) return false;
    if (!privateUser(message?.chat,from)) {
      if (action) await telegram('answerCallbackQuery',{callback_query_id:query.id,text:'Откройте личный чат с ботом.'});
      return Boolean(action||invite||staffInvite);
    }
    if (action) await telegram('answerCallbackQuery',{callback_query_id:query.id}).catch(()=>{});
    try {
      if(staffInvite) {
        await api('/staff-claim',id,{username:from.username,invite:staffInvite});
        const access=await api('/access',id);
        await send(id,'Рабочий доступ активирован. Счета работают в подключённых группах, заборы в /admin.');
        await flow(id,access,'menu');
        return true;
      }
      if (invite) {
        await api('/claim',id,{username:from.username,invite});
        await send(OWNER,'🔐 @'+from.username+' запросил рабочий доступ. Telegram ID: '+id+'. Подтвердить аккаунт?',
          [[key('✅ Да','approve:'+id),key('Нет','reject:'+id)]]);
        await send(id,'Запрос передан владельцу. После подтверждения откройте /admin.');
        return true;
      }
      if (isReply && state.action==='password') {
        waiting.delete(id);
        await telegram('deleteMessage',{chat_id:id,message_id:message.message_id}).catch(()=>{});
        await api('/login',id,{password:message.text});
        await flow(id,await api('/access',id),'menu');
        return true;
      }
      const access=await api('/access',id);
      if (action?.[0]==='login') {
        if (access.allowed) await flow(id,access,'menu');
        else await ask(id,{action:'password'},'🔐 Ответьте на это сообщение паролем сотрудника.');
        return true;
      }
      if (action?.[0]==='logout') {
        await api('/logout',id);
        waiting.delete(id);
        await send(id,'Вы вышли.',[[key('Я сотрудник','login')]]);
        return true;
      }
      if (!access.allowed) {
        if (!action && !isReply) return false;
        waiting.delete(id);
        await send(id,'Рабочий доступ недоступен.');
      } else if (action) await flow(id,access,...action);
      else if (isReply) await reply(id,state,text,access);
      else await flow(id,access,'menu');
    } catch(error) {
      if (isReply && state.action==='password') {
        await send(id,error.code===429?'Слишком много попыток. Попробуйте через 15 минут.':
          error.code===401?'Неверный пароль сотрудника.':'Вход временно недоступен.',[[key('Я сотрудник','login')]]);
        return true;
      }
      await send(id,error.code===403?'Рабочий доступ недоступен или ссылка недействительна.':
        error.code===404?'Запись не найдена или подтверждение устарело.':
        error.code===409?'Действие уже выполнено. Обновите список через /admin.':'Не удалось выполнить действие. Повторите позже.');
    }
    return true;
  };
}
