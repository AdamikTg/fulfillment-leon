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
    if(nameAt>=0&&quantityAt<0&&parts.some(x=>/^(?:заказ|номер заказа|артикул|штрихкод|sku|order)(?:$|[\s№])/iu.test(x)))return [];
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
      if(!unit||unitPrice(unit)!=null||decimal(ordered).length>7)continue;
    }
    if(!name||!/[\p{L}]/u.test(name)||name.length>180||!pickupAmount(decimal(ordered)))continue;
    if(unit&&!/^[\p{L}.³² /-]{1,14}$/u.test(unit))continue;
    if(price&&!unitPrice(price))price='';
    items.push({name,ordered:decimal(ordered),unit:unit||'шт.',price:decimal(price),received:''});
    if(items.length===100)break;
  }
  return items;
}

// A marketplace handover sheet can declare "one item per row". Order and SKU IDs are never counts.
export function readMarketplaceHandover(items){
  const cells=items.flatMap(p=>{
    if(!p.str?.trim()||!p.transform)return [];
    const [,,,,x,y]=p.transform;
    return Number.isFinite(x)&&Number.isFinite(y)?[{text:p.str.trim(),x,y}]:[];
  });
  const title=cells.find(c=>/^товар\s*,?\s+по\s+1\s+шт\.?$/iu.test(c.text));
  if(!title)return null;
  const order=cells.find(c=>c.x>title.x&&Math.abs(c.y-title.y)<3&&/^заказ$/iu.test(c.text));
  const index=cells.find(c=>c.x<title.x&&Math.abs(c.y-title.y)<3&&c.text==='№');
  if(!order||!index)return [];
  const anchors=cells.filter(c=>c.y<title.y-4&&Math.abs(c.x-index.x)<6&&/^[1-9]\d{0,2}$/u.test(c.text))
    .filter(c=>cells.some(k=>Math.abs(k.y-c.y)<4&&Math.abs(k.x-order.x)<9&&/^\d{6,}$/u.test(k.text)))
    .sort((a,b)=>b.y-a.y);
  if(!anchors.length||anchors.length>100||anchors.some((c,i)=>Number(c.text)!==i+1))return [];
  const count=cells.map(c=>c.text.match(/готово к выдаче[^\d]*(\d+)\s+товар/iu)?.[1]).find(Boolean);
  if(count&&Number(count)!==anchors.length)return [];
  const rows=[];
  for(const [i,anchor] of anchors.entries()){
    const stepAbove=i?anchors[i-1].y-anchor.y:anchors[0].y-(anchors[1]?.y??anchors[0].y-24);
    const stepBelow=anchors[i+1]?anchor.y-anchors[i+1].y:stepAbove;
    const band=Math.min(13,Math.min(stepAbove,stepBelow)/2-1);
    const words=cells.filter(c=>c.x>=title.x-3&&c.x<order.x-4&&Math.abs(c.y-anchor.y)<=band)
      .sort((a,b)=>Math.abs(a.y-b.y)<2?a.x-b.x:b.y-a.y);
    const name=words.map(c=>c.text).join(' ').replace(/\s+/gu,' ').trim();
    if(!name||name.length>180||!/[\p{L}]/u.test(name))return [];
    rows.push({name,ordered:'1',unit:'шт.',price:'',received:''});
  }
  return rows;
}
