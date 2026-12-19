const amount = /^(?:\d{1,12})(?:[.,]\d{1,6})?$/u;
const money = /^\d{1,12}(?:[.,]\d{1,2})?$/u;
export const MAX_COMMAND = 4096;
export const OWNER = '7842359858';
export const STAFF = '8629881259';
export const HELP = [
  'Инструкция',
  '1. В подключённой группе введите команду /schet. Отправлять заявки могут сотрудники с доступом.',
  '2. Укажите по порядку клиента, услугу, количество и цену за единицу. Удобнее всего разделить поля точкой с запятой.',
  '3. Отправьте команду и дождитесь ответа «Получено». Если я задам уточняющий вопрос, отправьте исправленную команду целиком.',
  '',
  '/schet Клиент 29; упаковка коробок; 100; 20,50',
  '',
  'Можно использовать запятые или точки. Десятичную часть пишите без пробела: 20,50 или 20.50.',
  'Можно писать через пробелы, если название клиента заканчивается номером, например «Клиент 29». При сомнении поставьте точки с запятой.',
  '',
  '/zabor — статус последних заявок. /zabor 123 — статус заявки №123. Доступно в группе, привязанной к клиенту.',
  '',
  'Сохранённая заявка поступит на сайт «Фулфилмент». Сам счёт и PDF оформляются на сайте.',
].join('\n');

export function parseCommand(text, username = '') {
  const match = /^\/(schet|zabor|zabor_setup|help|admin|start)(?:@([A-Za-z0-9_]+))?(?=\s|$)\s*([\s\S]*)$/iu.exec(text ?? '');
  if (!match || (match[2] && match[2].toLowerCase() !== username.toLowerCase())) return null;
  return { name: match[1].toLowerCase(), args: match[3].trim() };
}

export function parseOrder(text) {
  const hint = 'Укажите поля через точку с запятой: клиент; услуга; количество; цена.';
  if (!text || text.length > MAX_COMMAND) return { error: hint };
  let candidates;
  if (text.includes(';')) {
    candidates = [text.split(';').map(value => value.trim())];
  } else {
    candidates = [',', '.'].flatMap(separator => {
      const positions = [...text.matchAll(separator === ',' ? /,/g : /\./g)].map(match => match.index);
      if (positions.length < 3 || positions.length > 12) return [];
      const result = [];
      for (let i = 0; i < positions.length - 2; i++) {
        for (let j = i + 1; j < positions.length - 1; j++) {
          for (let k = j + 1; k < positions.length; k++) {
            const [a, b, c] = [positions[i], positions[j], positions[k]];
            const fields = [text.slice(0, a), text.slice(a + 1, b), text.slice(b + 1, c), text.slice(c + 1)]
              .map(value => value.trim());
            if (amount.test(fields[2]) && money.test(fields[3])) {
              const ambiguous = [a, b, c].filter(index => /\d/.test(text[index - 1] ?? '') &&
                /\d/.test(text[index + 1] ?? '')).length;
              result.push({ fields, ambiguous });
            }
          }
        }
      }
      const minimum = Math.min(...result.map(option => option.ambiguous));
      return result.filter(option => option.ambiguous === minimum).map(option => option.fields);
    });
    if (candidates.length === 0) {
      const tail = /^(\S[\s\S]*?)\s+(\S+)\s+(\S+)$/u.exec(text);
      if (!tail || !amount.test(tail[2]) || !money.test(tail[3])) {
        return { error: 'Уточните количество и цену за единицу. ' + hint };
      }
      candidates = [...tail[1].matchAll(/\s\d+(?=\s+\S)/gu)].map(match => {
        const boundary = match.index + match[0].length;
        return [tail[1].slice(0, boundary), tail[1].slice(boundary).trim(), tail[2], tail[3]];
      });
    }
  }
  if (candidates.length !== 1) return { error: 'Где заканчивается имя клиента и начинается услуга? ' + hint };
  const [client, service, qty, price, ...extra] = candidates[0];
  if (extra.length) return { error: hint };
  if (!client || client.length > 300) return { error: 'Укажите название клиента (до 300 символов).' };
  if (!service || service.length > 500) return { error: 'Укажите название услуги (до 500 символов).' };
  if (!amount.test(qty) || Number(qty.replace(',', '.')) <= 0) return { error: 'Укажите количество числом больше нуля.' };
  if (!money.test(price)) return { error: 'Укажите цену за единицу числом с точностью до двух знаков после запятой.' };
  return { order: { client, service, quantity: qty.replace(',', '.'), price: price.replace(',', '.') } };
}
