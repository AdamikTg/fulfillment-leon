import {CATALOG_BYTE_LIMIT,CATALOG_LIMIT,normalizeProductName,sanitizeProduct} from './catalog.js';
const clientKey=value=>/^\d{1,10}$/u.test(value??'')?String(value).replace(/^0+(?=\d)/u,''):'';
const nameKey=name=>normalizeProductName(name).toLocaleLowerCase('ru').replace(/\s+/gu,' ').trim();
export function addPickupCatalogItems(products,rows,code){
  const key=clientKey(code);
  if(!key||key==='0')return {error:'Укажите внутренний номер клиента, чтобы добавлять товары в его каталог.'};
  if(!Array.isArray(products))return {error:'Не удалось прочитать текущий каталог. Позиции не сохранены.'};
  const known=new Set(products.filter(p=>clientKey(p?.extra?.find(([k])=>k==='Номер клиента')?.[1])===key).map(p=>nameKey(p.name)));
  const added=[];
  for(const row of rows){
    const name=nameKey(row.name);
    if(!name||known.has(name))continue;
    const product=sanitizeProduct({name:row.name,unit:row.unit,sku:'',extra:[['Номер клиента',String(code)]]});
    if(!product)return {error:'Проверьте наименование нового товара.'};
    added.push(product);known.add(name);
  }
  if(products.length+added.length>CATALOG_LIMIT||new TextEncoder().encode(JSON.stringify({version:' '.repeat(36),products:[...products,...added]})).length>CATALOG_BYTE_LIMIT)
    return {error:'Каталог достиг лимита. Сохраните позиции без добавления в каталог.'};
  return {added,products:[...products,...added]};
}
