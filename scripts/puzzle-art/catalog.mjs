import {buildInkBook,inkRoles} from './inks.mjs';
import {compositionLabel,finishLabel,groundLabel,individualDrawing} from './individual.mjs';

export const columns = 40;
export const rows = 25;
export const supply = columns * rows;
export const bot = '@durovparts_app';
export const giftLine = '1 of 1,000 equal parts of the Durov Figurine Telegram gift.';

// Every row extends one composition from the approved six-card study.
export const families = [
  {name: 'The Missing Piece', ru: 'Деталь и её место', scenes: [
    ['The Missing Piece', 'Деталь и её место'], ['Pull Tab', 'Выдвижная вкладка'],
    ['Field Envelope', 'Полевой конверт'], ['Survey Window', 'Смотровое окно']]},
  {name: 'Enamel Edition', ru: 'Эмалевый пазл', scenes: [
    ['Enamel Edition', 'Эмалевый пазл'], ['Medal Case', 'Футляр медали'],
    ['Perforated Mount', 'Почтовый блок'], ['Display Plinth', 'Подиум']]},
  {name: 'Snap Fit', ru: 'Стыковка', scenes: [
    ['Snap Fit', 'Стыковка'], ['Vertical Joint', 'Вертикальный стык'],
    ['Corner Joint', 'Угловой стык'], ['Cross Joint', 'Крестовина']]},
  {name: 'Cutting Plan', ru: 'Схема раскроя', scenes: [
    ['Cutting Plan', 'Схема раскроя'], ['Section Strip', 'Полоса раскроя'],
    ['Exploded Die', 'Послойный штамп'], ['Alignment Gauge', 'Калибр детали']]},
  {name: 'Two Sides', ru: 'Две стороны', scenes: [
    ['Two Sides', 'Две стороны'], ['Hinged Diptych', 'Диптих на петлях'],
    ['Slide Sleeve', 'Выдвижной чехол'], ['Turnaround', 'Разворот детали']]},
  {name: 'Full Picture', ru: 'Целая фигурка', scenes: [
    ['Full Picture', 'Из целой фигурки'], ['Foldout Map', 'Складная карта'],
    ['Gallery Mat', 'Паспарту'], ['Inspection Lens', 'Под лупой']]},
];

export const finishes = ['Satin', 'Engraved', 'Halftone', 'Inlaid', 'Linen', 'Foil', 'Lithograph'];
export const mounts = ['Open Field', 'Inset Frame', 'Circular Mount', 'Split Field', 'Cabinet', 'Diagonal Mount'];

// Light and dark paper stocks from the approved sheet. Foreground and edge colors are paired.
export const palettes = [
  {name:'Pine', field:'#143f36', light:'#32624f', ink:'#faf0d4', sub:'#e3ead5', rule:'#95ad94', accent:'#e6bb76', plate:'#234a3a', core:'#f7e4b3', grid:'#779a85'},
  {name:'Mulberry', field:'#3b202d', light:'#77434e', ink:'#ffefd1', sub:'#f4dece', rule:'#b3898c', accent:'#f2bf71', plate:'#633039', core:'#f5dfb8', grid:'#b17c86'},
  {name:'Midnight', field:'#1b2b47', light:'#394b6a', ink:'#fff2ce', sub:'#e2ebdf', rule:'#98a8b7', accent:'#e6cc78', plate:'#243954', core:'#efe6b2', grid:'#7892a5'},
  {name:'Prussian Blue', field:'#193f71', light:'#326397', ink:'#f6f2d8', sub:'#e4eee2', rule:'#9bb8c6', accent:'#e7d67f', plate:'#194268', core:'#e8ecc1', grid:'#89b1c4'},
  {name:'Apricot', field:'#ecdbb9', light:'#df9e73', ink:'#27382d', sub:'#354637', rule:'#8f947a', accent:'#8c3b27', plate:'#374c3a', core:'#faf0cd', grid:'#b88263'},
  {name:'Bone', field:'#efede2', light:'#d9d8be', ink:'#21392c', sub:'#394c3b', rule:'#9daa92', accent:'#a53d27', plate:'#3d503b', core:'#faf0d0', grid:'#acb49a'},
  {name:'Oxide', field:'#773c34', light:'#a85740', ink:'#fff2d5', sub:'#f6e2c7', rule:'#c9a18a', accent:'#edcc83', plate:'#5f372d', core:'#fae3b0', grid:'#c9997c'},
  {name:'Petrol', field:'#104354', light:'#326777', ink:'#f9efd1', sub:'#e3ecdf', rule:'#99b5ad', accent:'#f6bd78', plate:'#24545a', core:'#f5e8bd', grid:'#82adab'},
];

export function positionOf(number) {
  if (!Number.isInteger(number) || number < 1 || number > supply) throw new RangeError('Invalid puzzle number');
  return {col:(number - 1) % columns, row:Math.floor((number - 1) / columns)};
}

function baseDesign(number) {
  positionOf(number);
  const capacity = families.length * 4 * finishes.length * mounts.length;
  // 397 is coprime to 1008. No serial repeats a composition, finish and mount.
  // Keep the approved full-picture interpretation as the anchor at Part #417.
  const cell = (((number - 417) * 397 + 5) % capacity + capacity) % capacity;
  const layout = cell % 24;
  const family = layout % 6;
  const variant = Math.floor(layout / 6);
  const finish = Math.floor(cell / 24) % finishes.length;
  const mount = Math.floor(cell / (24 * finishes.length));
  const palette = (family + 3 * finish + 5 * mount + variant) % palettes.length;
  return {layout, family, variant, finish, mount, palette};
}

const edition = Array.from({length:supply},(_,i)=>baseDesign(i+1));
let drawings;
export function designFor(number) {
  positionOf(number);
  if(!drawings){
    const inks=buildInkBook(palettes,edition.map(d=>d.palette));
    drawings=edition.map((base,i)=>({...base,...individualDrawing(i+1),colorway:inks[i]}));
  }
  return drawings[number-1];
}

export function scene(design) {
  return families[design.family].scenes[design.variant];
}

export const serialFile = number => 'part-' + String(number).padStart(4, '0') + '.webp';

export function metadata(number, design) {
  const {col, row} = positionOf(number);
  const {finishArt,backgroundArt,arrangement,colorway}=design;
  const attributes = [
    ['Puzzle number', number], ['Puzzle row',row+1], ['Puzzle column',col+1], ['Total parts',supply],
    ['Votes per part',1], ['Art direction',scene(design)[0]],
    ['Composition',compositionLabel(scene(design)[0],arrangement)], ['Finish',finishLabel(finishArt)],
    ['Background',groundLabel(backgroundArt)], ['Palette',inkRoles.map(role=>colorway[role]).join(' / ')],
    ['Edge finish',finishes[design.finish]], ['Paper stock',palettes[design.palette].name],
  ];
  return {
    name: 'Part #' + number + ' · Durov Figurine Puzzle',
    description: giftLine + ' Each part carries one vote on what happens to the gift. ' + bot,
    image: '../images/' + serialFile(number), external_url: 'https://t.me/' + bot.slice(1),
    artwork:{background:'../backgrounds/'+serialFile(number),finish:'../finishes/'+serialFile(number),
      inks:Object.fromEntries(inkRoles.map(role=>[role,colorway[role]])),arrangement,backgroundArt,finishArt},
    attributes: attributes.map(([trait_type, value]) => ({trait_type, value})),
  };
}
