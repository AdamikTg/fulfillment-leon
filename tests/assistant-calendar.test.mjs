import {calendarReply} from '../src/assistant-calendar.js';
import test from 'node:test';
import assert from 'node:assert/strict';
test('uses Moscow dates across midnight and answers weekdays, months and week ranges',()=>{
  const sunday=new Date('2026-12-20T20:50:00Z'), monday=new Date('2026-12-20T21:05:00Z');
  assert.match(calendarReply('когда был понедельник?',sunday),/14 декабря 2026/);
  assert.match(calendarReply('какой сегодня день недели?',monday),/Понедельник, 21 декабря 2026/);
  assert.match(calendarReply('сколько дней в июне?',sunday),/30 дней/);
  assert.match(calendarReply('какой день недели 15 июня 2026?',sunday),/Понедельник, 15 июня 2026/);
  assert.match(calendarReply('когда июнь?',sunday),/2027 года: с 1 по 30 июня/);
  assert.match(calendarReply('какая сейчас неделя?',sunday),/51-я неделя/);
  assert.match(calendarReply('какое число будет через две недели?',sunday),/3 января 2027/);
  assert.equal(calendarReply('какая погода в понедельник?',sunday),null);
  assert.equal(calendarReply('когда отгрузка в понедельник?',sunday),null);
});
