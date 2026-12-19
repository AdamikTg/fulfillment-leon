const normalizeProductName=value=>String(value??'').normalize('NFKC').trim();

const int=value=>/^(?:0|[1-9]\d{0,11})$/u.test(String(value??''))?String(value):null;
const skuKey=value=>typeof value==='string'&&/^[\p{L}\p{N}][\p{L}\p{N}._/-]{0,59}$/u.test(value.trim())?value.trim().toLowerCase():null;
const nameKey=value=>typeof value==='string'&&value.trim().length>0&&value.trim().length<=100&&
  !/https?:|@|[\x00-\x1f]|телефон|адрес|инн|паспорт|парол|токен|клиент/i.test(value)?
  normalizeProductName(value).toLocaleLowerCase('ru').replaceAll('ё','е').replace(/\s+/gu,' ').trim():null;
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)?Date.parse(value):NaN;
const life=48*3600*1000;

export function stockClaim(text) {
  if(typeof text!=='string'||text.length>500||/\?|(?:^|\s)(?:не|вчера|завтра|будет|было|план|планируется|загрузили|отгрузили|забрали|приняли)(?=\s|$)/iu.test(text))return null;
  const match=text.trim().match(/^(?:остаток|осталось(?:\s+по)?)\s+(?:(?:артикул[ау]?|sku)\s+([\p{L}\p{N}._/-]+)|[«“"]([^»”"]+)[»”"])\s*[:=—-]\s*(\d{1,12})\s*(?:шт(?:ук[аи]?)?\.?)[.!\s]*$/iu);
  if(!match)return null;
  const key=match[1]?skuKey(match[1]):nameKey(match[2]);
  const quantity=int(match[3]);
  return key&&quantity!==null?{by:match[1]?'sku':'name',key,quantity}:null;
}

export function recentStockClaims(value,now=Date.now()) {
  if(!Array.isArray(value))return [];
  return value.slice(-60).flatMap(item=>{
    if(!item||!Number.isSafeInteger(item.at)||item.at<now-life||item.at>now+5_000)return [];
    const key=item.by==='sku'?skuKey(item.key):item.by==='name'?nameKey(item.key):null;
    const quantity=int(item.quantity);
    return key&&quantity!==null?[{by:item.by,key,quantity,at:item.at}]:[];
  });
}

export function reconcileGroupStock(base,observations,{source='catalog',now=Date.now()}={}) {
  const cleanClaims=recentStockClaims(observations,now);
  const items=base.map(row=>({name:row.name,sku:skuKey(row.sku),key:nameKey(row.key??row.name),
    baseline:int(row.quantity),baselineAt:date(row.updatedAt),claimed:null}));
  const index=new Map(), conflictKey=new Set();
  for(const item of items)for(const [kind,value] of [['sku',item.sku],['name',item.key]]){
    if(!value)continue;
    const key=kind+'#'+value;
    if(index.has(key))conflictKey.add(key);else index.set(key,item);
  }
  let unmatched=0;
  for(const claim of cleanClaims){
    const key=claim.by+'#'+claim.key;
    const item=conflictKey.has(key)?null:index.get(key);
    if(!item){unmatched++;continue;}
    const older=item.claimed;
    if(!older||older.at<claim.at)item.claimed={...claim,conflict:false};
    else if(older.at===claim.at&&older.quantity!==claim.quantity)older.conflict=true;
  }
  let total=0n, known=0, groups=0, conflicts=0;
  const uncertain=[];
  const rows=[];
  for(const item of items){
    const evidence=item.claimed;
    let quantity=item.baseline, origin=source;
    if(evidence?.conflict){
      conflicts++;uncertain.push({name:item.name,baseline:item.baseline,group:null,reason:'group-conflict'});
    }else if(evidence&&item.baseline!==evidence.quantity){
      if(item.baseline===null||(Number.isFinite(item.baselineAt)&&evidence.at>item.baselineAt)){
        quantity=evidence.quantity;origin='group';groups++;
      }else if(!Number.isFinite(item.baselineAt)||evidence.at===item.baselineAt){
        conflicts++;uncertain.push({name:item.name,baseline:item.baseline,group:evidence.quantity,
          reason:'time-unknown',groupAt:new Date(evidence.at).toISOString()});
      } // An explicitly older group observation does not replace newer table data.
    }
    if(quantity!==null){
      known++;total+=BigInt(quantity);
      if(Number(quantity)>0)rows.push({name:item.name,quantity,origin});
    }
  }
  return {source,positive:rows.length,quantity:String(total),isExact:conflicts===0&&unmatched===0&&known===items.length,
    unknown:items.length-known,usedGroup:groups,unmatched,conflicts,uncertain:uncertain.slice(0,5),items:rows.slice(0,5)};
}
