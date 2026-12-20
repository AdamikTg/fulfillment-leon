import { parseCommand } from './command.mjs';
import { pickupFileBytes, pickupQuantity as compactQty, pickupStatuses } from './pickup-fields.mjs';

const menu = [[{ text: '📦 Заказать забор', callback_data: 'pickup:new' }],
  [{ text: '📋 Мои заявки', callback_data: 'pickup:mine' }],
  [{text:'Я сотрудник',callback_data:'work:login'}]];
const currentStage = row => row.stage ?? (row.collected ? 1 : 0);
function stageMessage(step, quantity, unit) {
  const data = step.data;
  if (step.stage === 2) {
    return 'Приняли на склад ' + compactQty(data.quantity) + ' ' + unit +
      (Number(data.quantity) === Number(quantity) ? '' : ' из ' + compactQty(quantity)) + '.' +
      (data.reason ? '\nПричина: ' + data.reason : '');
  }
  return 'Отгрузили: ' + data.destination + (data.loadedQuantity ? '\nЗагрузили: ' + compactQty(data.loadedQuantity) + ' ' + unit : '') + (data.tracking ? '\nТрек-номер: ' + data.tracking : '');
}
const stageOf = draft => !draft.address ? 'address' : !draft.phone ? 'phone' : !draft.file_name ? 'file' : 'review';

