import assert from 'node:assert/strict';
import test from 'node:test';
import { createBot } from './bot.mjs';
import { OWNER, STAFF, parseCommand, parseOrder } from './command.mjs';

const order = { client: 'Клиент 29', service: 'упаковка коробок', quantity: '100', price: '20.50' };
const forms = [
  'Клиент 29; упаковка коробок; 100; 20,50',
  'Клиент 29, упаковка коробок, 100, 20,50',
  'Клиент 29. упаковка коробок. 100. 20.50',
  'Клиент 29 упаковка коробок 100 20.50',
];

test('разделители, обращение к боту, десятичные значения и неоднозначность', () => {
  for (const form of forms) assert.deepEqual(parseOrder(form).order, order);
  assert.deepEqual(parseCommand('/schet@TestBot ' + forms[0], 'testbot'), { name: 'schet', args: forms[0] });
  assert.equal(parseCommand('/schet@AnotherBot ' + forms[0], 'testbot'), null);
  assert.equal(parseOrder('ООО Пример; хранение; 1,25; 12.90').order.quantity, '1.25');
  for (const form of ['Клиент хранение 100 20', 'Клиент 29 упаковка 17 коробок 100 20', 'Клиент; ; 1; 0', 'Клиент; услуга; 0; 1']) {
    assert.ok(parseOrder(form).error);
  }
});

test('группа, роли, подтверждение после записи, повтор и сбой', async () => {
  const calls = [];
  let state = null;
  const saved = new Map();
  let errors = 0;
  let offline = false;
  const group = id => ({ id, type: 'supergroup', title: 'Тестовая' });
  const person = id => ({ id: Number(id) });
  const chat = id => ({ type: 'private', id: Number(id) });
  const join = (id, sender) => ({ my_chat_member: {
    chat: group(id), from: person(sender), date: 1, old_chat_member: { status: 'left' }, new_chat_member: { status: 'member' },
  } });
  const message = (chat, sender, text, id = 5) => ({ message: { chat, from: person(sender), text, message_id: id } });
  const click = (id, data, reply = {}) => ({ callback_query: { message: { chat: chat(id), ...reply }, from: person(id), id: 'click', data } });
  const bot = createBot({
    username: 'testbot',
    telegram: async (method, body) => calls.push([method, body]),
    stats: { read: () => errors, error: () => ++errors },
    async site(path, body) {
      calls.push([path, body]);
      if (path === '/status') return { chat_id: state, revision: 1, accepted: saved.size };
      if (path === '/group-state') return {active:state===body.chatId};
      if (path === '/group') {
        if (!state && body.senderId === OWNER) state = body.chatId;
        return { allowed: state === body.chatId };
      }
      if (path === '/reset') {
        const chatId = state;
        state = null;
        return { chatId };
      }
      assert.equal(path, '/requests');
      if (offline) throw Error('offline');
      const key = body.chatId + '/' + body.messageId;
      const duplicate = saved.has(key);
      if (!duplicate) saved.set(key, body);
      return { duplicate };
    },
  });
  await bot.handle(join(-101, STAFF));
  assert.equal(state, null);
  assert.equal(calls.at(-1)[0], '/group');
  const beforeJoin=calls.length;
  await bot.handle(join(-102, OWNER));
  assert.deepEqual(calls.slice(beforeJoin).map(([method])=>method),['/group']);
  await bot.handle(join(-103, OWNER));
  assert.equal(state, '-102');
  assert.equal(calls.at(-1)[0], '/group');
  await bot.handle(message(chat(STAFF), STAFF, '/admin'));
  assert.match(calls.at(-1)[1].text, /только владельцу/);
  await bot.handle(click(STAFF, 'reset'));
  assert.deepEqual(calls.at(-1)[0], 'answerCallbackQuery');
  for (const context of [chat(STAFF), group(-102)]) {
    await bot.handle(message(context, STAFF, '/start@testbot'));
    assert.match(calls.at(-1)[1].text, /Если нужна инструкция/);
    const instructions = calls.at(-1)[1].reply_markup.inline_keyboard[0][0];
    assert.equal(instructions.text, '📖 Инструкция');
    await bot.handle(click(STAFF, instructions.callback_data, { chat: context }));
    assert.match(calls.at(-1)[1].text, /^Инструкция[\s\S]+20,50/);
  }
  await bot.handle(click(STAFF, 'instructions', { chat: group(-103) }));
  assert.equal(calls.at(-1)[0], 'answerCallbackQuery');
  let length = calls.length;
  await bot.handle(message(group(-102), STAFF, 'Переписка группы'));
  await bot.handle(message(group(-102), '333', '/schet ' + forms[0]));
  assert.equal(calls.length, length);
  await bot.handle(message(group(-102), STAFF, '/help@testbot'));
  assert.match(calls.at(-1)[1].text, /^Инструкция/);
  await bot.handle(message(group(-102), STAFF, '/schet недостающие данные'));
  assert.equal(saved.size, 0);
  const request = message(group(-102), STAFF, '/schet@testbot ' + forms[0]);
  offline = true;
  await bot.handle(request);
  const failure = calls.at(-1)[1];
  assert.equal(failure.reply_parameters.message_id, 5);
  assert.doesNotMatch(failure.text, /Получено/);
  assert.equal(errors, 2);
  offline = false;
  const retryMessage = { chat: group(-102), reply_to_message: request.message };
  await bot.handle(click(OWNER, 'retry', retryMessage));
  assert.equal(saved.size, 0);
  await bot.handle(click(STAFF, 'retry', retryMessage));
  await bot.handle(request);
  assert.equal(saved.size, 1);
  assert.deepEqual([...saved.values()][0].order, order);
  assert.equal(calls.at(-1)[1].text, 'Получено');
  await bot.handle(click(OWNER, 'reset'));
  const confirmation = calls.at(-1)[1].reply_markup.inline_keyboard[0][0].callback_data;
  assert.equal(state, '-102');
  await bot.handle(click(STAFF, confirmation));
  assert.equal(state, '-102');
  await bot.handle(click(OWNER, confirmation));
  assert.equal(state, null);
  assert.equal(saved.size, 1);
});

