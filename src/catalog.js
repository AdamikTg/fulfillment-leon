import { clean } from './shared.js';

export const CATALOG_LIMIT=1004;
export const CATALOG_BYTE_LIMIT=2500000;
const fields={name:240,sku:200,unit:60};
const brands=[
  [/bosch|бош|босх/giu,'Bosch'],
  [/de[\s-]*walt|де[\s-]*волт|де[\s-]*уолт|де[\s-]*валт/giu,'DeWalt'],
  [/makita|макита/giu,'Makita'],
  [/metabo|метабо/giu,'Metabo'],
  [/milwaukee|милуоки|милуке/giu,'Milwaukee'],
].map(([brand,spelling])=>[new RegExp('(?<![\\p{L}\\p{N}])(?:'+brand.source+')(?![\\p{L}\\p{N}])',brand.flags),spelling]);

export function normalizeProductName(value) {
  let name=clean(value);
  for(const [brand,spelling] of brands) {
    name=name.replace(brand,spelling);
  }
  return name;
}

export function productErrors(product) {
  const issues=[];
  if(!clean(product.name)) issues.push('укажите название товара');
  for(const [key,max] of Object.entries(fields)) {
    if(String(product[key] ?? '').length>max) issues.push('сократите '+{name:'название',sku:'артикул',unit:'единицу измерения'}[key]+' до '+max+' символов');
  }
  return issues;
}

export function sanitizeProduct(input) {
  if(!input || typeof input!=='object' || Array.isArray(input) ||
    !['name','sku','unit'].every(key=>typeof input[key]==='string') ||
    !Array.isArray(input.extra) || input.extra.length>128) return null;
  const product={name:normalizeProductName(input.name),sku:clean(input.sku),unit:clean(input.unit),extra:[]};
  if(productErrors(product).length) return null;
  for(const field of input.extra) {
    if(!Array.isArray(field) || field.length!==2 || field.some(value=>typeof value!=='string') || !clean(field[0])) return null;
    product.extra.push(field.map(clean));
  }
  return product;
}

// Unknown balances are distinct from an explicitly empty stock.
export function stockAvailabilityRank(value) {
  if(!/^\d{1,12}$/u.test(value??'')) return 1;
  return Number(value)===0?2:0;
}
