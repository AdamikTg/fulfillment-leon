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

import {readMarketplaceHandover} from '../src/pickup-items.js';
test('pickup manifest extracts one each, not order IDs; preserves a wrapped product name',()=>{
  const cell=(x,y,str)=>({transform:[1,0,0,1,x,y],str});
  const header=[cell(30,200,'№'),cell(55,200,'Товар, по 1 шт.'),cell(250,200,'Заказ')];
  const rows=[
    cell(30,170,'1'),cell(55,170,'Коробка A'),cell(250,170,'11111111111'),
    cell(30,138,'2'),cell(55,144,'Набор коробок'),cell(55,132,'с крышками'),cell(250,138,'22222222222'),
  ];
  assert.deepEqual(readMarketplaceHandover([...header,...rows]),[
    {name:'Коробка A',ordered:'1',unit:'шт.',price:'',received:''},
    {name:'Набор коробок с крышками',ordered:'1',unit:'шт.',price:'',received:''}
  ]);
  assert.deepEqual(readMarketplaceHandover([...header,...rows.slice(0,3),cell(35,230,'Готово к выдаче • 2 товара')]),[]);
  assert.deepEqual(readWaybillLines(['№  Товар, по 1 шт.  Заказ','1  Коробка A  11111111111  1234']),[]);
});
