import {outline} from './geometry.mjs';

const tau=2*Math.PI,rad=Math.PI/180;
export const proofInks={field:'#d8d6ce',light:'#929796',ink:'#282d2b',sub:'#374039',
  rule:'#71766e',accent:'#374e48',plate:'#303d36',core:'#f4eaca'};

function mix(a,b,t) {
  const channel=i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-t)+parseInt(b.slice(i,i+2),16)*t);
  return '#'+[1,3,5].map(i=>channel(i).toString(16).padStart(2,'0')).join('');
}
function path(c,points,close=false){
  c.beginPath();c.moveTo(...points[0]);
  for(const v of points.slice(1))c.lineTo(...v);
  if(close)c.closePath();
}
function fillStroke(c,fill,line,width){
  if(fill){c.fillStyle=fill;c.fill();}
  if(line){c.strokeStyle=line;c.lineWidth=width;c.stroke();}
}
function swept(c,x,y,rx,ry,phase,petals,depth,skew=0) {
  c.beginPath();
  for(let i=0;i<=100;i++){
    const a=i/100*tau,k=1+depth*Math.cos(petals*a+phase);
    const xx=x+rx*Math.cos(a)*k+skew*Math.sin(a),yy=y+ry*Math.sin(a)*k;
    if(i)c.lineTo(xx,yy);else c.moveTo(xx,yy);
  }
  c.closePath();
}

// Paper is drawn in a 100 × 70.4 design space, before reference art and typography.
export function paintGround(c,g,p,x,y,w,h) {
  c.save();c.translate(x,y);c.scale(w/100,h/70.4);
  c.beginPath();c.rect(0,0,100,70.4);c.clip();
  const grad=c.createLinearGradient(0,0,100,64);
  grad.addColorStop(0,mix(p.field,p.light,.4));grad.addColorStop(1,p.field);
  c.fillStyle=grad;c.fillRect(0,0,100,70.4);
  const tones=[.8,.25,.68,.46,.19,.59,.32,.91,.13,.48].map(t=>mix(p.field,p.light,t));
  const rule=mix(p.light,p.rule,.6),glint=mix(p.light,p.ink,.38);
  const N=g.repeats,r=g.radius,stretch=g.aspect/100,edge=g.edge/10;
  const shape=(fill,edgeInk=rule,width=.16)=>fillStroke(c,fill,edgeInk,width);
  c.translate(g.x,g.y);c.rotate(g.angle*rad);
  const anchors=g.anchors.map(([u,v])=>[u-50,v-35]);
  if(g.kind===0){
    // Receding, round-headed apertures with one narrow reveal at each edge.
    for(let i=N;i>0;i--){
      const width=r*(.25+1.35*i/N),rise=width*stretch,dx=g.sweep*(1-i/N);
      c.beginPath();c.moveTo(dx-width,118);c.lineTo(dx-width,0);
      c.bezierCurveTo(dx-width,-rise*1.32,dx+width,-rise*1.32,dx+width,0);
      c.lineTo(dx+width,118);c.closePath();shape(tones[i],i%2?rule:glint,i===1?.3:.16);
    }
  }else if(g.kind===1){
    for(let i=0;i<=N;i++){
      const t=i/N,u=-118+234*t,tip=anchors[i%4];
      path(c,[[u,-140],[u+r*.54,-100],[tip[0]*.65+g.sweep*t,tip[1]*stretch],
        [u+r*.38+g.sweep,125],[u-edge*3,125]],true);
      shape(tones[i],i%3===1?glint:rule);
    }
  }else if(g.kind===2){
    for(let i=N;i>0;i--){
      const radius=r*(.2+1.64*i/N),dx=g.sweep*(1-i/N);
      c.beginPath();c.ellipse(dx,0,radius,radius*stretch,0,0,tau);
      shape(tones[i],i%2?rule:glint,.18);
      if(i%2===0){c.beginPath();c.ellipse(dx,0,radius+edge,radius*stretch+edge,0,-2.5,-.4);shape(null,glint,.20);}
    }
  }else if(g.kind===3){
    for(let i=N;i>0;i--){
      const rx=r*(.3+1.45*i/N),ry=rx*stretch,notch=g.edge*.65,slide=g.sweep*(1-i/N);
      path(c,[[slide-rx,-ry+notch],[slide-rx+notch,-ry],[slide+rx-notch,-ry],
        [slide+rx-notch,-ry+notch],[slide+rx,-ry+notch],[slide+rx,ry-notch],
        [slide+rx-notch,ry-notch],[slide+rx-notch,ry],[slide-rx,ry]],true);
      shape(tones[i],i%2?rule:glint);
    }
  }else if(g.kind===4){
    for(let i=0;i<=N;i++){
      const a=anchors[i%4],b=anchors[(i+1)%4],v=(i/N-.5)*r*2.3;
      c.beginPath();c.moveTo(-125,v);
      c.bezierCurveTo(-64,v-r*stretch,a[0]-25,v+a[1],0,v+g.sweep);
      c.bezierCurveTo(33,v-r*.5,64+b[0],v+b[1]*stretch,125,v-g.sweep);
      c.lineTo(125,150);c.lineTo(-125,150);c.closePath();shape(tones[i],i%2?rule:glint,.2);
    }
  }else if(g.kind===5){
    const tip=[anchors[0][0]*.5,anchors[0][1]*.5];
    for(let i=0;i<N+3;i++){
      const angle=i*tau/(N+3),next=angle+tau/(N+3);
      const axis=a=>[145*Math.cos(a),145*Math.sin(a)];
      const fold=[Math.cos(next)*r+g.sweep/3,Math.sin(next)*r*stretch];
      path(c,[tip,axis(angle),axis(next),fold],true);shape(tones[i%10]);
      path(c,[tip,fold,axis(next+.085)],true);shape(tones[(i+3)%10],glint,.13);
    }
  }else if(g.kind===6){
    const ribs=7+2*N,start=anchors[0][1]*rad;
    for(let i=0;i<ribs;i++){
      const a=start+tau*i/ribs,b=a+tau/ribs,rt=r*.22;
      c.beginPath();c.moveTo(Math.cos(a)*rt,Math.sin(a)*rt*stretch);
      c.lineTo(147*Math.cos(a),147*Math.sin(a));
      c.lineTo(147*Math.cos(b),147*Math.sin(b));
      c.quadraticCurveTo(r*Math.cos(b)+g.sweep,r*Math.sin(b)*stretch,Math.cos(b)*rt,Math.sin(b)*rt*stretch);
      c.closePath();shape(tones[(i*3)%10],rule,.12);
    }
  }else{
    for(let i=N;i>0;i--){
      const radius=r*(.21+1.5*i/N);
      swept(c,g.sweep*(1-i/N),0,radius,radius*stretch,anchors[0][0]*rad,4+g.edge%4,.08+g.edge*.003);
      shape(tones[i],i%2?rule:glint,i===1?.35:.16);
    }
  }
  c.restore();
}

