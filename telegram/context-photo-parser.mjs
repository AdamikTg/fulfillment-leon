import {pickupAmount,pickupFileBytes} from './pickup-fields.mjs';

// JPEG/PNG only; cap decoded dimensions before handing input to OCR.
export function photoMedia(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length<24||bytes.length>pickupFileBytes)return null;
  let width,height,type;
  if(bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&bytes.toString('ascii',12,16)==='IHDR'){
    width=bytes.readUInt32BE(16); height=bytes.readUInt32BE(20);type='image/png';
  } else if(bytes[0]===0xff&&bytes[1]===0xd8){
    type='image/jpeg';
    for(let i=2;i+4<bytes.length;){
      if(bytes[i++]!==0xff)break;
      while(bytes[i]===0xff)i++;
      const kind=bytes[i++];
      if(kind===0xda||kind===0xd9||i+2>bytes.length)break;
      const length=bytes.readUInt16BE(i);
      if(length<2||i+length>bytes.length)break;
      if([0xc0,0xc1,0xc2].includes(kind)&&length>=8){height=bytes.readUInt16BE(i+3);width=bytes.readUInt16BE(i+5);break;}
      i+=length;
    }
  }
  return width>0&&height>0&&width<=5000&&height<=5000&&width*height<=12_000_000?type:null;
}

const qty=s=>pickupAmount(s?.replace(/[\u00a0\u202f ]/g,'')??'');
const piece='(?:шт\\.?|штук(?:а|и)?)';
const digits='(?:\\d{1,12}|\\d{1,3}(?:[ \\u00a0\\u202f]\\d{3}){1,3})';
const count='('+digits+'(?:[,.]\\d{1,6})?)';
const totalPattern=new RegExp('^(?:(?:итого(?: товаров)?|всего(?: товаров)?|общее количество(?: товаров)?|количество товаров)\\s*[:=–-]?\\s*'+count+'\\s*'+piece+'|(?:общее количество товаров|количество товаров)\\s*[:=–-]?\\s*'+count+')\\s*\\.?$','iu');
const rowPattern=new RegExp('^(.{1,230}?)(?:\\s*[:|]\\s*|\\s+[–-]\\s+|\\s{2,})'+count+'\\s*'+piece+'\\s*\\.?$','iu');
const review=()=>({state:'review',items:[],total:null});
export function parsePhotoText(text){
  if(typeof text!=='string'||text.length>24_000)return review();
  const lines=text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const items=[], totals=new Set();
  for(const line of lines){
    const t=totalPattern.exec(line);
    if(t){const n=qty(t[1]??t[2]);if(!n)return review();totals.add(n);continue;}
    if(/^(?:итого|всего|общее количество|количество товаров)(?=[\s:]|$)/iu.test(line)){
      continue;
    }
    const row=rowPattern.exec(line);
    if(row){
      const name=row[1].replace(/^\d{1,3}[.)]\s+/u,'').trim(), quantity=qty(row[2]);
      if(!quantity||!/[\p{L}]/u.test(name)||/^(?:всего|итого|количество|вес|мест|сумма)(?:\s|$)/iu.test(name))return review();
      items.push({name,quantity,unit:'шт.'});
      if(items.length>100)return review();
    } else if(/\d/u.test(line)&&/(?:^|\s)(?:шт\.?|штук(?:а|и)?)(?=\s|$)/iu.test(line))return review();
  }
  if(totals.size>1)return review();
  if(!totals.size&&!items.length){
    // Some printed waybills have a handwritten equation spanning three cells.
    // Only trust an intact equation in an explicitly labelled quantity/price table.
    // This does not substitute for reading illegible handwriting.
    const normalized=text.toLowerCase().replace(/\s+/gu,' ');
    if(!/количество.+(?:стоимость единицы|цена за единицу).+(?:общая сумма|сумма)/iu.test(normalized))return review();
    const equations=lines.flatMap(line=>[...line.matchAll(/^(?:[\p{L}\p{N}\/._-]+\s+){0,4}?([1-9]\d{0,7})\s*[xх×*]\s*([1-9]\d{0,8})\s*=\s*((?:[1-9]\d{0,2}(?:[ \u00a0\u202f]\d{3}){1,3}|[1-9]\d{0,11}))\s*$/giu)]);
    if(equations.length!==1)return review();
    const [,q,rate,amount]=equations[0];
    if(BigInt(q)*BigInt(rate)!==BigInt(amount.replace(/\s/gu,'')))return review();
    return {state:'total',items:[],total:q};
  }
  const total=[...totals][0]??null;
  // Integer arithmetic in millionths avoids decimal rounding on quantities.
  const scaled=s=>{const [w,d='']=s.split('.');return BigInt(w)*1_000_000n+BigInt(d.padEnd(6,'0'));};
  if(total&&items.length&&scaled(total)!==items.reduce((sum,row)=>sum+scaled(row.quantity),0n))return review();
  return {state:items.length?'items':'total',items,total};
}

