import {columns, rows, positionOf} from './catalog.mjs';
import {gridWindow} from './geometry.mjs';
import {box, disk, frame, line, polygon} from './studio.mjs';

function leader(s,from,to,bendX) {
  const c=s.c,color=s.p.accent;
  line(c,[from,[bendX,from[1]],[to[0],to[1]]],color,2.4);
  disk(c,...to,3.1,color);
}

function missing(s,variant) {
  const c=s.c,p=s.p,n=s.number;
  if(variant===0){
    const marker=s.map(62,302,385,{caption:'THE WHOLE GIFT'});
    leader(s,marker,[569,380],492);
    s.piece(n,709,456,296,'fragment',{angle:-.075});s.note('YOUR PUZZLE PIECE',555,709);
  }else if(variant===1){
    box(c,80,213,735,364,p.core);frame(c,89,222,717,346,p.plate,2);
    box(c,622,248,219,281,p.field);frame(c,629,255,203,267,p.rule,2);
    const marker=s.map(111,262,426);
    leader(s,marker,[599,436],556);
    box(c,557,399,324,98,p.light);frame(c,557,399,324,98,p.rule,2);
    s.piece(n,739,475,229,'fragment',{angle:-.06});
    s.note('THE WHOLE GIFT',103,631);s.note('EXTRACTED PART',639,721);
  }else if(variant===2){
    box(c,79,314,490,338,p.core);
    polygon(c,[[79,314],[322,151],[569,314]],p.light);line(c,[[79,314],[322,151],[569,314]],p.rule,2.2);
    const marker=s.map(119,287,395);
    polygon(c,[[78,485],[325,587],[568,485],[568,653],[78,653]],p.field);
    line(c,[[79,486],[325,587],[568,486]],p.rule,2.3);
    leader(s,marker,[637,400],581);
    s.piece(n,723,456,248,'fragment',{angle:.09});s.note('GIFT PROOF',79,697);s.note('PULL-OUT PART',635,694);
  }else{
    box(c,345,188,563,447,p.core);frame(c,360,203,533,416,p.plate,2);
    const marker=s.map(391,247,478);
    leader(s,marker,[382,505],421);
    disk(c,270,463,171,p.field,p.rule,2);
    s.piece(n,260,469,205,'fragment',{angle:-.105});
    s.note('SURVEY WINDOW',101,707);s.note('THE WHOLE GIFT',595,689);
  }
}

function perforations(s,x,y,w,h) {
  const c=s.c,p=s.p;box(c,x,y,w,h,p.core);
  for(let dx=14;dx<w;dx+=24){disk(c,x+dx,y,5.4,p.field);disk(c,x+dx,y+h,5.4,p.field);}
  for(let dy=14;dy<h;dy+=24){disk(c,x,y+dy,5.4,p.field);disk(c,x+w,y+dy,5.4,p.field);}
  frame(c,x+14,y+14,w-28,h-28,p.plate,1.5);
}

function badge(s,variant) {
  const c=s.c,p=s.p,n=s.number;
  if(variant===0){
    s.piece(n,535,421,355,'portrait',{angle:.085,depth:.073});
    s.map(68,640,184,{caption:'PLACE IN THE GIFT'});
  }else if(variant===1){
    disk(c,550,442,244,p.field,p.core,7);disk(c,550,442,218,p.light,p.rule,3);
    disk(c,550,442,203,null,p.rule,1.5);s.piece(n,551,440,239,'portrait',{angle:-.065});
    s.map(54,617,173,{caption:'THE WHOLE GIFT'});
  }else if(variant===2){
    perforations(s,90,178,471,526);box(c,121,209,409,463,p.light);
    s.piece(n,327,443,238,'portrait',{angle:-.035});
    s.map(653,323,243,{caption:'SOURCE GIFT'});line(c,[[601,225],[601,652]],p.rule,2,[5,9]);
    s.note('PERFORATED MOUNT',101,755);
  }else{
    polygon(c,[[181,603],[584,542],[798,600],[372,674]],p.core);
    polygon(c,[[181,603],[372,674],[372,716],[181,648]],p.light);
    polygon(c,[[372,674],[798,600],[798,642],[372,716]],p.field);
    line(c,[[181,648],[372,716],[798,642]],p.rule,2);
    s.piece(n,445,434,272,'portrait',{angle:-.07,depth:.075});
    s.map(733,204,177,{caption:'THE WHOLE GIFT'});
  }
}

