const command=/^\/ai(?:@([a-z0-9_]+))?\s+(.+)$/iu;
const create=/^(?:(?:а|ну|тогда|пожалуйста|давай|можешь)[,\s]+)*(?:создай|сделай|добавь|оформи|создать|добавить)\s+(?:(?:новый|новую|тестовый|тестовую|учебную|учебный)\s+)*(?:(?:заявку\s+на\s+)?забор)(?=\s|[,.;:—-]|$)/iu;
export function parseGroupPickupAction(text,username){
  if(typeof text!=='string'||text.length>360)return null;
  const match=command.exec(text.trim());if(!match||match[1]&&match[1].toLowerCase()!==username.toLowerCase())return null;
  const prompt=match[2];
  const start=create.exec(prompt);if(!start||/сч[её]т|удал(?:и|ить)|чуж(?:ой|ого)|не создавай/iu.test(prompt))return null;
  const client=prompt.match(/клиент[а-яё]*\s*(?:№|номер(?:ом)?|#)?\s*(\d{1,10})(?!\d)/iu)?.[1]??null;
  const after=prompt.slice(start[0].length).trim();
  const address=after.match(/(?:место\s+(?:забора|назначения)|адрес(?:\s+забора)?|точка\s+забора)\s*(?:[:—-]\s*)?([^;\r\n]+)$/iu)?.[1]
    ??after.match(/^(?:[,;:—-]\s*)?(?:для\s+клиент[а-яё]*\s*(?:№\s*)?\d{1,10}\s*[,;]?\s*)?(?:в|из|на)\s+([^;\r\n]+)$/iu)?.[1];
  return {clientNumber:client,address:address?.trim().replace(/[.?!]+$/u,'')||null};
}
export function createGroupPickupAction({telegram,site,username,now=Date.now}){
  return async ({message})=>{
    if(!['group','supergroup'].includes(message?.chat?.type)||!message.from||message.from.is_bot||
       message.sender_chat||message.forward_origin||!Number.isSafeInteger(message.date)||
       message.date*1000<now()-15*60_000||message.date*1000>now()+5000||!Number.isSafeInteger(message.message_id))return false;
    const parsed=parseGroupPickupAction(message.text,username);
    if(!parsed)return false;
    const reply=text=>telegram('sendMessage',{chat_id:message.chat.id,text,reply_parameters:{message_id:message.message_id},
      ...(Number.isSafeInteger(message.message_thread_id)?{message_thread_id:message.message_thread_id}:{})}).catch(()=>null);
    try{
      const data=await site('/group-pickup-action',{chatId:String(message.chat.id),senderId:String(message.from.id),messageId:String(message.message_id),...parsed});
      if(!data||data.status==='disabled')return false;
      if(data.status==='address_required')await reply('Укажите место забора. Например: /ai создай забор, место назначения Бутово.');
      else if(data.status==='wrong_client')await reply('В этой группе можно создать только заявку для подключённого учебного клиента.');
      else if(data.status==='unlinked')await reply('Эта группа не привязана к учебному клиенту. Заявку не создал.');
      else if(['created','existing'].includes(data.status)){
        await reply((data.status==='created'?'Создал на сайте учебную заявку №':'Учебная заявка уже на сайте: №')+
          data.number+'. Клиент №'+data.clientNumber+', место: '+data.address+'. Это тест, выезд не требуется.');
      }else await reply('Не удалось подтвердить создание заявки. Проверьте раздел «Забор товара».');
    }catch(error){
      if(error.code===404)return false;
      if(error.code===403)await reply('Создать учебную заявку может только владелец или разрешённый сотрудник.');
      else if(error.code===422)await reply('Не понял место забора. Укажите его одной строкой.');
      else await reply('Не получил подтверждение с сайта. Проверьте заявки перед повтором.');
    }
    return true;
  };
}
