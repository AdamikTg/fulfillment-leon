import { normalizeProductName, productErrors } from '../src/catalog.js';
import { clean } from '../src/shared.js';
import { stockIssues, withStock } from './catalog-stock.js';

const nameHeaders=[
  'наименование товара','название товара','наименование продукции','наименование позиции','название позиции',
  'наименование номенклатуры','наименование по документам','полное наименование','номенклатура','норменклатура',
  'наименование','название','товар','товары',
  'product name','item name','name','product','описание позиции','описание товара','описание','description',
];
const skuHeaders=[
  'артикул продавца','артикул поставщика','артикул товара','артикул производителя','sku','артикул','код товара','product code',
  'item code','article','код','артикул wb','артикул ozon',
];
const normalizeHeader=value=>clean(value).toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/[^a-zа-я0-9]+/g,' ').trim();

function findColumn(headers,aliases) {
  for(const alias of aliases) {
    const column=headers.indexOf(alias);
    if(column!==-1) return column;
  }
  return -1;
}

export function readCatalog(workbook) {
  let selected;
  let fallback;
  let readableSheets=0;
  let sheetError;
  for(const sheet of workbook.names) {
    let grid;
    try {grid=workbook.grid(sheet,{formatted:true,offset:true});}
    catch(error) {sheetError??=error;continue;}
    const rows=grid.data.map((values,index)=>({values:values.map(clean),number:grid.start+index}))
      .filter(row=>row.values.some(Boolean));
    if(!rows.length) continue;
    readableSheets++;
    let bestHeader;
    for(let index=0;index<Math.min(rows.length,30);index++) {
      const headers=rows[index].values.map(normalizeHeader);
      const name=findColumn(headers,nameHeaders);
      if(name===-1) continue;
      const sku=findColumn(headers,skuHeaders);
      const client=findColumn(headers,['номер клиента']);
      const stock=findColumn(headers,['остаток шт','остаток в штуках','остаток']);
      const items=rows.slice(index+1);
      const count=items.filter(row=>row.values[name]).length;
      const score=(sku!==-1?2:0)+(headers[name]!=='товары' && headers[name]!=='товар'?1:0);
      if(!bestHeader || score>bestHeader.score) bestHeader={items,name,sku,client,stock,count,score};
    }
    if(bestHeader && (!selected || bestHeader.count>selected.count ||
      (bestHeader.count===selected.count && bestHeader.score>selected.score))) selected=bestHeader;
    if(rows.every(row=>row.values.slice(2).every(value=>!value)) &&
       rows.every(row=>/\p{L}/u.test(row.values[0] || '')) &&
       !rows[0].values.some(value=>/^(?:приемка|поставка|склад|остаток|количество|цена|сумма|штрихкод)$/.test(normalizeHeader(value)))) {
      fallback={items:rows,name:0,sku:rows.some(row=>row.values[1])?1:-1};
    }
  }
  if(!selected && readableSheets===1) selected=fallback;
  if(!selected) {
    if(!readableSheets && sheetError) throw sheetError;
    throw Error('Не нашли названия товаров. Добавьте заголовок «Название» или «Наименование» над названиями и загрузите файл снова.');
  }
  const stockMode=selected.client>=0 && selected.stock>=0;
  const products=[];
  const issues=[];
  for(const row of selected.items) {
    const product={name:normalizeProductName(row.values[selected.name]),sku:row.values[selected.sku] || '',unit:'',extra:[]};
    if(!product.name && !product.sku) continue;
    const errors=productErrors(product);
    if(errors.length) issues.push('Строка '+row.number+': '+errors.join(', ')+'.');
    else if(stockMode) {
      const client=row.values[selected.client]||'',stock=row.values[selected.stock]||'';
      const bad=stockIssues(client,stock);
      if(bad.length) issues.push('Строка '+row.number+': '+bad.join(', ')+'.');
      else products.push(withStock(product,client,stock));
    } else products.push(product);
  }
  return {products,issues,stockMode};
}
