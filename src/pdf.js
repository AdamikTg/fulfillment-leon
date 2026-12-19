import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import regular from './print-regular.ttf';
import bold from './print-bold.ttf';
import { TYPES, dateText, money, priceText } from './shared.js';

const units = ['','один','два','три','четыре','пять','шесть','семь','восемь','девять'];
const teens = ['десять','одиннадцать','двенадцать','тринадцать','четырнадцать','пятнадцать','шестнадцать','семнадцать','восемнадцать','девятнадцать'];
const tens = ['','','двадцать','тридцать','сорок','пятьдесят','шестьдесят','семьдесят','восемьдесят','девяносто'];
const hundreds = ['','сто','двести','триста','четыреста','пятьсот','шестьсот','семьсот','восемьсот','девятьсот'];
const scales = [[],['тысяча','тысячи','тысяч'],['миллион','миллиона','миллионов'],['миллиард','миллиарда','миллиардов']];
function plural(number, forms) {
  if (number % 100 >= 11 && number % 100 <= 14) return forms[2];
  return number % 10 === 1 ? forms[0] : number % 10 >= 2 && number % 10 <= 4 ? forms[1] : forms[2];
}

function words(cents) {
  const rubles = Number(cents / 100n);
  const kopeks = Number(cents % 100n);
  const groups = [];
  for (let rest = rubles, group = 0; rest > 0; rest = Math.floor(rest / 1000), group++) {
    const n = rest % 1000;
    if (!n) continue;
    const tail = n % 100;
    const digit = n % 10;
    const one = group === 1 && digit === 1 ? 'одна' : group === 1 && digit === 2 ? 'две' : units[digit];
    const ending = group ? plural(n, scales[group]) : '';
    const middle = tail >= 10 && tail <= 19 ? [teens[tail - 10]] : [tens[Math.floor(tail / 10)], one];
    groups.unshift([hundreds[Math.floor(n / 100)], ...middle, ending].filter(Boolean).join(' '));
  }
  const phrase = (groups.join(' ') || 'ноль') + ' ' + plural(rubles,['рубль','рубля','рублей']) + ' ' +
    String(kopeks).padStart(2,'0') + ' ' + plural(kopeks,['копейка','копейки','копеек']);
  return phrase[0].toUpperCase() + phrase.slice(1);
}

