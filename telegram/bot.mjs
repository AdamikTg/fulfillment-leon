import { randomBytes } from 'node:crypto';
import { HELP, MAX_COMMAND, OWNER, STAFF, parseCommand, parseOrder } from './command.mjs';

const isGroup = chat => chat && ['group', 'supergroup'].includes(chat.type);
const isMember = member => ['member', 'administrator', 'creator'].includes(member.status) ||
  (member.status === 'restricted' && member.is_member);
const isOwnerChat = (chat, from) => chat?.type === 'private' &&
  String(chat.id) === OWNER && String(from?.id) === OWNER;

export function createBot({ telegram, site, username, stats, pickup, operator, history, now = Date.now }) {
  let reset;
  const ignoreUnavailableChat = error => {
    if (![400, 403].includes(error.code)) throw error;
  };
  const send = (chat, text, buttons, original) => telegram('sendMessage', {
    chat_id: chat, text, ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
    ...(original ? { reply_parameters: { message_id: original } } : {}),
  }).catch(ignoreUnavailableChat);
  const leave = chat => telegram('leaveChat', { chat_id: chat }).catch(ignoreUnavailableChat);
  const answer = (id, text) => telegram('answerCallbackQuery', { callback_query_id: id, text })
    .catch(ignoreUnavailableChat);
  const button = (text, callback_data) => ({ text, callback_data });
  const greeting = 'Здравствуйте! Я бот «Фулфилмент». Принимаю заявки на счёт и передаю их на сайт.';
  const welcome = (chat, joined = false) => send(chat, joined ?
    greeting + '\n\n' + HELP :
    greeting + '\n\nЕсли нужна инструкция, нажмите кнопку ниже.',
  [[button('📖 Инструкция', 'instructions')]]);

  async function admin(chat) {
    const state = await site('/status').catch(() => null);
    await send(chat, [
      '⚙️ Управление ботом',
      state ? 'Группа: ' + (state.chat_id ? (state.title || 'Без названия') + ' (' + state.chat_id + ')' : 'не привязана') :
        'Группа: статус недоступен.',
      'Принято сегодня: ' + (state?.accepted ?? 'нет связи с сайтом'),
      'Ошибок сегодня: ' + await stats.read(),
    ].join('\n'), [
      [button('🔗 Проверить связь', 'check'), button('🔄 Обновить статус', 'refresh')],
      ...(operator?[[button('🧰 Рабочая админка','work:menu')],
        [button('🔐 Доступ к владельцу','work:grant'),button('Отозвать доступ','work:revoke')]]:[]),
      ...(history?[[button('📥 Подключённые чаты','hist:menu:'+OWNER)]]:[]),
      ...(state?.chat_id ? [[button('Сбросить привязку', 'reset')]] : []),
    ]);
  }

  async function callback(query) {
    const { message, from, id, data } = query;
    if (data === 'instructions') {
      const chat = message?.chat;
      if (isGroup(chat)) {
        const state = await site('/status').catch(() => null);
        if (!state) return answer(id, 'Связь с сайтом недоступна. Попробуйте позже.');
        if (state.chat_id !== String(chat.id)) return answer(id, 'Инструкция доступна в рабочей группе или в личном чате с ботом.');
      } else if (chat?.type !== 'private' || chat.id !== from?.id) {
        return answer(id);
      }
      await answer(id);
      return send(chat.id, HELP);
    }
    if (data === 'retry') {
      const original = message?.reply_to_message;
      const sender = String(from?.id);
      if (!isGroup(message?.chat) || original?.chat?.id !== message.chat.id ||
          String(original?.from?.id) !== sender || ![OWNER, STAFF].includes(sender) ||
          parseCommand(original?.text, username)?.name !== 'schet') {
        return answer(id, 'Повтор доступен автору исходной команды.');
      }
      await answer(id);
      return handle({ message: original });
    }
    if (!isOwnerChat(message?.chat, from)) {
      await answer(id, 'Действие доступно только владельцу.');
      return;
    }
    await answer(id);
    const chat = message.chat.id;
    if (data === 'refresh') return admin(chat);
    if (data === 'check') {
      const state = await site('/status').catch(() => null);
      return send(chat, state ? 'Связь с сайтом и базой данных работает.' : 'Сайт или база данных недоступны.');
    }
    if (data === 'reset') {
      const state = await site('/status').catch(() => null);
      if (!state?.chat_id) return send(chat, state ? 'Группа уже не привязана.' : 'Не удалось получить статус группы.');
      reset = { nonce: randomBytes(12).toString('hex'), revision: state.revision, expiry: now() + 180000 };
      return send(chat, 'Подтвердите сброс. Бот выйдет из рабочей группы. Сохранённые заявки останутся в базе.',
        [[button('Подтвердить сброс', 'reset:' + reset.nonce), button('Отмена', 'cancel:' + reset.nonce)]]);
    }
    if (typeof data !== 'string' || !/^(?:reset|cancel):[a-f0-9]{24}$/.test(data)) return;
    if (!reset || !data.endsWith(':' + reset.nonce) || reset.expiry <= now()) {
      return send(chat, 'Подтверждение устарело. Откройте /admin и повторите действие.');
    }
    if (data.startsWith('cancel:')) {
      reset = undefined;
      return send(chat, 'Сброс отменён.');
    }
    const { revision } = reset;
    reset = undefined;
    const result = await site('/reset', { senderId: OWNER, revision }).catch(() => null);
    if (!result?.chatId) return send(chat, 'Сайт не подтвердил сброс. Проверьте текущую группу через /admin.');
    const left = await leave(result.chatId).then(() => true, () => false);
    return send(chat, left ? 'Привязка сброшена. Теперь добавьте бота в нужную группу с аккаунта владельца.' :
      'Привязка сброшена. Telegram пока не подтвердил выход. Удалите бота из прежней группы вручную.');
  }

  async function handle(update) {
    if (history && await history(update)) return;
    if (operator && await operator(update)) return;
    if (pickup && await pickup.handle(update)) return;
    if (update.callback_query) return callback(update.callback_query);
    const membership = update.my_chat_member;
    if (isGroup(membership?.chat) && isMember(membership.new_chat_member)) {
      const { chat, from, date, old_chat_member } = membership;
      if (isMember(old_chat_member)) {
        const state = await site('/status');
        if (state.chat_id !== String(chat.id)) await leave(chat.id);
        return;
      }
      const result = await site('/group', {
        chatId: String(chat.id), title: chat.title || '', senderId: String(from.id), date,
      });
      if (!result.allowed) return leave(chat.id);
      return welcome(chat.id, true);
    }

    const message = update.message;
    if (!message || message.sender_chat || message.from?.is_bot) return;
    const command = parseCommand(message.text, username);
    if (!command) return;
    const { chat, from } = message;
    if (command.name === 'admin') {
      if (isOwnerChat(chat, from)) return admin(chat.id);
      if (chat.type === 'private') return send(chat.id, 'Админка доступна только владельцу.');
      return;
    }
    if (chat.type === 'private') {
      if (command.name === 'start') return operator ? send(chat.id,
        'Фулфилмент. Сотрудники могут обновлять статусы заявок здесь.',
        [[button('Я сотрудник','work:login')],[button('📖 Инструкция','instructions')]]) : welcome(chat.id);
      return send(chat.id, command.name === 'help' ? HELP : 'Команда /schet работает в рабочей группе. Инструкция доступна по /help.');
    }
    if (!isGroup(chat)) return;
    const senderId = String(from?.id);
    if (command.name === 'schet' && senderId !== OWNER && senderId !== STAFF) return;
    const chatId = String(chat.id);
    async function retry() {
      await stats.error();
      return send(chat.id, 'Сайт не подтвердил сохранение заявки. Нажмите «Повторить отправку».',
        [[button('Повторить отправку', 'retry')]], message.message_id);
    }
    const state = await site('/status').catch(() => null);
    if (!state) {
      if (command.name === 'schet') return retry();
      return send(chat.id, 'Связь с сайтом недоступна. Повторите команду позже.');
    }
    if (state.chat_id !== chatId) return leave(chat.id);
    if (command.name === 'start') return welcome(chat.id);
    if (command.name === 'help') return send(chat.id, HELP);
    const parsed = message.text.length <= MAX_COMMAND ? parseOrder(command.args) : { error: 'Сократите текст заявки до 4096 символов.' };
    if (parsed.error) {
      await stats.error();
      return send(chat.id, parsed.error);
    }
    const result = await site('/requests', {
      chatId, senderId, messageId: String(message.message_id), original: message.text, order: parsed.order,
    }).catch(() => null);
    if (typeof result?.duplicate !== 'boolean') return retry();
    return send(chat.id, 'Получено');
  }
  return { handle };
}