function assembly(s,variant) {
  const dims=[[3,1],[1,3],[2,2],[3,3]][variant];
  const views=[[123,329,251],[271,189,169],[169,254,205],[126,228,156]];
  const a=s.design.arrangement,[baseX,baseY,baseSize]=views[variant],cells=gridWindow(s.number,...dims);
  const size=baseSize*(.56+.44*a.pieceScale/100);
  const x=baseX+(baseSize-size)*dims[0]/2+a.pieceX*.6,y=baseY+(baseSize-size)*dims[1]/2+a.pieceY*.6;
  const target=cells.find(cell=>cell.number===s.number);
  const show=variant===3?cells.filter(cell=>cell.i===target.i||cell.j===target.j):cells;
  const centre=cell=>[x+(cell.i+.5)*size,y+(cell.j+.5)*size];
  const [tx,ty]=centre(target),p=s.p;
  s.silhouette(s.number,tx,ty,size,p.plate,p.rule);
  for(const cell of show){
    if(cell!==target)s.piece(cell.number,...centre(cell),size,'neighbor',{fixed:true,shadow:false});
  }
  const lift=[[12,-92],[83,-12],[55,-62],[38,-48]][variant];
  s.piece(s.number,tx+lift[0]*a.lift/100+a.separation*.45,ty+lift[1]*a.lift/100,size,'fragment',
    {angle:-.037+a.pieceTurn*.006,fixed:true,depth:.056});
  if(variant===0){s.map(60,646,175,{caption:'THE WHOLE GIFT'});s.note('THREE ADJOINING PARTS',474,728);}
  else if(variant===1){s.map(627,325,255,{caption:'THE WHOLE GIFT'});s.note('VERTICAL JOINT',615,640);}
  else if(variant===2){s.map(675,271,215,{caption:'THE WHOLE GIFT'});s.note('FOUR ADJOINING PARTS',620,669);}
  else{s.map(667,307,234,{caption:'THE WHOLE GIFT'});s.note('CROSS JOINT',670,687);}
}

function blueGrid(s,x,y,w,h) {
  const c=s.c;c.save();c.globalAlpha=.30;
  for(let dx=0;dx<=w;dx+=27)line(c,[[x+dx,y],[x+dx,y+h]],s.p.rule,.9);
  for(let dy=0;dy<=h;dy+=27)line(c,[[x,y+dy],[x+w,y+dy]],s.p.rule,.9);
  c.restore();
}

function plan(s,variant) {
  const c=s.c,p=s.p,n=s.number,{col,row}=positionOf(n);
  blueGrid(s,63,154,874,607);
  if(variant===0||variant===1){
    const [w,h,baseSide,bx,by]=variant===0 ? [3,3,140,114,245] : [5,1,135,135,276];
    const a=s.design.arrangement,side=baseSide*(.6+.4*a.pieceScale/100);
    const x=bx+(baseSide-side)*w/2+a.pieceX*.6,y=by+(baseSide-side)*h/2+a.pieceY*.6;
    const cells=gridWindow(n,w,h);
    for(const {i,j,number} of cells){
      const cx=x+(i+.5)*side,cy=y+(j+.5)*side;
      if(number===n)continue;
      s.silhouette(number,cx,cy,side,p.field,p.rule);
      s.text(String(number),cx,cy+5,17,p.sub,{font:'Plex',align:'center'});
    }
    const chosen=cells.find(cell=>cell.number===n);
    s.piece(n,x+(chosen.i+.5)*side,y+(chosen.j+.5)*side,side,'plan',{fixed:true});
    if(variant===0)s.map(669,331,246,{caption:'THE WHOLE GIFT'});
    else{
      s.map(110,552,224,{caption:'THE WHOLE GIFT'});
      s.piece(n,682,624,131,'fragment',{angle:.06});
      line(c,[[381,630],[544,630],[582,611]],p.rule,2,[6,6]);
    }
  }else if(variant===2){
    const cx=411,y=345,side=203;
    for(const offset of [155,101,47])s.silhouette(n,cx+offset*.38,y+offset,side,p.field,p.rule);
    line(c,[[cx+145,y+108],[590,478],[631,478]],p.rule,2,[5,6]);
    s.piece(n,cx,y,side,'plan',{angle:0,depth:.055});
    s.map(662,331,241,{caption:'THE WHOLE GIFT'});
  }else{
    const cx=365,cy=441,side=258;
    disk(c,cx,cy,216,null,p.rule,1.5);disk(c,cx,cy,196,null,p.rule,.8);
    for(let i=0;i<48;i++){
      const a=Math.PI*2*i/48,inner=i%4===0?199:208;
      line(c,[[cx+inner*Math.cos(a),cy+inner*Math.sin(a)],[cx+218*Math.cos(a),cy+218*Math.sin(a)]],p.rule,i%4===0?2.3:1.1);
    }
    s.piece(n,cx,cy,side,'plan',{angle:-.055});s.map(662,321,241,{caption:'THE WHOLE GIFT'});
  }
  s.note('ROW '+(row+1)+' / COLUMN '+(col+1),variant===1?629:102,754);
}

