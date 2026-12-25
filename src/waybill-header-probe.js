import {createWorker,OEM,PSM} from 'tesseract.js';
import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {photoMedia} from '../telegram/context-photo-parser.mjs';

const langPath=dirname(fileURLToPath(new URL('../node_modules/@tesseract.js-data/rus/4.0.0_best_int/rus.traineddata.gz',import.meta.url)));
// Printed field labels are evidence of an inventory/price table, not proof of a waybill.
// Never take handwritten numbers from this scan or create an operational pickup from it.
const labelPatterns={name:/^(?:наименование|название)$/iu,goods:/^товар(?:а|ов)?$/iu,quantity:/^количество$/iu,price:/^(?:стоимость|цена)$/iu,unit:/^единиц(?:а|ы|у)$/iu,date:/^дата$/iu};
export function headerEvidence(tsvs){
  const labels=new Set();
  for(const tsv of tsvs){
    for(const line of String(tsv??'').split('\n')){
      const a=line.split('\t');
      if(a.length!==12||a[0]!=='5'||Number(a[10])<60)continue;
      const word=a[11].replace(/^[^\p{L}]+|[^\p{L}]+$/gu,'');
      for(const [label,re] of Object.entries(labelPatterns))if(re.test(word))labels.add(label);
    }
  }
  return {candidate:['name','goods','quantity','price','unit','date'].every(label=>labels.has(label)),labels:[...labels]};
}
export async function probeWaybillHeader(encoded,{maxMs=7500}={}){
  const bytes=typeof encoded==='string'?Buffer.from(encoded,'base64'):null;
  if(!bytes||!photoMedia(bytes))return {candidate:false,labels:[]};
  let worker, timer, stopped=false;
  const run=async()=>{
    const {default:sharp}=await import('sharp');
    const source=sharp(bytes,{limitInputPixels:12_000_000});
    const {width:w,height:h}=await source.metadata();if(!w||!h||w<200||h<200)return {candidate:false,labels:[]};
    worker=await createWorker('rus',OEM.LSTM_ONLY,{langPath,cacheMethod:'none',errorHandler:()=>{}});
    if(stopped){await worker.terminate();return {candidate:false,labels:[]};}
    const tsvs=[];
    // Overlapping upper-page areas help isolate printed headers from handwriting and grid lines.
    for(const [l,t,cw,ch,mode] of [[0,.12,.43,.12,PSM.SINGLE_BLOCK],[0,.12,.43,.12,PSM.SPARSE_TEXT],[.2,.1,.8,.18,PSM.SINGLE_BLOCK],[0,.08,1,.29,PSM.SPARSE_TEXT]]){
      if(stopped)break;
      const left=Math.round(w*l),top=Math.round(h*t),width=Math.min(w-left,Math.round(w*cw)),height=Math.min(h-top,Math.round(h*ch));
      const crop=await sharp(bytes,{limitInputPixels:12_000_000}).grayscale().extract({left,top,width,height}).normalize().resize({width:Math.min(2200,Math.round(width*2.5))}).png().toBuffer();
      await worker.setParameters({tessedit_pageseg_mode:mode});
      const {data}=await worker.recognize(crop,{},{tsv:true,text:true});tsvs.push(data.tsv);
      if(headerEvidence(tsvs).candidate)break;
    }
    return headerEvidence(tsvs);
  };
  try {return await Promise.race([run(),new Promise(resolve=>{timer=setTimeout(()=>resolve({candidate:false,labels:[]}),maxMs)})]);}
  catch{return {candidate:false,labels:[]};}
  finally{stopped=true;clearTimeout(timer);await worker?.terminate().catch(()=>{});}
}
