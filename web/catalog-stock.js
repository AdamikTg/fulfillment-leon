import {normalizeProductName} from '../src/catalog.js';

const CLIENT='Номер клиента';
const STOCK='Остаток, шт.';
const stockKeys=new Set([CLIENT,STOCK]);
export const stockFields=item=>({
  client:item?.extra?.find(([key])=>key===CLIENT)?.[1]??'',
  stock:item?.extra?.find(([key])=>key===STOCK)?.[1]??'',
});
export function withStock(item,client,stock) {
  const extra=(item.extra??[]).filter(([key])=>!stockKeys.has(key));
  if(client!=='') extra.push([CLIENT,client]);
  if(stock!=='') extra.push([STOCK,stock]);
  return {...item,extra};
}
export function stockIssues(client,stock) {
  const result=[];
  if(!/^[0-9]{1,10}$/.test(client) || !/[1-9]/.test(client)) result.push('укажите номер клиента цифрами');
  if(!/^(?:0|[1-9][0-9]{0,11})$/.test(stock)) result.push('укажите остаток целым числом от 0');
  return result;
}
const productKey=item=>normalizeProductName(item.name).toLocaleLowerCase('ru').replace(/\s+/gu,' ').trim();
const clientKey=value=>value.replace(/^0+(?=\d)/,'');
export function mergeStock(current,incoming) {
  const byName=new Map();
  for(const item of incoming) {
    const key=productKey(item);
    const group=byName.get(key)??new Map();
    const client=clientKey(stockFields(item).client);
    if(group.has(client)) throw Error('Для одного товара и номера клиента указано два остатка. Объедините эти строки в файле.');
    group.set(client,item);
    byName.set(key,group);
  }
  const neutralCount=new Map(),claimed=new Set();
  for(const item of current) {
    if(!stockFields(item).client) {
      const key=productKey(item);
      neutralCount.set(key,(neutralCount.get(key)??0)+1);
    }
  }
  const result=[];
  for(const item of current) {
    const key=productKey(item), group=byName.get(key), client=stockFields(item).client;
    if(!group) {result.push(item);continue;}
    if(client) {
      const replacement=group.get(clientKey(client));
      if(replacement) {
        const {stock}=stockFields(replacement);
        result.push(withStock(item,client,stock));
        group.delete(clientKey(client));
        claimed.add(key);
      } else result.push(item);
    } else result.push(item);
  }
  // Move a single unassigned card to its matching numbered entries. If there are
  // several differently configured cards, keep them and add the stock separately.
  for(let i=result.length-1;i>=0;i--) {
    const old=result[i],key=productKey(old),group=byName.get(key);
    if(!group?.size || claimed.has(key) || stockFields(old).client || neutralCount.get(key)!==1) continue;
    result.splice(i,1,...[...group.values()].map(item=>{
      const {client,stock}=stockFields(item);
      return withStock(old,client,stock);
    }));
    group.clear();
  }
  for(const group of byName.values()) result.push(...group.values());
  return result;
}
