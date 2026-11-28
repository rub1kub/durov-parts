import {bot, columns, rows, giftLine, positionOf, scene} from './catalog.mjs';
import {contains, outline, plaque} from './geometry.mjs';
import {paintGround,paintFinish,proofInks} from './art-layers.mjs';

export function line(c,points,color,width=1,dash=[]) {
  c.save();c.strokeStyle=color;c.lineWidth=width;c.setLineDash(dash);c.beginPath();
  for(const [i,p] of points.entries()) i===0 ? c.moveTo(...p) : c.lineTo(...p);
  c.stroke();c.restore();
}
export function box(c,x,y,w,h,color) {c.fillStyle=color;c.fillRect(x,y,w,h);}
export function frame(c,x,y,w,h,color,width=1) {c.strokeStyle=color;c.lineWidth=width;c.strokeRect(x,y,w,h);}
export function disk(c,x,y,r,fill,stroke=null,width=1) {
  c.beginPath();c.arc(x,y,r,0,2*Math.PI);
  if(fill){c.fillStyle=fill;c.fill();}if(stroke){c.strokeStyle=stroke;c.lineWidth=width;c.stroke();}
}
export function polygon(c,points,fill) {
  c.beginPath();points.forEach((p,i)=>i===0?c.moveTo(...p):c.lineTo(...p));c.closePath();c.fillStyle=fill;c.fill();
}
function gradient(c,x,y,xx,yy,colors) {
  const g=c.createLinearGradient(x,y,xx,yy);
  colors.forEach((col,i)=>g.addColorStop(i/(colors.length-1),col));
  return g;
}

function drawMaster(c,source) {
  c.save();c.beginPath();c.rect(0,0,columns,rows);c.clip();
  box(c,0,0,40,25,'#dfdfc8');
  polygon(c,[[0,0],[14,0],[0,16]],'#c5d4bd');
  disk(c,25,12,11,'#ecd69c');
  polygon(c,[[19,25],[40,12.4],[40,25]],'#a5bba8');
  // Fine engraving gives pieces from the paper background a visible section of the same drawing.
  for(let i=-6;i<35;i++) {
    c.beginPath();c.moveTo(-1,i*.82);c.bezierCurveTo(10,i*.82-3.2,21,i*.82+3.1,41,i*.82-1);
    c.strokeStyle='rgba(66,89,70,.17)';c.lineWidth=.031;c.stroke();
  }
  for(let i=0;i<9;i++){
    c.beginPath();c.arc(27,10,11.6+i*.46,-1.75,.97);c.lineWidth=.038;c.strokeStyle='#8f9f88';c.stroke();
  }
  c.drawImage(source,7.32421875,3.129638671875,21.75,21.75);
  c.restore();
}

export class Studio {
  constructor(source) {
    this.source=source;
    this.portraits=new WeakMap();
    // Use the opaque outline of the real figure to fit its head and feet between the tabs.
    const mask=new OffscreenCanvas(64,64).getContext('2d',{willReadFrequently:true});
    mask.drawImage(source,0,0,64,64);
    const alpha=mask.getImageData(0,0,64,64).data;
    this.contour=[];
    for(let y=0;y<64;y++){
      let left=64,right=-1;
      for(let x=0;x<64;x++)if(alpha[(y*64+x)*4+3]>48){left=Math.min(left,x);right=x;}
      if(right>=left)this.contour.push([left/64,(right+1)/64,y/64,(y+1)/64]);
    }
    this.master=new OffscreenCanvas(1440,900);
    const c=this.master.getContext('2d');
    c.scale(36,36);drawMaster(c,source);c.lineWidth=.034;c.strokeStyle='rgba(42,58,42,.32)';
    for(let n=1;n<=columns*rows;n++){
      const {col,row}=positionOf(n);c.save();c.translate(col,row);c.stroke(outline(n));c.restore();
    }
  }

  start(canvas,n,d,proof=false) {
    this.c=canvas.getContext('2d',{alpha:false});this.number=n;this.design=d;this.proof=proof;
    this.visibleLabels=new Set();this.mapsDrawn=0;this.primaryPieces=0;
    this.p=proof?proofInks:d.colorway;
    const c=this.c,p=this.p;
    c.setTransform(canvas.width/1000,0,0,canvas.height/1000,0,0);
    c.lineCap='round';c.lineJoin='round';c.imageSmoothingQuality='high';
    box(c,0,0,1000,1000,p.field);
    if(proof==='composition')box(c,0,108,1000,704,p.light);
    else paintGround(c,d.backgroundArt,p,0,108,1000,704);
    this.text('Durov Figurine',51,78,44,p.ink,{font:d.family<2?'Instrument':'DM',weight:d.family<2?400:690});
    this.text(scene(d)[0].toUpperCase(),949,68,18,p.ink,{font:'Plex',align:'right'});
    this.caption();
  }

