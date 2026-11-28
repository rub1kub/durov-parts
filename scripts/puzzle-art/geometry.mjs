import {columns, rows, positionOf} from './catalog.mjs';

const outlines = new Map();
const mirrors = new WeakMap();
const labelPositions = new WeakMap();
const probe = new OffscreenCanvas(1,1).getContext('2d');
const largePaths = new WeakMap();
const anchorEdges = new Set(['h/16/10','v/17/10','h/16/11','v/16/10']);

export function noise(x,y,seed) {
  let v = Math.imul(x+71,1597334677) ^ Math.imul(y+119,3812015801) ^ Math.imul(seed+33,3266489917);
  v = Math.imul(v ^ (v >>> 15),2246822519);
  return ((v ^ (v >>> 13)) >>> 0) / 4294967296;
}

// Generate each shared seam in world coordinates. Both pieces traverse exactly the same curves.
function seam(axis,x,y) {
  const horizontal = axis === 'h';
  const point = (t,n) => horizontal ? [x+t,y+n] : [x-n,y+t];
  const border = horizontal ? y===0 || y===rows : x===0 || x===columns;
  const segments = [];
  let last = point(0,0);
  function append(points) {
    segments.push([last,...points]);
    last = points.at(-1);
  }
  if (!border) {
    const seed = horizontal ? 13 : 27;
    const sign = anchorEdges.has([axis,x,y].join('/')) || noise(x,y,seed)<=.5 ? -1 : 1;
    const center = .46 + noise(x,y,seed+1)*.08;
    const height = sign * (.9 + .18*noise(x,y,seed+2));
    const p = (t,n) => point(center+t, n*height);
    append([p(-.114,0)]);
    append([p(-.027,0),p(-.058,.047),p(-.111,.098)]);
    append([p(-.205,.217),p(-.100,.289),p(0,.289)]);
    append([p(.103,.289),p(.202,.217),p(.111,.098)]);
    append([p(.056,.044),p(.031,0),p(.114,0)]);
  }
  append([point(1,0)]);
  return segments;
}

export function outline(number, reverseFace=false) {
  const {col,row} = positionOf(number);
  if (!outlines.has(number)) {
    const path = new Path2D();
    path.moveTo(0,0);
    for (const [axis,x,y,back] of [['h',col,row,false],['v',col+1,row,false],['h',col,row+1,true],['v',col,row,true]]) {
      const segments = seam(axis,x,y);
      if (back) segments.reverse();
      for (const raw of segments) {
        const forward = back ? [...raw].reverse() : raw;
        const points = forward.slice(1).flatMap(([a,b])=>[a-col,b-row]);
        if (forward.length===2) path.lineTo(...points);
        else path.bezierCurveTo(...points);
      }
    }
    path.closePath();
    outlines.set(number,path);
  }
  const front = outlines.get(number);
  if (!reverseFace) return front;
  if (!mirrors.has(front)) {
    const back = new Path2D();
    back.addPath(front,new DOMMatrix([-1,0,0,1,1,0]));
    mirrors.set(front,back);
  }
  return mirrors.get(front);
}

export function contains(path,x,y) {
  if (!largePaths.has(path)) {
    const large = new Path2D();
    large.addPath(path, new DOMMatrix().scale(4096));
    largePaths.set(path,large);
  }
  return probe.isPointInPath(largePaths.get(path),x*4096,y*4096);
}

function containsPlaque(path,x,y,w,h) {
  const left=x-.9, top=y-.9, right=x+w+.9, bottom=y+h+.9;
  if (left<0 || top<0 || right>100 || bottom>100) return false;
  for (let i=0;i<=20;i++) {
    const px=left+(right-left)*i/20, py=top+(bottom-top)*i/20;
    if (!contains(path,px/100,top/100) || !contains(path,px/100,bottom/100) ||
        !contains(path,left/100,py/100) || !contains(path,right/100,py/100)) return false;
  }
  return true;
}

export function plaque(path,small=false,portrait=false) {
  let cached=labelPositions.get(path);
  if (!cached) { cached=new Map();labelPositions.set(path,cached); }
  const key=portrait?'portrait':small?'small':'fragment';
  if (cached.has(key)) return cached.get(key);
  const heights=portrait?[76,71,66,62,79,57,52,46,39,33,27]:[51,46,56,39,62,33,67,27,71,20,76,14,81];
  const widths=small?[44,39,34,30]:[57,51,44,38,34,30];
  const candidates=portrait?heights.flatMap(y=>widths.map(w=>[w,y])):widths.flatMap(w=>heights.map(y=>[w,y]));
  const h=small?12:15;
  for (const [w,y] of candidates) {
      for (const offset of [0,3,-3,6,-6,9,-9,12,-12,16,-16,20,-20]) {
        const x=(100-w)/2+offset;
        if (containsPlaque(path,x,y,w,h)) {
          const box={x,y,w,h};
          cached.set(key,box);
          return box;
        }
      }
  }
  throw new Error('The serial plaque does not fit the piece.');
}

export function gridWindow(number,w,h) {
  const {col,row}=positionOf(number);
  const x=Math.max(0,Math.min(columns-w,col-Math.floor(w/2)));
  const y=Math.max(0,Math.min(rows-h,row-Math.floor(h/2)));
  const cells=[];
  for(let j=0;j<h;j++) for(let i=0;i<w;i++) cells.push({i,j,number:1+x+i+(y+j)*columns});
  return cells;
}

export function verifyGeometry() {
  let samples=0;
  for (let y=0;y<rows;y++) for(let x=0;x<columns;x++) {
    const number=1+x+y*columns;
    for(const reversed of [false,true]) {
      try {plaque(outline(number,reversed));}
      catch(error){throw new Error('Serial #'+number+' does not fit '+(reversed?'reverse':'front')+' outline',{cause:error});}
    }
    for(let i=0;i<5;i++) {
      const x0=x+noise(x,y,190+i), y0=y+noise(x,y,230+i);
      let count=0;
      for(let ry=Math.max(y-1,0);ry<=Math.min(y+1,rows-1);ry++) {
        for(let cx=Math.max(x-1,0);cx<=Math.min(x+1,columns-1);cx++)
          if(contains(outline(1+cx+ry*columns), x0-cx, y0-ry)) count++;
      }
      if(count!==1)throw new Error('Overlapping or missing puzzle piece at '+x0+', '+y0);
      samples++;
    }
  }
  return samples;
}
