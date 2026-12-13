import { read, set_cptable, utils } from 'xlsx';
import * as codepages from 'xlsx/dist/cpexcel';
import { parseGrid } from '../src/shared.js';

set_cptable(codepages);

const formats = new Set(['xlsx','xls','ods','csv','tsv']);
const rowLimit = 1000;
const catalogRowLimit = 8192;
const columnLimit = 128;

function decodeText(data) {
  const bytes=new Uint8Array(data);
  if(bytes[0]===0xff && bytes[1]===0xfe) return new TextDecoder('utf-16le').decode(data);
  if(bytes[0]===0xfe && bytes[1]===0xff) return new TextDecoder('utf-16be').decode(data);
  try {return new TextDecoder('utf-8',{fatal:true}).decode(data);}
  catch {return new TextDecoder('windows-1251').decode(data);}
}

export async function readPositionsFile(file) {
  const workbook=await readWorkbook(file);
  return {names:workbook.names,rows:name=>parseGrid(workbook.grid(name))};
}

export async function readWorkbook(file,{catalog=false}={}) {
  const ext=file.name.split('.').at(-1).toLowerCase();
  if(!formats.has(ext)) throw Error('Выберите файл XLSX, XLS, ODS, CSV или TSV.');
  if(!file.size) throw Error('Файл пуст.');
  if(file.size>8*1024*1024) throw Error('Файл больше 8 МБ. Сохраните лист с позициями в отдельный файл.');
  const bytes=await file.arrayBuffer();
  const isText=ext==='csv'||ext==='tsv';
  let book;
  try {
    book=read(isText?decodeText(bytes):bytes,{
      type:isText?'string':'array',
      raw:true,
      cellText:true,
      cellFormula:false,
      dense:true,
      ...(catalog?{nodim:true}:{sheetRows:rowLimit+1}),
      ...(ext==='tsv'?{FS:'\t'}:{}),
    });
  } catch {
    throw Error('Файл не читается. Откройте его в редакторе и сохраните заново.');
  }
  const names=book.SheetNames;
  if(!names.length) throw Error('В файле нет листов.');
  return {
    names,
    grid(name,{formatted=false,offset=false}={}) {
      const sheet=book.Sheets[name];
      if(!sheet?.['!ref']) throw Error('На листе нет позиций.');
      const range=utils.decode_range(sheet['!fullref'] || sheet['!ref']);
      const tooManyRows=catalog ? range.e.r-range.s.r+1>catalogRowLimit : range.e.r>=rowLimit;
      if(tooManyRows || range.e.c-range.s.c+1>columnLimit) {
        throw Error(catalog
          ? 'На листе слишком много строк или столбцов. Перенесите таблицу с товарами на отдельный лист.'
          : 'Лист слишком большой. Сохраните столбцы с позициями на отдельном листе.');
      }
      const data=utils.sheet_to_json(sheet,{header:1,defval:'',blankrows:true,raw:!formatted});
      return offset ? {data,start:range.s.r+1} : data;
    },
  };
}
