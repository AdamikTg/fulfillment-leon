import {access} from 'node:fs/promises';
import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createWorker,OEM,PSM} from 'tesseract.js';
import {photoMedia,parsePhotoText} from '../telegram/context-photo-parser.mjs';
import {scrubGroupText} from '../telegram/group-context.mjs';

// Static paths make the serverless bundler trace assets opened by the OCR worker.
const assetChecks=()=>Promise.all([
  access(new URL('../node_modules/tesseract.js-core/tesseract-core-simd.wasm',import.meta.url)),
  access(new URL('../node_modules/tesseract.js-core/tesseract-core.wasm',import.meta.url)),
  access(new URL('../node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm',import.meta.url)),
  access(new URL('../node_modules/tesseract.js-core/tesseract-core-lstm.wasm',import.meta.url)),
  access(new URL('../node_modules/@tesseract.js-data/rus/4.0.0_best_int/rus.traineddata.gz',import.meta.url)),
]);
const langPath=dirname(fileURLToPath(new URL('../node_modules/@tesseract.js-data/rus/4.0.0_best_int/rus.traineddata.gz',import.meta.url)));
export async function readGroupPhoto(encoded,{workerFactory=createWorker,pageMode=PSM.SINGLE_BLOCK}={}){
  if(typeof encoded!=='string'||encoded.length>3_333_336||!/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded))return null;
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.toString('base64')!==encoded||!photoMedia(bytes))return null;
  let worker,timeout,stopped=false;
  async function run(){
    if(workerFactory===createWorker)await assetChecks();
    worker=await workerFactory('rus',OEM.LSTM_ONLY,{langPath,cacheMethod:'none',errorHandler:()=>{}});
    if(stopped){await worker.terminate();return null;}
    await worker.setParameters({tessedit_pageseg_mode:pageMode});
    const {data}=await worker.recognize(bytes);
    return {text:data.text,confidence:data.confidence};
  }
  try{
    return await Promise.race([run(),new Promise(resolve=>{timeout=setTimeout(()=>resolve({text:'',confidence:0}),7500);})]);
  }catch(error){console.warn('Group photo OCR initialization failed:',error?.code==='ENOENT'?'assets missing':'worker error');return {text:'',confidence:0};}
  finally{stopped=true;clearTimeout(timeout);await worker?.terminate().catch(()=>{});}
}

export async function describePilotPhoto(encoded,options={}){
  const result=await readGroupPhoto(encoded,options);
  if(result===null)return null;
  if(!result?.text)return '';
  const parsed=parsePhotoText(result.text);
  if(parsed.state==='items')return scrubGroupText('На фото распознано: '+parsed.items.map(x=>x.name+' — '+x.quantity+' '+x.unit).join('; '),550);
  if(parsed.state==='total')return 'На фото распознано только количество: '+parsed.total+' шт. Название не читается.';
  return '';
}