test('заблокированный личный чат не блокирует обработку очереди', async () => {
  const bot = createBot({
    username: 'testbot',
    telegram: async () => { throw Object.assign(Error('blocked'), { code: 403 }); },
  });
  await bot.handle({ message: { chat: { type: 'private', id: 123 }, text: '/help', from: { id: 123 } } });
  await bot.handle({ callback_query: { message: { chat: { type: 'private', id: 123 } }, from: { id: 123 }, id: 'expired', data: 'reset' } });
});

test('non-owner can invite quietly; only the owner can initiate connection from the group',async()=>{
  const calls=[], messages=[];let active=false;let registrations=0;
  const chat={type:'supergroup',id:-8822,title:'Учебная группа'};
  const msg=(from,text,date=1800)=>({message:{chat,from:{id:Number(from)},text,date,message_id:7}});
  const history=async()=>false;history.registerGroup=async()=>{registrations++;return true;};
  const bot=createBot({username:'testbot',history,telegram:async(method,body)=>messages.push([method,body]),
    site:async(path,body)=>{
      calls.push([path,body]);
      if(path==='/group-state')return {active};
      if(path==='/group'){if(body.senderId===OWNER)active=true;return {allowed:true,primary:false,pending:!active};}
      if(path==='/group-pickups')return {linked:false};
      throw Error('Unexpected request');
    }});
  await bot.handle({my_chat_member:{chat,from:{id:123},date:1799,old_chat_member:{status:'left'},new_chat_member:{status:'member'}}});
  await bot.handle({my_chat_member:{chat,from:{id:123},date:1800,old_chat_member:{status:'member'},new_chat_member:{status:'administrator'}}});
  await bot.handle(msg(STAFF,'/zabor'));
  await bot.handle(msg(STAFF,'/zabor_setup'));
  assert.equal(registrations,0);
  assert.deepEqual(messages,[]);
  assert.equal(active,false);
  await bot.handle(msg(OWNER,'/zabor_setup'));
  assert.equal(registrations,1);
  assert.equal(active,true);
  assert.match(messages.at(-1)[1].text,/Подключённые чаты/);
  assert.ok(messages.every(([method])=>method!=='leaveChat'));
});
