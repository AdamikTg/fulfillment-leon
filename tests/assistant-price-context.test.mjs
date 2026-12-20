import test from 'node:test';
import assert from 'node:assert/strict';
import {answerAssistant} from '../src/assistant-rag.js';

const env={DB:{prepare(query){
  assert.match(query,/FROM clients/);
  return {all:async()=>({results:[{id:'00000000-0000-4000-8000-000000000026',name:'Учебный клиент',code:'26'}]})};
}}};
const request=new Request('https://fictional.example/api/assistant/ask');
const ask=(question,context)=>answerAssistant(request,env,{question,context},{ask:async()=>{throw Error('No external assistant expected');}}).then(r=>r.json());
test('mobile conversation retains ambiguous price and builds the document at the exact total',async()=>{
  const first=await ask('Привет создай счет с позициями товаров клиента 26');
  assert.equal(first.context.awaiting,'invoice-lines');
  const second=await ask('упаковка 2 шт 500р',first.context);
  assert.equal(second.context.awaiting,'invoice-price');
  assert.match(second.message,/за единицу или за все 2/);
  const third=await ask('общая',second.context);
  assert.equal(third.kind,'invoice-form');
  assert.deepEqual(third.invoice.rows,[{name:'упаковка',qty:'2',unit:'шт',price:'250,00'}]);
  assert.match(third.message,/500,00 ₽/);
  const unit=await ask('за штуку',second.context);
  assert.equal(unit.invoice.rows[0].price,'500,00');
  const noContext=await ask('общая');
  assert.notEqual(noContext.kind,'invoice-form');
  const uneven=await ask('маркировка 3 шт 100р',first.context);
  const rejected=await ask('общая',uneven.context);
  assert.equal(rejected.kind,'note');
  assert.match(rejected.message,/до копейки/);
});

test('natural phrasing, multiple services and client number supplied later',async()=>{
  const mixed=await ask('Выставь счёт клиенту 26: две упаковки по 250р; доставка 1 услуга всего 300 ₽');
  assert.equal(mixed.kind,'invoice-form');
  assert.deepEqual(mixed.invoice.rows.map(x=>[x.qty,x.price]),[['2','250,00'],['1','300,00']]);
  assert.match(mixed.message,/800,00/);
  const noClient=await ask('Создай счёт: упаковка 2 шт по 250 ₽');
  assert.equal(noClient.context.awaiting,'invoice-client');
  const addition=await ask('26',noClient.context);
  assert.equal(addition.kind,'invoice-form');
  assert.match(addition.message,/500,00/);
  const cancelled=await ask('отмени счёт',noClient.context);
  assert.deepEqual(cancelled.context,{});
});

test('price context remains while the user asks a calendar question',async()=>{
  const first=await ask('создай счет для клиента 26');
  const second=await ask('упаковка 2 шт 500р',first.context);
  const calendar=await ask('когда был понедельник?',second.context);
  assert.match(calendar.message,/понедельник/i);
  assert.equal(calendar.context,undefined);
  assert.equal((await ask('общая',second.context)).kind,'invoice-form');
});

test('only missing information shows stage labels, and complete inputs skip the remaining questions',async()=>{
  const client=await ask('создай счёт');
  assert.match(client.message,/^Этап 1\/3/);
  const positions=await ask('26',client.context);
  assert.match(positions.message,/^Этап 2\/3/);
  const price=await ask('упаковка 2 шт',positions.context);
  assert.match(price.message,/^Этап 3\/3/);
  const ready=await ask('500 ₽ за всё',price.context);
  assert.equal(ready.kind,'invoice-form');assert.match(ready.message,/500,00/);assert.doesNotMatch(ready.message,/Этап/);
  const one=await ask('Создай счёт для клиента 26: упаковка 2 шт по 250 ₽');
  assert.equal(one.kind,'invoice-form');assert.doesNotMatch(one.message,/Этап/);
  const two=await ask('упаковка 2 шт по 250 ₽',positions.context);
  assert.equal(two.kind,'invoice-form');assert.doesNotMatch(two.message,/Этап/);
  const three=await ask('упаковка 2 шт 500р',positions.context);
  assert.match(three.message,/^Этап 3\/3/);
  assert.equal((await ask('общая',three.context)).invoice.rows[0].price,'250,00');
});
