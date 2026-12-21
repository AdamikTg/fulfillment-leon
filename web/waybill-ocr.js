import {readMarketplaceHandover,readWaybillLines} from '../src/pickup-items.js';
const assets=new URL('/ocr/',location.origin);
const url=name=>new URL(name,assets).href;
let script;
function getOcr(){
  return script??=new Promise((resolve,reject)=>{
    const node=document.createElement('script');
    node.src=url('tesseract.js');
    node.onload=()=>window.Tesseract?resolve(window.Tesseract):reject(Error('Распознавание не запустилось.'));
    node.onerror=()=>{script=null;reject(Error('Не удалось загрузить распознавание.'));};
    document.head.append(node);
  });
}
function columns(parts){
  const line=[];
  let right=-Infinity;
  for(const p of parts.sort((a,b)=>a.x-b.x)){
    line.push(line.length?(p.x-right>10?'  ':' '):'',p.text);right=p.x+p.width;
  }
  return line.join('');
}
function pdfRows(items){
  const rows=[];
  for(const p of items){
    if(!p.str?.trim()||!p.transform)continue;
    const [,,,,x,y]=p.transform;
    let row=rows.find(r=>Math.abs(r.y-y)<=2);
    if(!row){row={y,parts:[]};rows.push(row);}
    row.parts.push({x,width:p.width,text:p.str.trim()});
  }
  return rows.sort((a,b)=>b.y-a.y).map(r=>columns(r.parts));
}
function tsvRows(input){
  const rows=new Map();
  for(const line of (input??'').split('\n')){
    const parts=line.split('\t');
    if(parts[0]!=='5'||parts.length!==12||!parts[11].trim())continue;
    const key=parts.slice(1,5).join(':');
    if(!rows.has(key))rows.set(key,[]);
    rows.get(key).push({x:Number(parts[6])/2,width:Number(parts[8])/2,text:parts[11].trim()});
  }
  return [...rows.values()].map(columns);
}
export async function inspectWaybill(file){
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(!bytes.length||bytes.length>2_500_000)throw Error('Размер файла должен быть до 2,5 МБ.');
  const isPdf=bytes[0]===37&&bytes[1]===80&&bytes[2]===68&&bytes[3]===70;
  const isImage=(bytes[0]===255&&bytes[1]===216)||(bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71);
  if(!isPdf&&!isImage)throw Error('Для распознавания нужен PDF, JPG или PNG.');
  let worker,doc,task,timer,cancelled=false;
  async function imageRows(canvas){
    if(!worker){
      const ocr=await getOcr();
      worker=await ocr.createWorker('rus',1,{
        workerPath:url('worker.js'),corePath:url('core.wasm.js'),langPath:assets.href,
        workerBlobURL:false,cacheMethod:'none'
      });
      if(cancelled){await worker.terminate();throw Error('Распознавание остановлено.');}
      await worker.setParameters({tessedit_pageseg_mode:6,preserve_interword_spaces:'1'});
    }
    const {data}=await worker.recognize(canvas,{}, {text:true,tsv:true});
    const plain=readWaybillLines(data.text.split('\n')), grouped=readWaybillLines(tsvRows(data.tsv));
    // Preserve the interpretation with the most recognized rows, then explicit prices.
    const priced=rows=>rows.filter(r=>r.price).length;
    return grouped.length>plain.length||(grouped.length===plain.length&&priced(grouped)>priced(plain))?grouped:plain;
  }
  async function run(){
    if(!isPdf)return {rows:await imageRows(bytes),pages:1,truncated:false};
    const pdf=await import(url('pdf.mjs'));
    pdf.GlobalWorkerOptions.workerSrc=url('pdf.worker.mjs');
    task=pdf.getDocument({data:bytes,isEvalSupported:false,useSystemFonts:true,disableFontFace:true});
    doc=await task.promise;
    const rows=[];
    for(let i=1;i<=Math.min(doc.numPages,3)&&!cancelled;i++){
      const page=await doc.getPage(i);
      const content=await page.getTextContent();
      const handover=readMarketplaceHandover(content.items);
      const textRows=handover??readWaybillLines(pdfRows(content.items));
      if(handover!==null||textRows.length){
        rows.push(...textRows);
      }else{
        const box=page.getViewport({scale:1});
        const viewport=page.getViewport({scale:Math.min(2.5,1600/Math.max(box.width,box.height))});
        const canvas=document.createElement('canvas');
        canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
        try{await page.render({canvas,canvasContext:canvas.getContext('2d'),viewport}).promise;rows.push(...await imageRows(canvas));}
        finally{canvas.width=0;canvas.height=0;}
      }
      page.cleanup();
    }
    return {rows:rows.slice(0,100),pages:Math.min(doc.numPages,3),truncated:doc.numPages>3||rows.length>100};
  }
  try{
    return await Promise.race([run(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Распознавание заняло слишком много времени. Заполните строки вручную.')),30000);})]);
  }finally{cancelled=true;clearTimeout(timer);await worker?.terminate().catch(()=>{});await task?.destroy().catch(()=>{});}
}
