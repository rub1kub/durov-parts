import {bot, designFor, giftLine, supply} from './catalog.mjs';
import {outline, verifyGeometry} from './geometry.mjs';
import {Studio} from './studio.mjs';
import {draw} from './compositions.mjs';
import {finishSwatch,groundSwatch,proofInks} from './art-layers.mjs';

const lane=new URL(location.href).searchParams.get('lane');
let activeNumber;

function canvas(width,height=width,read=false) {
  const out=document.createElement('canvas');
  out.width=width;out.height=height;
  out.getContext('2d',{alpha:false,willReadFrequently:read});
  return out;
}

function encode(source,quality) {
  return new Promise((resolve,reject)=>source.toBlob(blob=>blob?resolve(blob):reject(Error('WebP encoding failed')),'image/webp',quality));
}

function downsample(source,to) {
  const c=to.getContext('2d');c.imageSmoothingEnabled=true;c.imageSmoothingQuality='high';
  c.drawImage(source,0,0,to.width,to.height);
}

function grayscale(source,tiny){
  downsample(source,tiny);
  const rgba=tiny.getContext('2d').getImageData(0,0,64,64).data;
  const gray=new Uint8Array(64*64);
  for(let i=0;i<gray.length;i++)gray[i]=Math.round(.2126*rgba[4*i]+.7152*rgba[4*i+1]+.0722*rgba[4*i+2]);
  return gray;
}

async function main() {
  const job=await (await fetch('work?lane='+lane)).json();
  const gift=new Image();gift.src='figurine.png';
  await Promise.all([gift.decode(),...['500 44px DM','740 44px DM','400 40px Instrument','400 18px Plex'].map(f=>document.fonts.load(f))]);
  const studio=new Studio(gift),art=canvas(2048),thumb=canvas(256),proof=canvas(450),tiny=canvas(64,64,true);
  const background=canvas(512,360),finish=canvas(512),paperProof=canvas(320,225),finishProof=canvas(320);
  const coverage=Number(lane)===0?verifyGeometry():0;
  if(coverage){
    for(let n=1;n<=supply;n++){
      try{studio.portraitPose(outline(n));}
      catch(error){throw Error('Portrait placement on Part #'+n+' failed: '+error.message);}
    }
  }
  for(const n of job){
    activeNumber=n;
    const design=designFor(n);
    draw(art,studio,n,design);
    if(!studio.primaryPieces || !studio.mapsDrawn || ![bot,giftLine,'Part #'+n].every(v=>studio.visibleLabels.has(v)))
      throw Error('Serial, gift, locator or bot identity missing');
    downsample(art,thumb);
    groundSwatch(background,design);finishSwatch(finish,design,n);
    const images=await Promise.all([encode(art,.91),encode(thumb,.88),encode(background,.92),encode(finish,.93)]);
    // A common puzzle shape, common grayscale inks and zero labels isolate the drawing in each pass.
    draw(proof,studio,417,design,'whole');const whole=grayscale(proof,tiny);
    groundSwatch(paperProof,design,proofInks);finishSwatch(finishProof,design,417,proofInks);
    draw(proof,studio,417,design,'composition');
    const checks=[whole,grayscale(paperProof,tiny),grayscale(finishProof,tiny),grayscale(proof,tiny)];
    const header=new ArrayBuffer(4*images.length),view=new DataView(header);
    images.forEach((img,i)=>view.setUint32(4*i,img.size));
    const saved=await fetch('result/'+n,{method:'POST',body:new Blob([header,...images,...checks])});
    if(!saved.ok)throw Error(await saved.text());
  }
  await fetch('done?lane='+lane+'&coverage='+coverage,{method:'POST',body:navigator.userAgent});
}

main().catch(error=>fetch('error',{method:'POST',body:'Part '+(activeNumber||'setup')+' — '+error.stack}));
