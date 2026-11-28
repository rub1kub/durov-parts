import {copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {families} from './catalog.mjs';
import {inkRoles} from './inks.mjs';

export async function writeGallery(directory,manifest){
  const template=await readFile(new URL('./gallery.html',import.meta.url),'utf8');
  const info={
    families:families.map(f=>f.ru),scenes:Array.from({length:24},(_,i)=>families[i%6].scenes[Math.floor(i/6)]),
    finishes:['Гильоше','Веерная насечка','Шевронное маркетри','Плетёные ленты','Контурная гравировка',
      'Перегородчатая эмаль','Гранёная инкрустация','Резная лента'],
    grounds:['Арки','Складки бумаги','Орбитальный рельеф','Ступенчатое окно','Волны','Грани','Радиальный веер','Фигурная рамка'],
    showcase:manifest.showcase,
    items:manifest.items.map(d=>[d.number,d.layout,d.finishArt.kind,d.backgroundArt.kind,inkRoles.map(role=>d.colorway[role])]),
  };
  const payload=JSON.stringify(info).replaceAll('<','\\u003c');
  await writeFile(join(directory,'index.html'),template.replace('/*CATALOG_DATA*/',payload));
  const fontDir=fileURLToPath(new URL('../../assets/fonts/',import.meta.url));
  await mkdir(join(directory,'fonts'),{recursive:true});
  await Promise.all(['DMSans-Variable.ttf','DMSans-OFL.txt'].map(file=>copyFile(join(fontDir,file),join(directory,'fonts',file))));
}
