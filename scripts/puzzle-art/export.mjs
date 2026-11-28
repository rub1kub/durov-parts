import {createServer} from 'node:http';
import {execFile,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {access,mkdir,mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs,promisify} from 'node:util';
import {bot,designFor,families,finishes,metadata,mounts,palettes,positionOf,serialFile,supply} from './catalog.mjs';

import {inkRoles,inkVector} from './inks.mjs';
import {finishNames,groundNames} from './individual.mjs';

const dir=dirname(fileURLToPath(import.meta.url)),root=resolve(dir,'../..');
const args=parseArgs({options:{out:{type:'string'},only:{type:'string'},chrome:{type:'string'},workers:{type:'string'},archive:{type:'boolean'}}}).values;
const out=resolve(args.out||join(root,'output/nft-concepts/puzzle-collection-individual'));
const numbers=args.only?[...new Set(args.only.split(',').map(Number))].sort((a,b)=>a-b):Array.from({length:supply},(_,i)=>i+1);
numbers.forEach(positionOf);
const lanes=Math.min(numbers.length,Number(args.workers||3));
if(!Number.isInteger(lanes)||lanes<1||lanes>6)throw Error('Use one to six browser workers.');
const sha=data=>createHash('sha256').update(data).digest('hex');
const json=data=>JSON.stringify(data,null,2)+'\n';
const run=promisify(execFile);
// Some macOS installations keep an older, incompatible Python earlier in PATH.
// Resolve a working interpreter before rendering the edition.
async function findPython() {
  const candidates=process.env.PYTHON?[process.env.PYTHON]:[...new Set((process.env.PATH||'').split(delimiter).filter(Boolean).map(bin=>join(bin,'python3')))];
  for(const candidate of candidates){
    try{await run(candidate,['-c','from PIL import Image, ImageFont']);return candidate;}catch{}
  }
  throw Error('Set PYTHON to a working Python interpreter with Pillow installed.');
}
const python=await findPython();
async function present(directory,manifest){
  manifest.layouts=Array.from({length:24},(_,i)=>families[i%6].scenes[Math.floor(i/6)]);
  await writeFile(join(directory,'manifest.json'),json(manifest));
  await writeFile(join(directory,'collection.json'),json({name:'Durov Figurine Puzzle',
    description:'1,000 numbered, interlocking NFT parts of the Durov Figurine Telegram gift. Each part carries one vote. '+bot,
    image:'collection.webp',external_url:'https://t.me/'+bot.slice(1)}));
  const {writeGallery}=await import('./gallery.mjs');await writeGallery(directory,manifest);
  await run(python,[join(dir,'presentation.py'),directory]);
}
async function archive(directory){
  if(!args.archive)return;
  const result=await run(python,[join(dir,'presentation.py'),directory,'--archive-only']);
  console.log(result.stdout.trim());
}
const expected=JSON.parse(await readFile(join(root,'config/release.json'),'utf8'));
if(expected.limit!==supply||'@'+expected.botUsername!==bot)throw Error('Collection identity differs from the release configuration.');

const assets={
  'figurine.png':'assets/original/durov-figurine.png','dm.ttf':'assets/fonts/DMSans-Variable.ttf',
  'plex.ttf':'assets/fonts/puzzle/IBMPlexMono-Medium.ttf','instrument.ttf':'assets/fonts/puzzle/InstrumentSerif-Regular.ttf',
};
const modules=['individual.mjs','inks.mjs','art-layers.mjs','catalog.mjs','geometry.mjs','studio.mjs','compositions.mjs','render-page.mjs'];
const data=new Map(await Promise.all(Object.entries(assets).map(async([key,path])=>[key,await readFile(join(root,path))])));
for(const file of modules)data.set(file,await readFile(join(dir,file)));
const sourceHashes=Object.fromEntries([...data].map(([key,value])=>[assets[key]||'scripts/puzzle-art/'+key,sha(value)]));
const recipe=sha(JSON.stringify(sourceHashes));
const rasterLayers=[['images','imageSha256'],['thumbs','thumbnailSha256'],['backgrounds','backgroundSha256'],['finishes','finishSha256']];
const proofNames=['whole','background','finish','composition'];
const before=await readFile(join(out,'manifest.json'),'utf8').then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e;});
if(before){
  if(before.recipe!==recipe||before.items.map(o=>o.number).join()!==numbers.join())throw Error('A different export already exists at '+out+'. Choose another output directory.');
  for(const item of before.items){
    const files=rasterLayers.map(([folder,key])=>[join(folder,serialFile(item.number)),item[key]]);
    files.push([join('metadata','item-'+(item.number-1)+'.json'),item.metadataSha256]);
    for(const [path,digest] of files)if(sha(await readFile(join(out,path)))!==digest)throw Error('Invalid prior export '+path);
  }
  await present(out,before);await archive(out);
  console.log('Verified existing export of '+numbers.length+' parts at '+out);process.exit(0);
}

