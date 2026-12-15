export const pickupFileBytes = 2_500_000;
export function pickupAmount(value) {
  if (typeof value !== 'string') return null;
  const number = value.trim().replace(',', '.');
  return /^\d{1,12}(?:\.\d{1,6})?$/.test(number) && Number(number) > 0 ? number : null;
}
