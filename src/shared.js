export const MAX_ROWS = 500;
export const TYPES = { invoice: 'Счёт на оплату', act: 'Акт выполненных работ' };
export const columns = [
  { key: 'name', label: 'Наименование', placeholder: 'Наименование товара или услуги' },
  { key: 'qty', label: 'Количество', placeholder: '0' },
  { key: 'unit', label: 'Ед. изм.', placeholder: '' },
  { key: 'price', label: 'Цена, ₽', placeholder: '0,00' },
];
export const DEFAULT_UNIT = 'шт.';
export const emptyRow = () => ({ name: '', qty: '', unit: DEFAULT_UNIT, price: '' });
export const clean = value => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
export const hasPosition = row => columns.some(({key})=>{
  const value=clean(row?.[key]);
  return value && (key!=='unit' || value!==DEFAULT_UNIT);
});

function decimal(value) {
  const match = clean(value).match(/^(\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,](\d{1,6}))?$/u);
  if (!match) return null;
  const whole = match[1].replace(/\s/gu, '');
  if (whole.length > 10) return null;
  const fraction = match[2] || '';
  const count = BigInt(whole + fraction);
  return { count, scale: 10n ** BigInt(fraction.length), label: BigInt(whole) + (fraction ? ',' + fraction : '') };
}

function rounded(value, scale) {
  return (value * 200n + scale) / (scale * 2n);
}

export function inspectRows(input) {
  const rows = [];
  const errors = {};
  let total = 0n;
  input.forEach((source, index) => {
    const row = Object.fromEntries(columns.map(({ key }) => [key, clean(source?.[key])]));
    if (!hasPosition(row)) return;
    const qty = decimal(row.qty);
    const price = decimal(row.price);
    const issues = {};
    if (!row.name) issues.name = 'Введите наименование';
    else if (row.name.length > 240) issues.name = 'До 240 символов';
    if (!qty || qty.count === 0n) issues.qty = row.qty ? 'Укажите число больше нуля' : 'Введите количество';
    if (!row.unit) issues.unit = 'Укажите единицу';
    else if (row.unit.length > 18) issues.unit = 'До 18 символов';
    if (!price) issues.price = row.price ? 'Введите цену числом' : 'Введите цену';
    if (Object.keys(issues).length) {
      errors[index] = issues;
      return;
    }
    const cents = rounded(price.count * qty.count, price.scale * qty.scale);
    if (cents > 99999999999999n || total + cents > 99999999999999n) {
      errors[index] = { price: 'Сумма превышает 999 999 999 999,99 ₽' };
      return;
    }
    total += cents;
    rows.push({ ...row, index, qty: qty.label, price: price.label, cents });
  });
  return { rows, errors, total };
}

export function money(cents) {
  const amount = BigInt(cents);
  const whole = String(amount / 100n).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
  return whole + ',' + String(amount % 100n).padStart(2, '0');
}

export function priceText(value) {
  const [whole, fraction = ''] = value.split(',');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f') + ',' + fraction.padEnd(2, '0');
}

export function dateText(value) {
  return value.split('-').reverse().join('.');
}

const headerNames = [
  ['наименование', 'наименование услуги', 'наименование товара', 'товары работы услуги', 'наименование работ', 'наименование позиции', 'товар', 'услуга', 'позиция', 'название', 'item', 'name'],
  ['количество', 'кол во', 'колво', 'кол', 'qty', 'quantity'],
  ['ед изм', 'ед', 'единица измерения', 'единица', 'единицы измерения', 'unit'],
  ['цена', 'цена руб', 'цена за единицу', 'цена за ед', 'цена за ед руб', 'цена за единицу руб', 'тариф', 'price'],
];
const normalize = value => clean(value).toLowerCase().replace(/ё/g, 'е').replace(/[^а-яa-z0-9]+/g, ' ').trim();
const sameRow = (a,b) => a.length===b.length && a.every((value,index)=>value===b[index]);

function splitDelimited(text, separator) {
  const grid=[];
  let row=[],value='',quoted=false;
  for(let index=0;index<text.length;index++) {
    const char=text[index];
    if(quoted) {
      if(char==='"' && text[index+1]==='"') {
        value+='"';
        index++;
      } else if(char==='"') quoted=false;
      else value+=char;
    } else if(char==='"' && !value.trim()) {
      value='';
      quoted=true;
    } else if(char===separator || char==='\n' || char==='\r') {
      row.push(value);
      value='';
      if(char!==separator) {
        grid.push(row);
        row=[];
        if(char==='\r' && text[index+1]==='\n') index++;
      }
    } else value+=char;
  }
  grid.push([...row,value]);
  const first=grid.findIndex(row=>row.some(cell=>clean(cell)));
  return {grid,first,quoted,separator};
}