const candidates=[args.chrome,process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium','/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'].filter(Boolean);
let chrome;
for(const path of candidates){try{await access(path);chrome=path;break;}catch{}}
if(!chrome)throw Error('Set CHROME_PATH to the Chrome or Chromium executable.');
await mkdir(dirname(out),{recursive:true});
const stage=await mkdtemp(join(dirname(out),'.puzzle-export-'));
for(const folder of [...rasterLayers.map(layer=>layer[0]),'metadata'])await mkdir(join(stage,folder));
const reviewNumbers=[];
for(let layout=0;layout<24;layout++){
  const options=numbers.filter(n=>designFor(n).layout===layout);
  function score(n){
    if(n===417)return -1000;
    const d=designFor(n),{col,row}=positionOf(n);
    const desired=(layout%6+(Math.floor(layout/6)%2))%8;
    return (d.palette===desired?0:8)+Math.abs(col-(12+(layout*5)%17))*.6+Math.abs(row-(6+(layout*7)%13));
  }
  if(options.length)reviewNumbers.push(options.reduce((a,b)=>score(a)<=score(b)?a:b));
}
const remaining=numbers.filter(n=>!reviewNumbers.includes(n)),ordered=[...reviewNumbers,...remaining];
const jobs=Array.from({length:lanes},(_,i)=>ordered.filter((_,idx)=>idx%lanes===i));
const allowed=new Set(numbers),stored=new Map(),proofs=new Map(),done=new Set(),versions=new Set();
let coverage=0,resolveJob,rejectJob;
const finished=new Promise((resolve,reject)=>{resolveJob=resolve;rejectJob=reject;});
const token='/'+randomUUID()+'/';
const page='<!doctype html><meta charset="utf-8"><style>@font-face{font-family:DM;src:url(dm.ttf);font-weight:100 1000}@font-face{font-family:Plex;src:url(plex.ttf)}@font-face{font-family:Instrument;src:url(instrument.ttf)}</style><script type="module" src="render-page.mjs"></script>';

async function body(req,max) {
  const chunks=[];let bytes=0;
  for await(const part of req){bytes+=part.length;if(bytes>max)throw Error('Unexpected render payload size');chunks.push(part);}
  return Buffer.concat(chunks);
}
async function save(number,payload){
  const headerSize=4*rasterLayers.length;
  const lengths=rasterLayers.map((_,i)=>payload.readUInt32BE(4*i));
  const checkBytes=64*64;
  if(lengths.some(size=>size<200)||headerSize+lengths.reduce((sum,v)=>sum+v,0)+proofNames.length*checkBytes!==payload.length)
    throw Error('Incomplete render of Part #'+number);
  const design=designFor(number),meta=json(metadata(number,design)),file=serialFile(number);
  const record={number,...design,metadataSha256:sha(meta)};
  let offset=headerSize;
  const writes=rasterLayers.map(([folder,key],i)=>{
    const bytes=payload.subarray(offset,offset+lengths[i]);offset+=lengths[i];
    if(bytes.toString('ascii',8,12)!=='WEBP')throw Error('Unexpected image codec');
    record[key]=sha(bytes);
    return writeFile(join(stage,folder,file),bytes);
  });
  await Promise.all([...writes,writeFile(join(stage,'metadata','item-'+(number-1)+'.json'),meta)]);
  stored.set(number,record);
  proofs.set(number,proofNames.map((_,i)=>Buffer.from(payload.subarray(offset+i*checkBytes,offset+(i+1)*checkBytes))));
  if(stored.size===reviewNumbers.length||stored.size%100===0)console.log('Rendered '+stored.size+'/'+numbers.length);
}
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(!url.pathname.startsWith(token)){res.writeHead(404).end();return;}
  const path=url.pathname.slice(token.length);
  try{
    if(req.method==='GET'){
      if(path===''){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page);return;}
      if(path==='work'){
        const lane=Number(url.searchParams.get('lane'));if(!jobs[lane])throw Error('Unknown render lane');
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(jobs[lane]));return;
      }
      if(data.has(path)){
        const type=path.endsWith('.mjs')?'text/javascript':path.endsWith('.ttf')?'font/ttf':'image/png';
        res.writeHead(200,{'Content-Type':type}).end(data.get(path));return;
      }
    }else if(req.method==='POST'){
      if(/^result\/\d+$/.test(path)){
        const number=Number(path.slice(7));if(!allowed.has(number)||stored.has(number))throw Error('Unexpected or repeated puzzle number');
        await save(number,await body(req,8*1024*1024));res.writeHead(204).end();return;
      }
      if(path==='done'){
        const lane=Number(url.searchParams.get('lane'));if(!jobs[lane]||jobs[lane].some(n=>!stored.has(n)))throw Error('Incomplete render lane');
        versions.add((await body(req,2000)).toString());coverage+=Number(url.searchParams.get('coverage'));
        done.add(lane);res.writeHead(204).end();if(done.size===lanes)resolveJob();return;
      }
      if(path==='error')throw Error((await body(req,8000)).toString());
    }
    res.writeHead(404).end();
  }catch(e){res.writeHead(500).end(e.message);rejectJob(e);}
});

