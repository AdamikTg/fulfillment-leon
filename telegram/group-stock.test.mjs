import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stockClaim,reconcileGroupStock } from './group-stock.mjs';

const now=Date.parse('2026-12-19T17:42:00Z'), past=now-20_000, ancient=now-60_000;
const product={name:'Коробка',sku:'PK-10',quantity:'24'};
const obs=(quantity,at=past)=>({...stockClaim('Остаток артикул PK-10: '+quantity+' шт.'),at});
test('stock claim requires a final explicit balance with a product identity',()=>{
  assert.deepEqual(stockClaim('Остаток «Коробка»: 0 шт.'),{by:'name',key:'коробка',quantity:'0'});
  assert.equal(stockClaim('Загрузили 20 шт., остаток неизвестен'),null);
  assert.equal(stockClaim('Остаток «Коробка» 20 шт. завтра'),null);
  assert.equal(stockClaim('Осталось по артикулу PK-10: 20 шт.?'),null);
});
test('latest dated group figure can replace a dated older baseline, never writes it',()=>{
  const base={...product,updatedAt:new Date(ancient).toISOString()};
  const r=reconcileGroupStock([base],[obs(11)],{source:'google-sheet',now});
  assert.equal(r.isExact,true);
  assert.equal(r.quantity,'11');
  assert.equal(r.items[0].origin,'group');
  assert.equal(base.quantity,'24');
  const newer={...product,updatedAt:new Date(now-1_000).toISOString()};
  assert.equal(reconcileGroupStock([newer],[obs(11)],{now}).quantity,'24');
});
test('untimestamped extracts report both values and do not claim a precise combined balance',()=>{
  const r=reconcileGroupStock([product],[obs(11)],{now});
  assert.equal(r.quantity,'24');
  assert.equal(r.isExact,false);
  assert.equal(r.uncertain[0].baseline,'24');
  assert.equal(r.uncertain[0].group,'11');
  const duplicate=reconcileGroupStock([product,{...product,name:'Другой товар'}],[obs(11)],{now});
  assert.equal(duplicate.unmatched,1);
  assert.equal(duplicate.isExact,false);
  const old=reconcileGroupStock([product],[obs(11,now-49*3600*1000)],{now});
  assert.equal(old.isExact,true);
  const zero=reconcileGroupStock([{...product,updatedAt:new Date(ancient).toISOString()}],[obs(0)],{now});
  assert.equal(zero.positive,0);
  assert.equal(zero.quantity,'0');
});
