import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizePickupItems,readWaybillLines} from '../src/pickup-items.js';
test('quantity by waybill and actual acceptance differ; explicit zero survives',()=>{
  assert.deepEqual(normalizePickupItems([{name:'Коробка',unit:'шт.',ordered:'12',received:'0',price:'12,50'}]),
    [{name:'Коробка',unit:'шт.',ordered:'12',received:'0',price:'12.50'}]);
  assert.equal(normalizePickupItems([{name:'Коробка',unit:'шт.',ordered:'12',received:'-1',price:''}]),null);
});
test('OCR suggestions do not infer price from handwriting or totals',()=>{
  assert.deepEqual(readWaybillLines(['Наименование | Количество | Ед. | Цена','Коробка | 12 | шт. | 47,50','Итого | 570 | шт.','480 × 2800 = 1344000']),
    [{name:'Коробка',ordered:'12',unit:'шт.',price:'47.50',received:''}]);
});

test('no explicit unit-price column means no guessed price',()=>{
  assert.equal(readWaybillLines(['Наименование | Количество | Ед. | Сумма','Пакет | 8 | шт. | 2800'])[0].price,'');
  assert.equal(readWaybillLines(['Пакет | 8 | шт. | 2800'])[0].price,'');
});
