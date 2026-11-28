export function priceNanoFromInput(price) {
  if (typeof price!=='string' || !/^(0|[1-9]\d{0,14})(?:[.,]\d{1,2})?$/.test(price)) return null;
  const [whole,fraction='']=price.replace(',','.').split('.');
  return BigInt(whole)*1000000000n+BigInt(fraction.padEnd(9,'0'));
}
