export const pickupFileBytes = 2_500_000;
export function pickupAmount(value, allowZero = false) {
  if (typeof value !== 'string') return null;
  const number = value.trim().replace(',', '.');
  return /^\d{1,12}(?:\.\d{1,6})?$/.test(number) && (allowZero || Number(number) > 0) ? number : null;
}

export const pickupStatuses = ['Принята','Забрали','Приняли на склад','Работы выполнены','Отгрузили'];
export const pickupQuantity = value => String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '').replace('.', ',');