function restoreCommaDecimals(values,width,qty,unit,price) {
  const candidates=[];
  for(const mergeQty of [false,true]) {
    for(const mergePrice of [false,true]) {
      if(values.length-width!==Number(mergeQty)+Number(mergePrice)) continue;
      const row=[];
      let offset=0;
      for(let index=0;index<width;index++) {
        const value=values[offset++];
        if((index===qty && mergeQty) || (index===price && mergePrice)) {
          const fraction=values[offset++].trim();
          row.push(/^\d{1,6}$/.test(fraction)?value.trim()+','+fraction:null);
        } else row.push(value);
      }
      if(row.includes(null) || !decimal(row[qty]) || !decimal(row[price]) ||
        !clean(row[unit]) || decimal(row[unit])) continue;
      candidates.push(row);
    }
  }
  return candidates.length===1 ? candidates[0] : null;
}

export function parsePaste(text) {
  const variants=['\t',';',','].map(separator=>splitDelimited(text.replace(/^\ufeff/,''),separator));
  const firstRow=variant=>variant.grid[variant.first] || [];
  const withHeader=variant=>headerNames.every(names=>firstRow(variant).some(value=>names.includes(normalize(value))));
  const selected=variants.find(withHeader)
    || variants.find(variant=>firstRow(variant).length>=columns.length)
    || variants.find(variant=>variant.grid.some(row=>row.length>1 && row.some(value=>clean(value))))
    || variants[0];
  const {grid,first,quoted,separator}=selected;
  if(quoted) throw Error('Закройте кавычки в ячейке или скопируйте таблицу заново.');
  if(separator===',') {
    const header=withHeader(selected);
    const headerRow=firstRow(selected).map(normalize);
    const [qty,unit,price]=header ? headerNames.slice(1).map(names=>headerRow.findIndex(value=>names.includes(value))) : [1,2,3];
    const width=header ? headerRow.length : columns.length;
    for(let index=first+(header?1:0);index<grid.length;index++) {
      const row=grid[index];
      if(row.length<=width) continue;
      const fixed=restoreCommaDecimals(row,width,qty,unit,price);
      if(!fixed) throw Error('Строка '+(index+1)+': возьмите значения с запятыми в кавычки или используйте точку с запятой.');
      grid[index]=fixed;
    }
  }
  return parseGrid(grid,'Скопируйте строки из таблицы.');
}

export function parseGrid(grid,emptyMessage='На листе нет позиций.') {
  const cells=grid.map((values,index)=>({values,index:index+1})).filter(row=>row.values.some(value=>clean(value)));
  if(!cells.length) throw Error(emptyMessage);
  const headers=cells[0].values.map(normalize);
  const mapping=headers.map(value=>headerNames.findIndex(names=>names.includes(value)));
  const header=mapping.some(index=>index!==-1);
  let positions=[0,1,2,3];
  if(header) {
    positions=columns.map((_,index)=>mapping.indexOf(index));
    const missing=columns.filter((_,index)=>positions[index]<0);
    if(missing.length) throw Error('В заголовках не хватает столбцов: '+missing.map(column=>column.label).join(', ')+'.');
    if(mapping.some((index,i)=>index>=0 && mapping.indexOf(index)!==i)) throw Error('В заголовках есть дубли столбцов.');
    cells.shift();
  }
  const hasPositionalColumns=cells.some(row=>row.values.length>=2 && row.values.length<=columns.length);
  const rows=[];
  for(const {values,index} of cells) {
    if(header && sameRow(values.map(normalize),headers)) continue;
    if(!header && (!hasPositionalColumns || values.length>columns.length)) {
      throw Error('Строка '+index+': нужны четыре столбца — «Наименование», «Количество», «Ед. изм.» и «Цена».');
    }
    if(!header && decimal(values[2]) && !decimal(values[1])) {
      throw Error('Строка '+index+': проверьте порядок количества и единицы измерения или вставьте узнаваемые заголовки.');
    }
    rows.push(Object.fromEntries(columns.map(({key},column)=>[key,String(values[positions[column]] ?? '')])));
  }
  if(!rows.length) throw Error('Под заголовками нет позиций.');
  return rows;
}
