import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createBot } from './bot.mjs';
import { createPickupBot } from './pickup.mjs';
import { createOperator } from './operator.mjs';
import { createChatHistory } from './chat-history.mjs';
import { createManagedGroupPilot,makePilotStore } from './group-pilot.mjs';
import { pickupFileBytes } from './pickup-fields.mjs';

const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_INTAKE_SECRET: secret, FULFILLMENT_URL, TELEGRAM_STATE_DIR } = process.env;

async function request(url, options, timeout) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw Object.assign(new Error('Ошибка HTTP'), { code: response.status });
  return response.json();
}

async function main() {
  if (!/^\d+:[\w-]{25,}$/.test(token ?? '') || !secret || secret.length < 32 || !TELEGRAM_STATE_DIR) {
    throw new Error('Проверьте TELEGRAM_BOT_TOKEN, TELEGRAM_INTAKE_SECRET и TELEGRAM_STATE_DIR.');
  }
  const base = new URL(FULFILLMENT_URL);
  if (base.protocol !== 'https:' || base.username || base.password) throw new Error('FULFILLMENT_URL должен быть адресом HTTPS.');
  const path = resolve(TELEGRAM_STATE_DIR, 'errors.json');
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  let errors;
  try { errors = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const day = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format();
  const stats = {
    read: () => errors?.day === day() ? errors.count : 0,
    async error() {
      const next = { day: day(), count: stats.read() + 1 };
      await writeFile(path + '.tmp', JSON.stringify(next), { mode: 0o600 });
      await rename(path + '.tmp', path);
      errors = next;
    },
  };
  const telegram = async (method, body = {}) => {
    const data = await request('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }, 35000);
    if (!data.ok) throw Object.assign(new Error('Ошибка Telegram'), { code: data.error_code });
    return data.result;
  };
  async function site(route, body) {
    const options = { headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
      ...(body && { method: 'POST', body: JSON.stringify(body) }) };
    for (let attempt = 0; ; attempt++) {
      try { return await request(new URL('/api/telegram' + route, base), options, 18000); }
      catch (error) {
        if (['/reset','/pickups/notices/next','/pickups/stage-notices/next'].includes(route) || attempt >= 1 || (error.code >= 400 && error.code < 500 && error.code !== 429)) throw error;
        await sleep(600);
      }
    }
  }

  const { username,id:botId, can_read_all_group_messages: readsAll } = await telegram('getMe');
  if (readsAll) throw new Error('Включите режим конфиденциальности в BotFather.');
  if ((await telegram('getWebhookInfo')).url) throw new Error('Для бота уже настроен вебхук. Требуется переключение на опрос.');
  async function download(fileId, limit=pickupFileBytes) {
    const file = await telegram('getFile', { file_id: fileId });
    if (file.file_size > limit) throw Object.assign(new Error('Файл слишком большой'), { code: 413 });
    if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(file.file_path || '') || file.file_path.split('/').some(part => part === '.' || part === '..')) {
      throw new Error('Telegram не вернул файл');
    }
    const response = await fetch('https://api.telegram.org/file/bot' + token + '/' + file.file_path, {
      redirect: 'error', signal: AbortSignal.timeout(20000),
    });
    if (!response.ok || !response.body) throw new Error('Telegram не вернул файл');
    const parts = [];
    let length = 0;
    for await (const part of response.body) {
      length += part.length;
      if (length > limit) throw Object.assign(new Error('Файл слишком большой'), { code: 413 });
      parts.push(part);
    }
    return Buffer.concat(parts, length).toString('base64');
  }
  const pickup = createPickupBot({ telegram, site, username, download });
  const operator=createOperator({telegram,site,username});
  const history=createChatHistory({telegram,site,download});
  // The backend switch and the owner's selected group gate all observation.
  const pilot=createManagedGroupPilot({telegram,site,username,botId,store:makePilotStore(TELEGRAM_STATE_DIR)});
  const bot = createBot({ telegram, site, username, stats, pickup, operator, history,pilot });
  console.log('Telegram-бот запущен.');
  let offset;
  for (;;) {
    await pilot?.refresh().catch(()=>console.error('Не удалось обновить настройки ИИ-пилота.'));
    await pickup.notify().catch(() => console.error('Уведомление о заборе не подтверждено.'));
    try {
      const updates = await telegram('getUpdates', {
        offset, timeout: 25, allowed_updates: ['message', 'callback_query', 'my_chat_member','business_connection','business_message'],
      });
      for (const update of updates) {
        await bot.handle(update);
        offset = update.update_id + 1;
      }
    } catch (error) {
      console.error('Опрос Telegram или обработка события завершились ошибкой.', Number.isInteger(error.code) ? error.code : '');
      await sleep(3000);
    }
  }
}

main().catch(error => {
  const safe = /^(Проверьте TELEGRAM_BOT_TOKEN|FULFILLMENT_URL|Включите режим|Для бота уже настроен)/.test(error.message);
  console.error(safe ? error.message : 'Не удалось запустить Telegram-бота.', Number.isInteger(error.code) ? error.code : '');
  process.exitCode = 1;
});