function twoSides(s,variant) {
  const c=s.c,p=s.p,n=s.number;
  if(variant===0){
    s.piece(n,254,406,236,'portrait',{angle:-.065});s.piece(n,748,406,236,'reverse',{angle:.068});
    line(c,[[468,412],[532,412],[521,402]],p.ink,2);line(c,[[532,426],[468,426],[479,436]],p.ink,2);
    s.note('PORTRAIT FACE',250,676,'center');s.note('PICTURE FRAGMENT',748,676,'center');
    s.map(420,650,160);
  }else if(variant===1){
    box(c,97,204,806,415,p.core);
    box(c,108,215,378,393,p.light);box(c,513,215,379,393,p.field);
    for(const y of [298,512]){box(c,478,y,41,15,p.core);frame(c,478,y,41,15,p.plate,1.5);}
    s.piece(n,294,413,186,'portrait',{angle:-.05});
    s.piece(n,702,413,186,'reverse',{angle:.05});
    s.map(67,658,152);s.note('PORTRAIT / REVERSE',537,720);
  }else if(variant===2){
    box(c,119,227,451,405,p.core);frame(c,133,241,423,377,p.plate,2);
    box(c,342,356,490,269,p.light);frame(c,352,366,470,249,p.rule,2);
    s.piece(n,322,391,188,'portrait',{angle:-.085});
    s.piece(n,709,487,216,'reverse',{angle:.052});
    s.map(84,651,166);s.note('PORTRAIT / REVERSE',609,730);
  }else{
    box(c,62,236,876,356,p.field);frame(c,62,236,876,356,p.rule,2);
    for(const x of [345,597])line(c,[[x,248],[x,581]],p.rule,1.5);
    s.piece(n,202,412,139,'portrait',{angle:-.075});s.piece(n,766,412,161,'reverse',{angle:.045});
    polygon(c,[[457,312],[475,296],[489,496],[471,512]],p.core);line(c,[[459,315],[472,509]],p.rule,2);
    s.note('FACE',202,632,'center');s.note('EDGE',475,632,'center');s.note('REVERSE',771,632,'center');
    s.map(424,655,148);
  }
}

function fullPicture(s,variant) {
  const c=s.c,p=s.p,n=s.number;
  if(variant===0){
    const point=s.map(65,177,754,{caption:'THE WHOLE GIFT'});
    leader(s,point,[704,544],575);s.piece(n,790,604,205,'fragment',{angle:-.06});
    s.note('ENLARGED PART',675,774);
  }else if(variant===1){
    const x=214,y=225,w=660,h=w*rows/columns;
    box(c,x-13,y-12,w+26,h+24,p.core);
    const point=s.map(x,y,w,{matte:false});
    for(let fold=1;fold<=2;fold++){
      const xx=x+w*fold/3;box(c,xx-5,y,8,h,'rgba(37,47,35,.15)');line(c,[[xx+3,y],[xx+3,y+h]],'#fff3d1',2);
    }
    leader(s,point,[292,559],338);s.piece(n,225,592,202,'fragment',{angle:.085});
    s.note('FOLDOUT OF THE GIFT',602,695);
  }else if(variant===2){
    box(c,127,148,745,481,p.plate);box(c,143,165,713,444,p.core);frame(c,154,176,691,421,p.plate,2);
    const point=s.map(192,191,610,{matte:false});leader(s,point,[535,609],552);
    s.piece(n,527,661,147,'fragment',{angle:-.035});
    s.note('THE WHOLE GIFT',119,722);s.note('MOUNTED PART',710,722);
  }else{
    const point=s.map(57,243,512,{caption:'THE WHOLE GIFT'}),cx=747,cy=365,r=128;
    leader(s,point,[600,365],545);disk(c,cx,cy,r+10,p.plate,p.core,4);
    c.save();c.beginPath();c.arc(cx,cy,r,0,2*Math.PI);c.clip();
    const {col,row}=positionOf(n),sw=6*36;
    const sx=Math.max(0,Math.min(s.master.width-sw,(col+.5)*36-sw/2));
    const sy=Math.max(0,Math.min(s.master.height-sw,(row+.5)*36-sw/2));
    c.drawImage(s.master,sx,sy,sw,sw,cx-r,cy-r,r*2,r*2);c.restore();
    line(c,[[cx+83,cy+94],[867,521]],p.plate,17);
    s.piece(n,717,614,158,'fragment',{angle:.095});
    s.note('MAGNIFIED DETAIL',639,765);
  }
}

const compositions=[missing,badge,assembly,plan,twoSides,fullPicture];
export function draw(canvas,studio,number,design,proof=false) {
  studio.start(canvas,number,design,proof);
  const c=studio.c,a=design.arrangement,scale=a.scale/100;
  c.save();c.beginPath();c.rect(8,110,984,702);c.clip();
  c.translate(500+a.offsetX,461+a.offsetY);c.rotate(a.turn*Math.PI/180);c.scale(scale,scale);c.translate(-500,-461);
  compositions[design.family](studio,design.variant);
  c.restore();
}
