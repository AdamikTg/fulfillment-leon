import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { digest, makeHash } from '../src/auth.js';
import { migrateDatabase, openDatabase } from '../src/database.js';
import { mountPickupSite } from '../src/pickup.js';
import { mountTelegram } from '../src/telegram.js';
import { OWNER } from './command.mjs';
import { createPickupBot } from './pickup.mjs';

test('забор от приглашения до уведомления с PostgreSQL и эмулятором Telegram', {
  skip: !process.env.PICKUP_TEST_DATABASE_URL,
}, async () => {
  const url = new URL(process.env.PICKUP_TEST_DATABASE_URL);
  assert.match(url.hostname, /^(localhost|127\.0\.0\.1)$/);
  assert.match(url.pathname, /^\/pickup_test_[\w]+$/);
  const pool = openDatabase({ DATABASE_URL: url.href });
  const employee = 63001, outsider = 63002, first = 63003, second = 63004;
  process.env.PICKUP_BOT_USERNAME = 'PickupTestBot';
  process.env.PICKUP_INVITER_TELEGRAM_IDS = String(employee);
  process.env.TELEGRAM_INTAKE_SECRET = randomBytes(32).toString('hex');
  const app = express();
  mountTelegram(app, async () => pool);
  mountPickupSite(app, async () => pool);
  let server;
  try {
    await migrateDatabase(pool);
    const cookie = randomBytes(32).toString('hex');
    const password = await makeHash('fictional-test-password');
    await pool.query("INSERT INTO settings (key,value) VALUES ('password',$1)", [password]);
    await pool.query('INSERT INTO sessions (token,auth_version,expires) VALUES ($1,$2,$3)', [
      await digest(cookie), await digest(password), Math.floor(Date.now()/1000)+3600,
    ]);
    const aliceId = randomUUID(), bobId = randomUUID();
    await pool.query("INSERT INTO clients (id,name,inn,data) VALUES ($1,'Тест Альфа','','{}'),($2,'Тест Бета','','{}')", [aliceId,bobId]);
    server = await new Promise(resolve => {
      const listener = app.listen(0,'127.0.0.1',() => resolve(listener));
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const fetchSite = (prefix,path,auth,body) => fetch(origin + prefix + path, {
      headers: { ...auth, 'Content-Type':'application/json' },
      ...(body && { method:'POST', body:JSON.stringify(body) }),
    });
    const web = (path, body) => fetchSite('/api/pickups', path, { cookie:'reestr_session='+cookie }, body);
    const site = async (path, body) => {
      const response = await fetchSite('/api/telegram', path, { Authorization:'Bearer '+process.env.TELEGRAM_INTAKE_SECRET }, body);
      if (!response.ok) throw Object.assign(Error('http'),{code:response.status});
      return response.json();
    };
    const calls = [];
    let blocked = false;
    const notice = Buffer.from('%PDF-1.7\nТестовая накладная');
    const bot = createPickupBot({
      async telegram(method, body) {
        if (blocked && method === 'sendMessage') throw Object.assign(Error('blocked'), {code:403});
        calls.push({method,...body});
      },
      site, username:process.env.PICKUP_BOT_USERNAME,
      download: async id => {assert.equal(id,'fake-pdf'); return notice.toString('base64');},
    });
    let mid = 1;
    const msg = (who, text, file) => bot.handle({message:{
      chat:{type:'private',id:who},from:{id:who},message_id:mid++,text,document:file,
    }});
    const click = (who, data) => bot.handle({callback_query:{
      message:{chat:{type:'private',id:who}},from:{id:who},id:'test',data,
    }});
    const last = () => calls.at(-1);
    const json = async (promise, status = 200) => {
      const response = await promise;
      assert.equal(response.status,status);
      return response.json();
    };
    assert.equal((await fetchSite('/api/pickups','/',{},null)).status,401);
    assert.equal((await web('/invite',{clientId:aliceId})).status,403);
    await msg(outsider,'/pickup_access');
    assert.match(last().text,/доступна владельцу/);
    const ownerCode = await site('/pickups/code',{telegramId:OWNER});
    assert.ok(ownerCode.code);
    await msg(employee,'/pickup_access');
    const code = last().text.split('\n')[2];
    await json(web('/access',{code}));
    assert.equal((await web('/access',{code})).status,403);
    const urlFor = async clientId => new URL((await json(web('/invite',{clientId}),201)).url).searchParams.get('start');
    const firstInvite = await urlFor(aliceId);
    await msg(first,'/start '+firstInvite);
    assert.match(last().reply_markup.inline_keyboard[0][0].text,/Заказать забор/);
    await msg(second,'/start '+firstInvite);
    assert.match(last().text,/недействительно/);
    await msg(second,'/start '+await urlFor(bobId));
    await click(first,'pickup:new');
    assert.match(last().text,/место забора/);
    await msg(first,'Тестовый склад, ворота 2');
    assert.match(last().text,/контактный номер/);
    await msg(first,'+7 000 000-00-00');
    assert.match(last().text,/накладной/);
    await msg(first,undefined,{file_id:'fake-pdf',file_name:'Накладная.pdf',file_size:notice.length});
    assert.match(last().text,/Проверьте заявку/);
    const submit = last().reply_markup.inline_keyboard[0][0].callback_data;
    await click(first,submit);
    const received = last().text;
    assert.match(received,/^Заявка №\d+ принята$/);
    await click(first,submit);
    assert.equal(last().text,received);
    await click(second,'pickup:mine');
    assert.match(last().text,/пока нет заявок/);
    await click(second,submit);
    assert.doesNotMatch(last().text,/принята/);
    const [item,...rest] = await json(web('/'));
    assert.equal(rest.length,0);
    const opened = await json(web('/'+item.id));
    assert.equal(opened.phone,'+7 000 000-00-00');
    const attachment = await web('/'+item.id+'/file');
    assert.match(attachment.headers.get('content-disposition'),/^attachment/);
    assert.deepEqual(Buffer.from(await attachment.arrayBuffer()),notice);
    const confirmed = await json(web('/'+item.id+'/collect',{quantity:'12,5',unit:'коробок'}));
    assert.equal(confirmed.delivery,'pending');
    assert.equal((await web('/'+item.id+'/collect',{quantity:'22',unit:'шт.'})).status,409);
    await bot.notify();
    assert.equal(last().chat_id,first);
    assert.match(last().text,/Ваш товар забрали[\s\S]*забрали 12,5 коробок/);
    assert.equal((await json(web('/'+item.id))).delivery,'sent');
    await click(first,'pickup:mine');
    assert.match(last().text,/Забрали · 12,5 коробок/);

    const setStage = data => web('/'+item.id+'/stage',data);
    await json(setStage({stage:3,work:'Перескок'}),409);
    const receivedStage = {stage:2,quantity:'10,5',reason:'Две коробки не поступили'};
    const duplicates = await Promise.all([setStage(receivedStage),setStage(receivedStage)]);
    assert.deepEqual(duplicates.map(response=>response.status).sort(),[200,409]);
    await bot.notify();
    assert.match(last().text,/Ваш товар приняли на склад[\s\S]*10,5 коробок из 12,5[\s\S]*Две коробки не поступили/);
    const previousMessage = calls.length;
    await bot.notify();
    assert.equal(calls.length,previousMessage);
    await json(setStage({stage:3,work:'Упаковали и промаркировали'}));
    blocked = true;
    await assert.rejects(bot.notify(),/blocked/);
    blocked = false;
    await json(setStage({stage:4,destination:'Учебный склад WB',tracking:'FAKE-104'}));
    await bot.notify();
    assert.match(last().text,/Ваш товар отгрузили[\s\S]*Отгрузили: Учебный склад WB\nТрек-номер: FAKE-104/);
    const completed = await json(web('/'+item.id));
    assert.equal(completed.stage,4);
    assert.deepEqual(completed.stages.map(step=>step.delivery),['sent','failed','sent']);
    assert.ok(completed.stages.every(step=>step.confirmed));
    await click(second,'pickup:detail:'+item.id);
    assert.equal(last().text,'Заявка не найдена.');
    await click(first,'pickup:detail:'+item.id);
    assert.match(last().text,/Отгрузили[\s\S]*Упаковали[\s\S]*FAKE-104/);
    assert.doesNotMatch(last().text,/Две коробки не поступили/);
    await json(setStage({stage:4,destination:'Повтор'}),409);
    await click(second,'pickup:new');
    await msg(second,'Тестовое место Б');
    await msg(second,'+7 000 001-00-00');
    await msg(second,undefined,{file_id:'fake-pdf',file_name:'Накладная.pdf',file_size:notice.length});
    await click(second,last().reply_markup.inline_keyboard[0][0].callback_data);
    const [other] = await json(web('/'));
    await json(web('/'+other.id+'/collect',{quantity:'3',unit:'шт.'}));
    blocked = true;
    await assert.rejects(bot.notify(),/blocked/);
    const failed = await json(web('/'+other.id));
    assert.ok(failed.collected);
    assert.equal(failed.delivery,'failed');
    blocked = false;
    const samples = Array.from({length:11},()=>randomUUID());
    await pool.query("INSERT INTO pickups (id,client_id,client_name,telegram_id,number,submitted,address) SELECT id,$1,'Тест Альфа',$2,nextval('pickup_number'),now(),'Тестовый склад' FROM unnest($3::uuid[]) AS u(id)", [aliceId,first,samples]);
    await click(first,'pickup:mine');
    const pageLink = last().reply_markup.inline_keyboard[0][0];
    assert.equal(pageLink.text,'Следующие заявки');
    assert.equal((last().text.match(/№/g) || []).length,10);
    await click(first,pageLink.callback_data);
    assert.equal((last().text.match(/№/g) || []).length,2);
    assert.ok(last().text.includes(received.match(/№\d+/)[0]));
    const manualClient = randomUUID();
    await pool.query("INSERT INTO clients (id,name,inn,data) VALUES ($1,'Учебный клиент без Telegram','','{}')",[manualClient]);
    async function roleSite(role, envName) {
      const session = randomBytes(32).toString('hex');
      const hash = process.env[envName] = await makeHash(randomBytes(24).toString('hex'));
      await pool.query('INSERT INTO sessions (token,auth_version,expires,role) VALUES ($1,$2,$3,$4)',[
        await digest(session),await digest('role:'+role+':'+hash),Math.floor(Date.now()/1000)+3600,role,
      ]);
      return (path, body) => fetchSite('/api/pickups',path,{cookie:'reestr_session='+session},body);
    }
    const staff = await roleSite('staff','STAFF_PASSWORD_HASH');
    const management = await roleSite('management','MANAGEMENT_PASSWORD_HASH');
    const order = {id:randomUUID(),clientId:manualClient,address:'Учебный адрес',phone:'+70000000000'};
    await json(staff('/',{...order,role:'management'}),403);
    await json(management('/',{...order,phone:'123'}),422);
    const manual = await json(management('/',order),201);
    assert.deepEqual(await json(management('/',order)),manual);
    assert.equal((await json(staff('/'+manual.id))).file_name,null);
    assert.equal((await json(staff('/'+manual.id+'/collect',{quantity:'3',unit:'шт.'}))).delivery,null);
    const linked = await json(management('/',{...order,id:randomUUID(),clientId:aliceId,
      file:{name:'Накладная.pdf',data:notice.toString('base64')},
    }),201);
    const linkedFile = await staff('/'+linked.id+'/file');
    assert.deepEqual(Buffer.from(await linkedFile.arrayBuffer()),notice);
    assert.equal((await json(staff('/'+linked.id+'/collect',{quantity:'2',unit:'коробки'}))).delivery,'pending');
    await bot.notify();
    assert.equal(last().chat_id,first);
    assert.match(last().text,/забрали 2 коробки/);
    await json(staff('/'+manual.id+'/remove',{role:'management'}),403);
    await json(management('/'+manual.id+'/remove',{}));
    await json(staff('/'+manual.id),404);
    await json(management('/'+manual.id+'/remove',{}),404);
    assert.ok((await pool.query('SELECT id FROM clients WHERE id=$1',[manualClient])).rowCount);
    assert.equal((await pool.query('SELECT id FROM documents')).rowCount,0);
  } finally {
    await new Promise(resolve => server ? server.close(resolve) : resolve());
    await pool.end();
  }
});
