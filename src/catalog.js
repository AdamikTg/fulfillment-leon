import { clean } from './shared.js';

export const CATALOG_LIMIT=1004;
export const CATALOG_BYTE_LIMIT=2500000;
const fields={name:240,sku:200,unit:60};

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
  const product={name:clean(input.name),sku:clean(input.sku),unit:clean(input.unit),extra:[]};
  if(productErrors(product).length) return null;
  for(const field of input.extra) {
    if(!Array.isArray(field) || field.length!==2 || field.some(value=>typeof value!=='string') || !clean(field[0])) return null;
    product.extra.push(field.map(clean));
  }
  return product;
}
