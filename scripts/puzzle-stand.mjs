const round = n => Math.round(n * 100) / 100;
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

function mix(first, second, weight) {
  const rgb = color => color.slice(1).match(/../g).map(channel => parseInt(channel, 16));
  const a = rgb(first), b = rgb(second);
  return '#' + a.map((value, i) => Math.round(value + (b[i] - value) * weight).toString(16).padStart(2, '0')).join('');
}

// Each side has either a tab or a socket. Both use the same curve, reflected in the edge.
function side(point, sign, down, middle, radius, depth) {
  const at = (across, along) => point(sign * (79 + across), middle + down * along);
  return [
    'L' + at(0, -radius * .78),
    'C' + at(0, -radius * .25) + ' ' + at(depth * .18, -radius * .27) + ' ' + at(depth * .34, -radius * .63),
    'C' + at(depth * .86, -radius * 1.47) + ' ' + at(depth, -radius * .65) + ' ' + at(depth, 0),
    'C' + at(depth, radius * .81) + ' ' + at(depth * .78, radius * 1.35) + ' ' + at(depth * .34, radius * .61),
    'C' + at(depth * .13, radius * .28) + ' ' + at(0, radius * .34) + ' ' + at(0, radius * .81),
  ].join('');
}

export function puzzleStand(id, colors, footing) {
  if (!Array.isArray(footing) || footing.length < 4 || footing.length > 5 ||
      !footing.slice(0, 4).every((n, i) => Number.isInteger(n) && n >= 0 && n <= (i === 1 ? 105 : 100)) ||
      (footing.length === 5 && footing[4] !== 'bust')) {
    throw new Error('Invalid sticker footing for ' + id);
  }
  // Percent of the source sticker canvas: ground centre, ground line, crown, and contact span.
  const [center, ground, crown, span, mount] = footing;
  if (ground <= crown || span < 1) throw new Error('Empty sticker footing for ' + id);
  const floor = 83;
  const size = round(clamp(8000 / (ground - crown), 79, 92));
  const x = round(clamp(50 - center * size / 100, 0, 100 - size));
  const y = round(floor - ground * size / 100);
  const placement = { x, y, size };
  const cx = round((x + center * size / 100) * 2.4);
  const cy = floor * 2.4;
  const scale = clamp(.77 + span * .0037, .88, 1.08);
  const bytes = id.split('-')[1].match(/../g).map(pair => parseInt(pair, 16));
  const tilt = (bytes[0] / 255 - .5) * .085;
  const point = (u, v) => round(cx + scale * (u * (1 + .0018 * v) + v * tilt)) + ',' +
    round(cy + scale * (.60 * v + u * tilt * .46));
  const direction = bytes[1] % 2 ? 1 : -1;
  const path = [
    'M' + point(-69, -37) + 'L' + point(69, -37) + 'Q' + point(79, -37) + ' ' + point(79, -27),
    side(point, 1, 1, bytes[2] / 18 - 8, 10 + bytes[3] / 42, direction * (19 + bytes[0] / 27)),
    'L' + point(79, 25) + 'Q' + point(79, 37) + ' ' + point(67, 37) + 'L' + point(-67, 37),
    'Q' + point(-79, 37) + ' ' + point(-79, 25),
    side(point, -1, -1, bytes[3] / 18 - 8, 11 + bytes[4] / 43, -direction * (18 + bytes[2] / 24)),
    'L' + point(-79, -27) + 'Q' + point(-79, -37) + ' ' + point(-69, -37) + 'Z',
  ].join('');
  const [primary, accent, detail] = colors;
  const tint = mix(primary, accent, .12);
  const deep = mix(primary, detail, .20);
  const dark = mix(deep, '#17212a', .47);
  const lip = round(scale * 3.7);
  const collar = mount === 'bust' ? `<ellipse cx="${round((x + .60 * size) * 2.4)}" cy="${cy}" rx="${round(size * .59)}" ry="3.8" fill="url(#edge)" stroke="url(#rim)" stroke-width=".7"/>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 240 240" width="240" height="240">
<defs>
<path id="cut" d="${path}"/>
<linearGradient id="face" x1="0" y1="0" x2=".88" y2="1" gradientUnits="objectBoundingBox"><stop stop-color="${mix(tint, '#ffffff', .56)}"/><stop offset=".44" stop-color="${mix(tint, '#ffffff', .25)}"/><stop offset="1" stop-color="${mix(primary, accent, .24)}"/></linearGradient>
<linearGradient id="edge"><stop stop-color="${dark}"/><stop offset=".25" stop-color="${mix(deep, '#ffffff', .25)}"/><stop offset=".7" stop-color="${deep}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
<linearGradient id="rim" x2=".5" y2="1"><stop stop-color="#fff" stop-opacity=".9"/><stop offset=".55" stop-color="#fff" stop-opacity=".28"/><stop offset="1" stop-color="#fff" stop-opacity=".6"/></linearGradient>
<radialGradient id="contact"><stop stop-color="${dark}" stop-opacity=".35"/><stop offset="1" stop-color="${dark}" stop-opacity="0"/></radialGradient>
</defs>
<use xlink:href="#cut" transform="translate(0 ${lip})" fill="url(#edge)" stroke="${dark}" stroke-width="1"/>
<use xlink:href="#cut" transform="translate(0 ${round(lip * .5)})" fill="url(#edge)"/>
<use xlink:href="#cut" fill="url(#face)" stroke="url(#rim)" stroke-width="1.2"/>
<ellipse cx="${cx}" cy="${round(cy - 1)}" rx="${round(clamp(span * .75, 25, 60))}" ry="${round(scale * 7.5)}" fill="url(#contact)"/>
${collar}
</svg>`;
  return { placement, svg };
}