export async function makePDF(data) {
  const pdf = await PDFDocument.create({updateMetadata:false});
  pdf.registerFontkit(fontkit);
  const normal = await pdf.embedFont(regular, { subset: true });
  const strong = await pdf.embedFont(bold, { subset: true });
  pdf.setTitle((data.testInvoice?'ТЕСТ — НЕ ДЛЯ ОПЛАТЫ. ':'')+TYPES[data.type] + ' № ' + data.number);
  pdf.setProducer('Фулфилмент');
  const W = 595.28, H = 841.89, left = 32, right = W - left;
  const bottom = H - 37;
  let page, y;
  const pages = [];
  const newPage = () => {
    page = pdf.addPage([W, H]);
    pages.push(page);
    y = 31;
    if(data.testInvoice) put('ТЕСТОВЫЙ СЧЁТ · НЕ ДЛЯ ОПЛАТЫ',left,12,10,strong);
  };
  const display = text => String(text ?? '').replace(/[\u00a0\u202f]/g,' ');
  const width = (text,size,font=normal) => font.widthOfTextAtSize(display(text),size);
  function put(text,x,top,size=9,font=normal) {
    if (text) page.drawText(display(text),{x,y:H-top-size,size,font});
  }
  function line(x1,top1,x2,top2,thickness=.5) {
    page.drawLine({start:{x:x1,y:H-top1},end:{x:x2,y:H-top2},thickness});
  }
  function wrap(text,max,size=9,font=normal) {
    const results=[];
    let current='';
    for (const word of display(text).split(/\s+/).filter(Boolean)) {
      if (current && width(current+' '+word,size,font)<=max) {
        current+=' '+word;
        continue;
      }
      if (current) results.push(current);
      current='';
      for(const char of word) {
        if (width(current+char,size,font)>max && current) {
          results.push(current);
          current='';
        }
        current+=char;
      }
    }
    if(current) results.push(current);
    return results.length ? results : [''];
  }
  function flow(label,value) {
    if (!value) return;
    const labelWidth = 79;
    const lines = wrap(value,right-left-labelWidth-4);
    put(label,left,y,9,strong);
    lines.forEach((value,index)=>put(value,left+labelWidth,y+index*12));
    y += lines.length*12+6;
  }
  function bank(org) {
    const split=left+(right-left)*.59;
    const key=split+44;
    const middle=left+136;
    const bankLines=wrap(org.bank,split-left-10,9);
    const recipientLines=wrap(org.name,split-left-10,9);
    const bankEnd=y+Math.max(33,bankLines.length*11+19);
    const idsEnd=bankEnd+19;
    const end=idsEnd+Math.max(38,recipientLines.length*11+19);
    const values=[['БИК',org.bik],['Сч. №',org.correspondent],['Сч. №',org.account]];
    line(left,y,right,y);
    line(left,end,right,end);
    for(const x of [left,split,key,right]) line(x,y,x,end);
    line(left,bankEnd,split,bankEnd);
    line(left,idsEnd,split,idsEnd);
    line(middle,bankEnd,middle,idsEnd);
    bankLines.forEach((value,index)=>put(value,left+5,y+4+11*index));
    put('Банк получателя',left+5,bankEnd-12,7);
    put('ИНН '+org.inn,left+5,bankEnd+4);
    if(org.kpp) put('КПП '+org.kpp,middle+5,bankEnd+4);
    recipientLines.forEach((value,index)=>put(value,left+5,idsEnd+4+index*11));
    put('Получатель',left+5,end-12,7);
    values.forEach(([label,value],index)=>{
      if(index) line(split,y+index*20,right,y+index*20);
      put(label,split+5,y+5+index*20);
      put(value,key+5,y+5+index*20);
    });
    y=end+17;
  }
  const parties = party => [party.name, 'ИНН '+party.inn, party.kpp && 'КПП '+party.kpp, party.address].filter(Boolean).join(', ');
  const x = [left,left+25,right-237,right-175,right-131,right-65,right];
  const headers=['№','Наименование услуги','Кол-во','Ед.','Цена, руб.','Сумма, руб.'];
  function tableRow(source, height, heading=false) {
    const size = heading ? 8.6 : 8.8;
    const font = heading ? strong : normal;
    line(left,y,right,y);
    x.forEach(edge=>line(edge,y,edge,y+height));
    source.forEach((values,index) => values.forEach((text, offset) => {
      const horizontal = [0,2,4,5].includes(index) ? x[index+1]-5-width(text,size,font) : x[index]+5;
      put(text,horizontal,y+5+offset*11,size,font);
    }));
    y+=height;
  }
  function header() {
    tableRow(headers.map(value=>[value]),20,true);
  }
  function continued(withTable) {
    newPage();
    put(TYPES[data.type]+' № '+data.number+' от '+dateText(data.date),left,y,10,strong);
    y+=22;
    if(withTable) header();
  }
  newPage();
  if (data.type === 'invoice') bank(data.org);
  const title = TYPES[data.type]+' № '+data.number+' от '+dateText(data.date);
  const titleLines = wrap(title,right-left,17,strong);
  titleLines.forEach((value,index)=>put(value,left,y+index*20,17,strong));
  y+=titleLines.length*20+7;
  line(left,y,right,y,1.05);
  y+=12;
  flow('Исполнитель',parties(data.org));
  flow('Заказчик',parties(data.client));
  flow('Основание',data.basis || '—');
  y+=3;
  header();
  for (const [index,row] of data.rows.entries()) {
    const parts = [String(index+1),row.name,row.qty,row.unit,priceText(row.price),money(row.cents)];
    const cells = parts.map((value,column)=>wrap(value,x[column+1]-x[column]-10,8.8));
    const height=10+Math.max(...cells.map(cell=>cell.length))*11;
    if(y+height > bottom) {
      line(left,y,right,y);
      continued(true);
    }
    tableRow(cells,height);
  }
  line(left,y,right,y);
  const amount=money(data.total);
  const verbal=wrap(words(data.total),right-left,9,strong);
  const deadline = data.deadline ? 'Срок оплаты: '+dateText(data.deadline) : '';
  if (y + 83 + verbal.length*12 + (deadline ? 18 : 0) > bottom) continued(false);
  y+=10;
  put(data.type==='invoice'?'Всего к оплате:':'Итого:',right-170,y,10,strong);
  put(amount,right-width(amount,10,strong),y,10,strong);
  y+=15;
  put('Без налога (НДС)',right-width('Без налога (НДС)',9,strong),y,9,strong);
  y+=17;
  put('Всего позиций: '+data.rows.length+', на сумму '+amount+' руб.',left,y);
  y+=13;
  verbal.forEach((value,index)=>put(value,left,y+index*12,9,strong));
  y+=verbal.length*12+5;
  if(deadline) {
    put(deadline,left,y);
    y+=18;
  }
  if(data.type==='act') {
    y+=12;
    line(left,y,right,y);
    y+=9;
    put('Исполнитель',left,y,9,strong);
    put('Заказчик',left+275,y,9,strong);
    y+=15;
    put('____________________ / ____________________',left,y);
    put('____________________ / ____________________',left+275,y);
  }
  if(pages.length>1) pages.forEach((item,index)=>{
    const label=(index+1)+' / '+pages.length;
    item.drawText(label,{x:right-width(label,8),y:17,size:8,font:normal});
  });
  return pdf.save({useObjectStreams:false,objectsPerTick:Infinity});
}