// All marks live on the physical face. The caller clips this plate to the true die line.
export function paintFinish(c,f,p) {
  c.save();c.translate(f.x,f.y);c.rotate(f.angle*rad);c.lineJoin='round';c.lineCap='round';
  const {count:n,width:w,depth:d,twist}=f,phase=f.phase*rad;
  const dark=mix(p.plate,p.accent,.23),mid=mix(p.plate,p.accent,.77),pale=mix(p.core,'#fff9e8',.54);
  function engrave(width,light=true){
    if(light){c.save();c.translate(.42,.64);c.lineWidth=width+.37;c.strokeStyle=pale;c.stroke();c.restore();}
    c.lineWidth=width;c.strokeStyle=dark;c.stroke();
  }
  if(f.kind===0){
    const lobes=3+n%6;
    for(let i=1;i<=n+6;i++){
      const r=i*(w/32+2.9);
      swept(c,0,0,r,r*(.62+d/77),phase+twist*rad*i/7,lobes,.09+d/320);
      if(i%4===1)fillStroke(c,null,mid,2.2);
      engrave(i%4===1?.8:.5);
    }
  }else if(f.kind===1){
    for(let i=-n;i<=n;i++){
      const a=i*Math.PI/n+phase,b=a+Math.PI/n*.65;
      c.beginPath();c.moveTo(0,0);
      c.quadraticCurveTo(w*Math.cos(a+twist*rad),d*Math.sin(a+twist*rad),175*Math.cos(a),175*Math.sin(a));
      c.lineTo(175*Math.cos(b),175*Math.sin(b));
      c.quadraticCurveTo(w*Math.cos(b+twist*rad*.5),d*Math.sin(b+twist*rad*.5),0,0);c.closePath();
      if(i%3===0)fillStroke(c,mid,null,0);
      engrave(.7);
    }
  }else if(f.kind===2){
    const pitch=5+w/6;
    for(let i=-20;i<=20;i++){
      const v=i*pitch+phase,kink=twist*.3+Math.sin(i*.6+phase)*d*.4;
      const tip=[kink,v-d*.65],left=[-160,v+50],right=[160,v+w*.75];
      path(c,[left,tip,right,[160,right[1]+pitch*.38],[tip[0],tip[1]+pitch*.38],[-160,left[1]+pitch*.38]],true);
      if((i+n)%3===0)fillStroke(c,mid,null,0);
      engrave(i%2?.65:.95);
    }
  }else if(f.kind===3){
    const gap=10+w/4;
    for(let dir=0;dir<2;dir++){
      c.save();if(dir)c.rotate((69+twist/3)*rad);
      for(let i=-9;i<=9;i++){
        const u=i*gap,dip=d*Math.sin(i+phase)*.7;
        c.beginPath();c.moveTo(u,-160);c.bezierCurveTo(u+d,-55,u-dip,55,u+twist*.24,160);
        c.lineWidth=3+n*.33;c.strokeStyle=i%2?mid:pale;c.stroke();
        engrave(.65,false);
      }
      c.restore();
    }
  }else if(f.kind===4){
    for(let i=1;i<17;i++){
      const r=i*(3.3+w/30);
      swept(c,Math.sin(i/6+phase)*twist*.27,Math.cos(i/8)*d*.28,r,r*(.62+w/77),
        phase+i*.12,3+n%4,.16+d/350,d*.14);
      if(i%4===0)fillStroke(c,null,mid,2.7);
      engrave(i%4===0?.6:.78);
    }
  }else if(f.kind===5){
    const u=10+w*.33,v=7+d*.35;
    for(let j=-7;j<=7;j++)for(let i=-7;i<=7;i++){
      const x=(i+(j%2)*.5)*u+Math.sin(j+phase)*twist*.13,y=j*v;
      c.beginPath();c.moveTo(x-u/2,y);c.quadraticCurveTo(x,y+v*(1.5+n*.05),x+u/2,y);
      if((i+2*j+n)%5===0)fillStroke(c,mid,null,0);
      engrave(.85);
    }
  }else if(f.kind===6){
    // Polar-sorted cut vertices form a non-self-intersecting irregular ring.
    const vertices=f.nodes.map(([x,y])=>[x-48,y-48]).sort((a,b)=>Math.atan2(a[1],a[0])-Math.atan2(b[1],b[0]));
    const hub=[twist*.25,d*.15];
    for(let i=0;i<vertices.length;i++){
      const a=vertices[i],b=vertices[(i+1)%vertices.length],extend=v=>v.map(k=>k*7);
      path(c,[hub,a,b],true);
      fillStroke(c,i%4===0?mid:null,null,0);engrave(1);
      path(c,[a,extend(a),extend(b),b],true);
      fillStroke(c,i%3===0?mix(p.core,p.accent,.44):null,null,0);engrave(.9);
      for(let j=1;j<=1+n%4;j++){
        const k=1+j*(w/140);
        path(c,[[a[0]*k,a[1]*k],[b[0]*k,b[1]*k]]);engrave(.4,false);
      }
    }
  }else{
    const pitch=6+w/7;
    for(let i=-17;i<=17;i++){
      const v=i*pitch;
      c.beginPath();c.moveTo(-130,v+twist*.35);
      c.bezierCurveTo(-w,v-d*Math.cos(phase+i*.42),w,v+d*Math.sin(phase+i*.42),142,v-twist*.34);
      if((i+n)%4===0)fillStroke(c,null,mid,3.6);
      engrave(i%3===0?1.15:.54);
    }
  }
  c.restore();
}

export function groundSwatch(canvas,design,inks=design.colorway){
  const c=canvas.getContext('2d');c.setTransform(1,0,0,1,0,0);
  paintGround(c,design.backgroundArt,inks,0,0,canvas.width,canvas.height);
}
export function finishSwatch(canvas,design,number,inks=design.colorway) {
  const c=canvas.getContext('2d'),side=canvas.width,path=outline(number);
  c.setTransform(side/100,0,0,canvas.height/100,0,0);
  c.fillStyle='#e5e4da';c.fillRect(0,0,100,100);
  c.save();c.translate(21,21);c.scale(58,58);
  c.save();c.translate(.015,.027);c.fillStyle=inks.plate;c.fill(path);c.restore();
  c.fillStyle=inks.core;c.fill(path);c.clip(path);
  c.save();c.scale(.01,.01);paintFinish(c,design.finishArt,inks);c.restore();
  c.lineWidth=.027;c.strokeStyle=inks.core;c.stroke(path);c.restore();
}
