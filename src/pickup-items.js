import {pickupAmount} from '../telegram/pickup-fields.mjs';
const clean=(value,max)=>typeof value==='string'&&value.trim().length<=max&&!/[\x00-\x1f\x7f]/u.test(value)?value.trim():'';
function decimal(value){return typeof value==='string'?value.trim().replace(/(?<=\d)[\u00a0\u202f ](?=\d)/gu,'').replace(',','.'):'';}
export function unitPrice(value){
  const n=decimal(value);
  return /^(0|[1-9]\d{0,9})(?:\.\d{1,2})?$/u.test(n)?n:null;
}
export function normalizePickupItems(items){
  if(!Array.isArray(items)||items.length>100)return null;
  const rows=[];
  for(const x of items){
    if(!x||typeof x!=='object')return null;
    const name=clean(x.name,180), unit=clean(x.unit,28), ordered=pickupAmount(decimal(x.ordered));
    const received=x.received===''||x.received==null?null:pickupAmount(decimal(x.received),true);
    const price=x.price===''||x.price==null?null:unitPrice(x.price);
    if(!name||!unit||!ordered||(x.received!=null&&x.received!==''&&received==null)||
       (x.price!=null&&x.price!==''&&price==null))return null;
    rows.push({name,unit,ordered,received,price});
  }
  return rows;
}

// Only explicit per-row columns are candidates. Never infer prices or amounts from a total.
export function readWaybillLines(lines){
  const items=[];
  let columns;
  for(const raw of lines){
    const line=raw.trim();
    if(/^(?:итого|всего|total)(?=$|[\s:|])/iu.test(line)||/[×=]/u.test(line))continue;
    const parts=line.split(/\s*(?:\||\t)\s*| {2,}/u);
    if(parts.length<2||parts.length>10)continue;
    const nameAt=parts.findIndex(x=>/^(?:наименование|название|товар|item|product)(?:\s|$)/iu.test(x));
    const quantityAt=parts.findIndex(x=>/^(?:количество|кол[-.]?\s?во|к-во|qty|quantity)(?:\s|$)/iu.test(x));
    if(nameAt>=0&&quantityAt>=0){
      columns={nameAt,quantityAt,unitAt:parts.findIndex(x=>/^(?:ед\.?|ед\.\s*изм\.?|unit)(?:\s|$)/iu.test(x)),
        priceAt:parts.findIndex(x=>/^(?:цена(?:\s+(?:за\s+ед\.?|единицы|без\s+ндс))*|стоимость единицы|unit price|price)(?:$|[\s,₽])/iu.test(x)&&!/сумма|итого|total/iu.test(x))};
      continue;
    }
    let name,ordered,unit='',price='';
    if(columns){
      name=parts[columns.nameAt];ordered=parts[columns.quantityAt];
      unit=parts[columns.unitAt]||'';
      price=parts[columns.priceAt]||'';
    }else{
      const data=/^\d{1,4}[.)]?$/u.test(parts[0])?parts.slice(1):parts;
      [name,ordered,unit='']=data;
      // Without a price header, a trailing number could be the total.
      if(unitPrice(unit)!=null)unit='';
    }
    if(!name||!/[\p{L}]/u.test(name)||name.length>180||!pickupAmount(decimal(ordered)))continue;
    if(unit&&!/^[\p{L}.³² /-]{1,14}$/u.test(unit))continue;
    if(price&&!unitPrice(price))price='';
    items.push({name,ordered:decimal(ordered),unit:unit||'шт.',price:decimal(price),received:''});
    if(items.length===100)break;
  }
  return items;
}