export function createPickupBot({ telegram, site, username, download }) {
  const api = (path, data) => site('/pickups' + path, data);
  const send = (chat, text, inline_keyboard) => telegram('sendMessage', {
    chat_id: chat, text, ...(inline_keyboard ? { reply_markup: { inline_keyboard } } : {}),
  }).catch(error => { if (![400,403].includes(error.code)) throw error; });
  const welcome = chat => send(chat, 'Здравствуйте! Здесь можно заказать забор товара или посмотреть статус своих заявок.', menu);

  async function prompt(chat, draft) {
    if (!draft) return welcome(chat);
    const stage = stageOf(draft);
    if (stage === 'address') return send(chat, 'Укажите место забора товара. Напишите адрес и при необходимости добавьте ориентир.');
    if (stage === 'phone') return send(chat, 'Укажите контактный номер телефона для забора.');
    if (stage === 'file') return send(chat, 'Пришлите фото или файл накладной размером до 2,5 МБ.');
    return send(chat, [
      '📦 Проверьте заявку', 'Место забора: ' + draft.address,
      'Контактный номер: ' + draft.phone, 'Накладная: ' + draft.file_name,
    ].join('\n'), [[
      { text: '✅ Отправить', callback_data: 'pickup:send:' + draft.id + ':' + draft.last_message },
      { text: '✏️ Исправить', callback_data: 'pickup:edit:' + draft.id + ':' + draft.last_message },
    ]]);
  }

  async function callback(query) {
    const chat = query.message.chat.id;
    const telegramId = String(query.from.id);
    await telegram('answerCallbackQuery', { callback_query_id: query.id }).catch(error => {
      if (![400,403].includes(error.code)) throw error;
    });
    const [, action, id, revision] = query.data.split(':');
    switch (action) {
      case 'new':
        return prompt(chat, (await api('/start', { telegramId })).draft);
      case 'mine': {
        const { orders, before } = await api('/mine', { telegramId, before: id });
        const lines = orders.map(row => '№' + row.number + ' · ' + pickupStatuses[currentStage(row)] +
          (currentStage(row) === 1 ? ' · ' + compactQty(row.quantity) + ' ' + row.unit : ''));
        const keys = before ? [[{ text: 'Следующие заявки', callback_data: 'pickup:mine:' + before }]] : [];
        keys.push(...orders.map(row => [{text:'Открыть №'+row.number,callback_data:'pickup:detail:'+row.id}]),...menu);
        return send(chat, lines.length ? '📋 Мои заявки\n\n' + lines.join('\n') : 'У вас пока нет заявок.', keys);
      }
      case 'detail': {
        const { order } = await api('/detail',{telegramId,id});
        const lines = ['Заявка №' + order.number, 'Статус: ' + pickupStatuses[currentStage(order)], 'Место забора: ' + order.address];
        if (order.collected) lines.push('Забрали ' + compactQty(order.quantity) + ' ' + order.unit + '.');
        for (const step of order.stages) if(step.stage!==3)lines.push(stageMessage(step,order.quantity,order.unit));
        return send(chat,lines.join('\n'),menu);
      }
      case 'edit':
        return prompt(chat, (await api('/edit', { telegramId, id, revision })).draft);
      case 'send': {
        const { number } = await api('/submit', { telegramId, id, revision });
        return send(chat, 'Заявка №' + number + ' принята', menu);
      }
    }
  }

  async function handle(update) {
    const query = update.callback_query;
    const message = update.message;
    const chat = query ? query.message?.chat : message?.chat;
    const from = query ? query.from : message?.from;
    if (chat?.type !== 'private' || chat.id !== from?.id || from.is_bot) return false;
    if (query && !query.data?.startsWith('pickup:')) return false;
    const command = parseCommand(message?.text, username);
    const telegramId = String(from.id);
    const invite = command?.name === 'start' && command.args.startsWith('p_') ? command.args.slice(2) : null;
    const staffCode = /^\/pickup_access(?:@([A-Za-z0-9_]+))?$/i.exec(message?.text ?? '');
    if (staffCode?.[1] && staffCode[1].toLowerCase() !== username.toLowerCase()) return false;
    if (!query && !invite && !staffCode && message?.text?.startsWith('/') && command?.name !== 'start') return false;

    try {
      if (query) await callback(query);
      else if (invite) {
        const { linked } = await api('/link', { telegramId, invite });
        const hasLink = linked || await api('/state', { telegramId }).then(() => true, error => {
          if (error.code === 403) return false;
          throw error;
        });
        if (hasLink) await welcome(chat.id);
        else await send(chat.id, 'Приглашение недействительно или уже использовано. Попросите сотрудника выдать новое.');
      } else if (staffCode) {
        const { code } = await api('/code', { telegramId });
        await send(chat.id, 'Код для выдачи приглашений\n\n' + code + '\n\nВведите его в карточке клиента на сайте в течение 5 минут.');
      } else {
        const { draft } = await api('/state', { telegramId });
        if (command?.name === 'start') { await welcome(chat.id); return true; }
        if (!draft) return false;
        const stage = stageOf(draft);
        if (stage === 'review') { await prompt(chat.id, draft); return true; }
        const data = { id: draft.id, telegramId, messageId: String(message.message_id), stage };
        if (stage === 'file') {
          const file = message.document ?? message.photo?.at(-1);
          if (!file) { await prompt(chat.id, draft); return true; }
          if (file.file_size > pickupFileBytes) {
            await send(chat.id, 'Пришлите файл размером до 2,5 МБ.');
            return true;
          }
          data.name = (message.document?.file_name || 'Накладная.jpg').slice(0, 150);
          data.data = await download(file.file_id);
        } else data.value = message.text;
        await prompt(chat.id, (await api('/step', data)).draft);
      }
      return true;
    } catch (error) {
      if (error.code === 403 && !query && !invite && !staffCode) return false;
      if (error.code === 403 && staffCode) await send(chat.id, 'Выдача приглашений доступна владельцу и назначенным сотрудникам.');
      else if (error.code === 403) await send(chat.id, 'Попросите сотрудника выдать приглашение и откройте ссылку из него.');
      else if (error.code === 413) await send(chat.id, 'Пришлите файл размером до 2,5 МБ.');
      else if (error.code === 400 && invite) await send(chat.id, 'Проверьте ссылку приглашения.');
      else if (error.code === 422) await send(chat.id, 'Проверьте данные для этого шага и отправьте их ещё раз.');
      else if (error.code === 404 && query) await send(chat, 'Заявка не найдена.', menu);
      else if (error.code === 409) await send(chat.id, 'Проверьте, все ли данные заявки заполнены.', menu);
      else await send(chat.id, 'Сайт не подтвердил действие. Повторите его позже.');
      return true;
    }
  }

  async function deliver(path, notice, text) {
    let delivered = false;
    try {
      await telegram('sendMessage',{chat_id:Number(notice.telegram_id),text});
      delivered = true;
    } finally {
      await api(path,{id:notice.id,stage:notice.stage,delivered});
    }
  }

  async function notify() {
    const titles={2:'📥 Ваш товар приняли на склад',4:'📦 Ваш товар отгрузили'};
    const collected = await api('/notices/next',{});
    if (collected) {
      await deliver('/notices',collected,'✅ Ваш товар забрали\n\nПо заявке №' + collected.number +
        ' забрали ' + compactQty(collected.quantity) + ' ' + collected.unit + '.');
    }
    const next = await api('/stage-notices/next',{}).catch(error => {
      if (error.code === 404) return null;
      throw error;
    });
    if(next?.stage===3)return api('/stage-notices',{id:next.id,stage:3,delivered:false});
    if (next) await deliver('/stage-notices',next,titles[next.stage]+'\nЗаявка №' + next.number + '\n' +
      stageMessage(next,next.quantity,next.unit));
  }
  return { handle, notify };
}