function downscaleGray(input,width){
  const block=64/width,values=new Uint8Array(width*width);
  for(let y=0;y<width;y++)for(let x=0;x<width;x++){
    let sum=0;
    for(let dy=0;dy<block;dy++)for(let dx=0;dx<block;dx++)sum+=input[(y*block+dy)*64+x*block+dx];
    values[y*width+x]=Math.round(sum/(block*block));
  }
  return values;
}
function nearest(vectors,divisor,factor=1){
  let best=Infinity,pair=null;
  for(let i=0;i<vectors.length;i++){
    const [id,a]=vectors[i];
    for(let j=0;j<i;j++){
      const [other,b]=vectors[j];
      let sum=0;
      for(let k=0;k<a.length && sum<best;k++)sum+=(a[k]-b[k])**2;
      if(sum<best){best=sum;pair=[other,id];}
    }
  }
  return {distance:pair?Number((factor*Math.sqrt(best/divisor)).toFixed(2)):null,pair};
}
function designAudit(){
  const layers={};
  for(const [index,name] of proofNames.entries()){
    const precise=new Set(),coarse=new Set(),small=[];
    for(const n of numbers){
      const bytes=proofs.get(n)[index];
      precise.add(sha(bytes));coarse.add(sha(downscaleGray(bytes,32).map(v=>Math.round(v/16))));
      small.push([n,downscaleGray(bytes,16)]);
    }
    if(coarse.size!==numbers.length)throw Error('Repeated visual drawing on the isolated '+name+' plate');
    layers[name]={grayscale64:precise.size,quantized32:coarse.size,nearestRms16:nearest(small,16*16)};
  }
  const colors=new Set(),swatches=new Set(),vectors=[];
  for(const n of numbers){
    const inks=stored.get(n).colorway,press=inkRoles.map(k=>inks[k]);
    colors.add(press.join('/'));press.forEach(v=>swatches.add(v));vectors.push([n,inkVector(inks)]);
  }
  if(swatches.size!==numbers.length*4)throw Error('Press ink reused across the edition');
  return {fixedExample:417,text:false,palette:'one neutral reference for all designs',geometryCoverageSamples:coverage,
    layers,distinctPalettes:colors.size,distinctPressInks:swatches.size,nearestPaletteOklabRms:nearest(vectors,4,100)};
}

await new Promise(r=>server.listen(0,'127.0.0.1',r));
const profiles=await mkdtemp(join(tmpdir(),'durov-puzzle-chrome-')),children=[];
try {
  const url='http://127.0.0.1:'+server.address().port+token;
  console.log('Rendering '+numbers.length+' parts into '+stage);
  for(let lane=0;lane<lanes;lane++){
    const child=spawn(chrome,['--headless','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking',
      '--disable-background-timer-throttling','--disable-renderer-backgrounding','--force-color-profile=srgb','--disable-dev-shm-usage',
      '--user-data-dir='+join(profiles,String(lane)),url+'?lane='+lane],{stdio:'ignore'});
    child.on('error',rejectJob);child.on('exit',()=>{if(!done.has(lane))rejectJob(Error('Chrome stopped before finishing lane '+lane));});children.push(child);
  }
  await finished;
  const audit=designAudit(),items=numbers.map(n=>stored.get(n));
  const manifest={version:2,edition:'Durov Figurine Puzzle',supply,resolution:2048,thumbnailResolution:256,recipe,sourceHashes,
    renderer:[...versions],families:families.map(f=>f.name),finishes,mounts,finishDrawings:finishNames,backgroundDrawings:groundNames,palettes:palettes.map(p=>p.name),showcase:reviewNumbers,audit,items};
  await present(stage,manifest);
  await rename(stage,out);
  await archive(out);
  console.log('Saved '+out+'; '+audit.layers.whole.quantized32+' distinct images on each independent plate.');
}finally{
  for(const child of children)if(child.exitCode===null)child.kill();
  await Promise.all(children.map(child=>child.exitCode!==null||child.signalCode?Promise.resolve():new Promise(r=>child.once('close',r))));
  await new Promise(r=>server.close(r));
  await rm(profiles,{recursive:true,force:true,maxRetries:3,retryDelay:150});
}
