export const pickupFileBytes = 2_500_000;
export function pickupAmount(value, allowZero = false) {
  if (typeof value !== 'string') return null;
  const number = value.trim().replace(',', '.');
  return /^\d{1,12}(?:\.\d{1,6})?$/.test(number) && (allowZero || Number(number) > 0) ? number : null;
}

export const pickupStatuses = ['Принята','Забрали','Приняли на склад','Приняли на склад','Отгрузили'];
export const pickupQuantity = value => String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '').replace('.', ',');

// Stage 3 is a retired storage value. Don't renumber existing rows and callbacks.
export const pickupStages = [0,1,2,4];
export const pickupDisplayStage = value => Number(value)===3 ? 2 : Number(value);
export const pickupNextStage = value => ({0:1,1:2,2:4})[pickupDisplayStage(value)];