  text(value,x,y,size,color,options={}) {
    if(this.proof)return;
    this.visibleLabels.add(value);
    const c=this.c;c.save();
    const font=options.font||'DM',weight=options.weight||(font==='DM'?560:400);
    c.font=weight+' '+size+'px '+font;c.fillStyle=color;c.textAlign=options.align||'left';c.textBaseline='alphabetic';
    if(options.max)c.fillText(value,x,y,options.max);else c.fillText(value,x,y);
    c.restore();
  }

  note(value,x,y,align='left') {this.text(value,x,y,16,this.p.ink,{font:'Plex',align});}

  caption() {
    const p=this.p;
    line(this.c,[[51,829],[949,829]],p.rule,1.25);
    this.text('Part #'+this.number,49,909,71,p.ink,{weight:740});
    this.text(bot,948,902,25,p.ink,{font:'Plex',align:'right'});
    this.text(giftLine,51,957,26,p.sub,{weight:505});
  }

  map(x,y,w,options={}) {
    this.mapsDrawn++;
    const c=this.c,n=this.number,a=this.design.arrangement;
    if(w<290 && options.matte!==false){
      const newWidth=w*a.referenceScale/100;
      x=Math.max(32,Math.min(968-newWidth,x+(w-newWidth)/2+a.referenceX));
      y=Math.max(133,Math.min(769-newWidth*rows/columns,y+(w-newWidth)*rows/columns/2+a.referenceY));
      w=newWidth;
    }
    const h=w*rows/columns;
    const {col,row}=positionOf(n),s=w/columns;
    if(options.matte!==false){
      c.save();const scale=c.canvas.width/1000;
      c.shadowColor='rgba(15,26,20,.27)';c.shadowBlur=14*scale;c.shadowOffsetY=7*scale;
      box(c,x-4,y-4,w+8,h+8,'#f5edcd');c.restore();
    }
    c.drawImage(this.master,x,y,w,h);
    c.save();c.translate(x+col*s,y+row*s);c.scale(s,s);c.fillStyle='#233a32';
    c.fill(outline(n));c.strokeStyle='#a82e1d';c.lineWidth=1.4/s;c.stroke(outline(n));c.restore();
    const mx=x+(col+.5)*s,my=y+(row+.5)*s,r=Math.max(s*.92,w<260?7:12);
    disk(c,mx,my,r,null,'#fff1ce',3.5);disk(c,mx,my,r,null,'#a72f20',1.9);
    if(options.caption)this.note(options.caption,x,y+h+28);
    return [mx,my];
  }

  fragment(n) {
    const c=this.c,{col,row}=positionOf(n);c.save();c.scale(100,100);c.translate(-col,-row);
    drawMaster(c,this.source);c.restore();
  }

  silhouette(n,cx,cy,size,fill,stroke) {
    const c=this.c;c.save();c.translate(cx-size/2,cy-size/2);c.scale(size,size);
    c.fillStyle=fill;c.fill(outline(n));c.lineWidth=.013;c.strokeStyle=stroke;c.stroke(outline(n));c.restore();
  }

  portraitPose(path){
    if(this.portraits.has(path))return this.portraits.get(path);
    const label=plaque(path,false,true);
    // Prefix sums test an entire occupied scanline. A concave socket cannot cut through the face
    // between two sampled endpoints. Keep both the figure and its printed number unobstructed.
    const stride=102,missing=new Uint8Array(101*stride);
    for(let yy=0;yy<=100;yy++)for(let xx=0;xx<=100;xx++)
      missing[yy*stride+xx+1]=missing[yy*stride+xx]+(contains(path,xx/100,yy/100)?0:1);
    function fits(x,y,size,contour){
      for(const [u0,u1,v0,v1] of contour){
        const l=Math.floor(x+u0*size-1),r=Math.ceil(x+u1*size+1);
        const t=Math.floor(y+v0*size-1),b=Math.ceil(y+v1*size+1);
        if(l<0||t<0||r>100||b>100)return false;
        if(r>label.x-1&&l<label.x+label.w+1&&b>label.y-1&&t<label.y+label.h+1)return false;
        for(let row=t;row<=b;row++)if(missing[row*stride+r+1]!==missing[row*stride+l])return false;
      }
      return true;
    }
    for(const size of [80,75,70,65,60,55,50,46,42,38,34,30,26,22,18]){
      const ys=[label.y-size-3,1,(100-size)/2,label.y+label.h+3];
      for(let yy=3;yy<=100-size;yy+=4)ys.push(yy);
      for(const y of new Set(ys)){
        for(const center of [50,45,55,40,60,35,65,30,70,25,75,20,80,15,85]){
          const x=center-size*.56;
          if(fits(x,y,size,this.contour)){const pose={x,y,size};this.portraits.set(path,pose);return pose;}
        }
      }
    }
    throw Error('Cannot place the complete figurine above its serial plaque.');
  }

