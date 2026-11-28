// TEP-2 non-bounceable, URL-safe display for basechain wallets. The signing payload keeps its own network.
function checksum(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return crc;
}

export function walletAddress(value) {
  if (typeof value !== 'string') return '';
  const bytes = new Uint8Array(36);
  if (/^0:[\da-f]{64}$/i.test(value)) {
    for (let i = 0; i < 32; i++) bytes[i + 2] = parseInt(value.slice(2 + i * 2, 4 + i * 2), 16);
  } else if (/^[\w+/-]{48}$/.test(value)) {
    const decoded = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    for (let i = 0; i < 36; i++) bytes[i] = decoded.charCodeAt(i);
    if (![0x11, 0x51].includes(bytes[0] & 0x7f) || bytes[1] !== 0 ||
        checksum(bytes.subarray(0, 34)) !== ((bytes[34] << 8) | bytes[35])) return '';
  } else return '';
  bytes[0] = 0x51;
  const crc = checksum(bytes.subarray(0, 34));
  bytes[34] = crc >> 8;
  bytes[35] = crc & 255;
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
}
