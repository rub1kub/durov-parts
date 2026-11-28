import {sequence} from './individual.mjs';

export const inkRoles = ['field','light','accent','core'];
const radians = Math.PI/180;
const lerp = (a,b,t) => a + (b-a)*t;
const clamp = (v,a,b) => Math.max(a,Math.min(b,v));
const linear = v => v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
const srgb = v => v<=.0031308?12.92*v:1.055*v**(1/2.4)-.055;

function rgb(hex) {
  return [1,3,5].map(i=>linear(parseInt(hex.slice(i,i+2),16)/255));
}
export function oklab(hex) {
  const [r,g,b]=rgb(hex);
  const l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b);
  const m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b);
  const s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
  return [.2104542553*l+.793617785*m-.0040720468*s,
    1.9779984951*l-2.428592205*m+.4505937099*s,
    .0259040371*l+.7827717662*m-.808675766*s];
}
function hexInk(L,C,hue) {
  const co=Math.cos(hue*radians),si=Math.sin(hue*radians);
  for(let i=0;i<28;i++,C*=.86){
    const a=C*co,b=C*si;
    const l=(L+.3963377774*a+.2158037573*b)**3;
    const m=(L-.1055613458*a-.0638541728*b)**3;
    const s=(L-.0894841775*a-1.291485548*b)**3;
    const values=[4.0767416621*l-3.3077115913*m+.2309699292*s,
      -1.2684380046*l+2.6097574011*m-.3413193965*s,-.0041960863*l-.7034186147*m+1.707614701*s];
    if(values.every(x=>x>=0&&x<=1))
      return '#'+values.map(x=>Math.round(srgb(x)*255).toString(16).padStart(2,'0')).join('');
  }
  throw Error('Unable to mix sRGB ink');
}
export function contrast(a,b) {
  const luminance=color=>rgb(color).reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
  const x=luminance(a),y=luminance(b);
  return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
}

function candidate(stock,rng) {
  const [L,a,b]=oklab(stock.field),pale=L>.65;
  const fieldHue=Math.atan2(b,a)/radians+lerp(-42,42,rng());
  const accentHues=[23,47,76,109,147,181,213,252,298,340];
  const secondaryHue=fieldHue+lerp(-47,47,rng());
  const accentHue=accentHues[Math.floor(rng()*accentHues.length)]+lerp(-15,15,rng());
  const coreHue=[40,70,99,135,172,239,321][Math.floor(rng()*7)]+lerp(-14,14,rng());
  const baseL=pale?lerp(.81,.94,rng()):lerp(.255,.431,rng());
  const secondL=pale?clamp(baseL-lerp(.07,.19,rng()),.67,.87):clamp(baseL+lerp(.07,.198,rng()),.37,.50);
  return {
    name:stock.name,
    field:hexInk(baseL,pale?lerp(.022,.098,rng()):lerp(.045,.123,rng()),fieldHue),
    light:hexInk(secondL,lerp(.046,.13,rng()),secondaryHue),
    ink:hexInk(pale?.205:.975,.018,pale?fieldHue:coreHue),
    sub:hexInk(pale?.269:.943,.026,pale?fieldHue:coreHue),
    rule:hexInk(pale?.54:.73,.043,secondaryHue),
    accent:hexInk(pale?lerp(.379,.555,rng()):lerp(.695,.86,rng()),lerp(.082,.175,rng()),accentHue),
    plate:hexInk(lerp(.235,.355,rng()),.065,fieldHue),
    core:hexInk(lerp(.815,.945,rng()),lerp(.035,.105,rng()),coreHue),
  };
}
export function inkVector(inks) {return inkRoles.flatMap(role=>oklab(inks[role]));}
function distanceSquared(a,b) {
  let sum=0;
  for(let i=0;i<a.length;i++){const delta=a[i]-b[i];sum+=delta*delta;}
  return sum;
}
export function paletteDistance(first,second) {
  return 100*Math.sqrt(distanceSquared(inkVector(first),inkVector(second))/inkRoles.length);
}

// Choose widely separated four-ink mixtures in perceptual color space. Each visible press ink
// is assigned once across the entire edition, including candidates in other paper families.
export function buildInkBook(stocks,stockIndices) {
  const candidates=[];
  for(const [group,stock] of stocks.entries()){
    const rng=sequence(group,0x709a3df5);
    for(let i=0;i<760;i++){
      const inks=candidate(stock,rng);
      if(contrast(inks.sub,inks.light)<4.5||contrast(inks.ink,inks.field)<5)continue;
      const swatches=inkRoles.map(role=>inks[role]);
      if(new Set(swatches).size!==swatches.length)continue;
      candidates.push({group,inks,swatches,vector:inkVector(inks),distance:Infinity,available:true});
    }
  }
  const book=Array(stockIndices.length),used=new Set();
  const anchor=416;
  for(let step=0;step<stockIndices.length;step++){
    const index=(anchor+613*step)%stockIndices.length,group=stockIndices[index];
    let chosen;
    if(step===0){
      const inks=stocks[group];
      chosen={inks,swatches:inkRoles.map(role=>inks[role]),vector:inkVector(inks)};
    }else{
      for(const v of candidates)if(v.available&&v.group===group&&(!chosen||v.distance>chosen.distance))chosen=v;
    }
    if(!chosen)throw Error('Insufficient distinct print inks for the edition');
    book[index]=chosen.inks;
    chosen.swatches.forEach(hex=>used.add(hex));
    for(const v of candidates){
      if(!v.available)continue;
      if(v.swatches.some(hex=>used.has(hex)))v.available=false;
      else v.distance=Math.min(v.distance,distanceSquared(chosen.vector,v.vector));
    }
  }
  return book;
}