  serial(path,n,small,portrait) {
    const c=this.c,p=this.p,{x,y,w,h}=plaque(path,small,portrait);
    const dark=this.design.finish%3===1 || this.design.finish===5;
    const fill=small?'#d9dfd0':dark?p.plate:'#fff0c9';
    const ink=small?'#303f38':dark?'#fff3d6':'#24382e';
    c.fillStyle=fill;c.beginPath();c.roundRect(x,y,w,h,this.design.finish===4?2.5:1);c.fill();
    if(!small&&(this.design.finish===1||this.design.finish===3))frame(c,x+.8,y+.8,w-1.6,h-1.6,ink,.32);
    this.text((small?'#':'Part #')+n,x+w/2,y+h*.75,h*.71,ink,{weight:760,align:'center',max:w-3.4});
  }

  piece(n,cx,cy,size,kind='fragment',opt={}) {
    const c=this.c,p=this.p,reverse=kind==='reverse',neighbor=kind==='neighbor';
    if(n===this.number&&!neighbor)this.primaryPieces++;
    const path=outline(n,reverse),a=this.design.arrangement;
    const finish=this.proof==='composition'?0:this.design.finish;
    let angle=opt.angle||0;
    if(!opt.fixed){
      const sign=reverse?-1:1;
      size*=a.pieceScale/100;angle+=sign*a.pieceTurn*Math.PI/180;
      cx+=sign*a.pieceX+(reverse?a.separation:0);cy+=a.pieceY;
      const radius=.82*size*(Math.abs(Math.cos(angle))+Math.abs(Math.sin(angle)));
      cx=Math.max(radius+19,Math.min(981-radius,cx));cy=Math.max(119+radius,Math.min(797-radius,cy));
    }
    c.save();c.translate(cx,cy);c.rotate(angle);c.scale(size,size);c.translate(-.5,-.5);
    const depth=neighbor?.014:(opt.depth??.049),scale=c.canvas.width/1000;
    if(!neighbor && opt.shadow!==false){
      c.save();c.shadowBlur=size*.06*scale;c.shadowOffsetX=size*.014*scale;c.shadowOffsetY=size*.047*scale;
      c.shadowColor='#13231977';c.fillStyle='#645d49';c.fill(path);c.restore();
    }
    if(depth){
      for(const fraction of [1,.65,.3]){
        c.save();c.translate(depth*fraction*.45,depth*fraction);c.fillStyle=fraction>.5?'#947653':p.core;c.fill(path);c.restore();
      }
    }
    c.save();c.clip(path);c.scale(.01,.01);
    if(kind==='portrait'){
      box(c,-40,-40,180,180,gradient(c,-10,-20,100,120,['#fff7db',p.core,'#c0af87']));
      disk(c,53,41,31,null,'#887d525e',.7);
    }else if(kind==='plan'){
      box(c,-40,-40,180,180,p.core);
    }else{
      c.save();if(reverse){c.translate(100,0);c.scale(-1,1);}this.fragment(n);c.restore();
    }
    if(neighbor)box(c,-40,-40,180,180,'rgba(53,72,81,.55)');
    else if(this.proof!=='composition'){
      c.save();c.globalAlpha=kind==='portrait'||kind==='plan'?.70:.49;
      paintFinish(c,this.design.finishArt,p);c.restore();
    }
    if(kind==='portrait'){
      const pose=this.portraitPose(path);c.drawImage(this.source,pose.x,pose.y,pose.size,pose.size);
    }
    if(kind==='plan'){
      line(c,[[8,22],[91,22]],'#65775b',.75);
      this.text('PUZZLE PART',52,42,6.6,'#385342',{font:'Plex',align:'center'});
    }
    c.restore();
    c.save();c.clip(path);c.lineWidth=neighbor?.018:finish===5?.092:.052;
    c.strokeStyle=neighbor?'#b7c1b0':finish===5?gradient(c,0,0,1,1,['#faeac0','#bc8d46','#fff1bb','#a37835']):p.core;
    c.stroke(path);
    if(!neighbor && [1,3,4,6].includes(finish)){
      c.lineWidth=finish===3?.059:.02;c.strokeStyle=finish===6?'#ad4537':p.plate;
      if(finish===4)c.setLineDash([.021,.016]);c.stroke(path);
      if(finish===3){c.lineWidth=.025;c.strokeStyle=p.core;c.stroke(path);}
    }
    c.restore();c.lineWidth=.0045;c.strokeStyle=neighbor?'#95a4a1':'#fff3ce';c.stroke(path);
    c.save();c.clip(path);c.scale(.01,.01);if(!this.proof)this.serial(path,n,neighbor,kind==='portrait');c.restore();
    c.restore();return [cx,cy];
  }
}
