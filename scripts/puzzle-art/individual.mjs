// Independent streams keep a revision to one printing layer from reassigning the others.
export function sequence(number, salt) {
  let state = (Math.imul(number + 1, 0x9e3779b1) ^ salt) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const between = (rng, low, high) => Math.round(low + (high-low)*rng());
export const finishNames = ['Rose engine','Shell fluting','Chevron marquetry','Ribbon weave',
  'Contour etching','Cloisonné scales','Faceted inlay','Intaglio ribbon'];
export const groundNames = ['Arched mount','Paper folds','Orbital relief','Stepped window',
  'Tidal layers','Kite panels','Radial screen','Scalloped cartouche'];

export function individualDrawing(number) {
  const f = sequence(number, 0x4628aa1b);
  const g = sequence(number, 0xdb105862);
  const a = sequence(number, 0x8179386c);
  const finishArt = {
    kind: between(f,0,finishNames.length-1), x:between(f,16,84), y:between(f,14,84),
    angle:between(f,0,179), count:between(f,4,13), width:between(f,22,57),
    depth:between(f,14,46), phase:between(f,0,359), twist:between(f,-48,48),
    // These control points are used for changing strand profiles or cutting the faceted inlay.
    nodes:Array.from({length:8},()=>[between(f,-14,114),between(f,-14,114)]),
  };
  const backgroundArt = {
    kind:between(g,0,groundNames.length-1), x:between(g,12,88), y:between(g,10,61),
    angle:between(g,-64,64), radius:between(g,21,64), aspect:between(g,55,139),
    repeats:between(g,3,9), sweep:between(g,-26,26), edge:between(g,5,19),
    anchors:Array.from({length:4},()=>[between(g,2,98),between(g,3,67)]),
  };
  const arrangement = {
    scale:between(a,88,100), offsetX:between(a,-33,33), offsetY:between(a,-19,19),
    turn:between(a,-22,22)/10, pieceScale:between(a,88,112), pieceTurn:between(a,-85,85)/10,
    pieceX:between(a,-23,23), pieceY:between(a,-23,23), referenceScale:between(a,87,112),
    referenceX:between(a,-15,15), referenceY:between(a,-15,15), lift:between(a,75,123),
    separation:between(a,-23,23),
  };
  return {finishArt,backgroundArt,arrangement};
}

export function finishLabel(a) {
  return finishNames[a.kind]+' · '+a.count+' divisions · '+a.angle+'° · centre '+a.x+'/'+a.y;
}
export function groundLabel(a) {
  return groundNames[a.kind]+' · '+a.repeats+' folds · '+a.angle+'° · centre '+a.x+'/'+a.y;
}
export function compositionLabel(name,a) {
  return name+' · view '+a.scale+'% at '+a.offsetX+'/'+a.offsetY+' · piece '+a.pieceScale+'% at '+a.pieceTurn+'°';
}
