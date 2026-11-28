import assert from 'node:assert/strict';
import test from 'node:test';
import {designFor,metadata,positionOf,serialFile,supply} from '../scripts/puzzle-art/catalog.mjs';
import {inkRoles,contrast} from '../scripts/puzzle-art/inks.mjs';

test('all design assignments stay unique when both serial and palette are excluded',()=>{
  const designs=Array.from({length:supply},(_,i)=>designFor(i+1));
  const tuples=designs.map(({layout,finish,mount})=>[layout,finish,mount].join('/'));
  assert.equal(new Set(tuples).size,1000);
  const counts=Array(24).fill(0);for(const design of designs)counts[design.layout]++;
  assert.ok(counts.every(count=>count===41||count===42));
  const anchor=designFor(417);
  assert.deepEqual([anchor.layout,anchor.family,anchor.variant,anchor.finish,anchor.mount,anchor.palette],[5,5,0,0,0,5]);
  assert.equal(anchor.colorway.field,'#efede2');
});

test('each individual plate, arrangement and palette has its own artwork and published trait',()=>{
  const designs=Array.from({length:supply},(_,i)=>designFor(i+1));
  for(const key of ['finishArt','backgroundArt','arrangement','colorway'])
    assert.equal(new Set(designs.map(d=>JSON.stringify(d[key]))).size,supply,key);
  const inks=designs.flatMap(d=>inkRoles.map(role=>d.colorway[role]));
  assert.equal(new Set(inks).size,supply*4);
  const docs=designs.map((d,i)=>metadata(i+1,d));
  for(const key of ['Finish','Background','Composition','Palette'])
    assert.equal(new Set(docs.map(doc=>doc.attributes.find(a=>a.trait_type===key).value)).size,supply,key);
  for(const [i,doc] of docs.entries()){
    const p=designs[i].colorway;
    assert.ok(contrast(p.ink,p.field)>=5 && contrast(p.sub,p.light)>=4.5);
    assert.equal(doc.artwork.finish,'../finishes/'+serialFile(i+1));
    assert.equal(doc.artwork.background,'../backgrounds/'+serialFile(i+1));
  }
});

test('display numbers, coordinates, metadata and bot tag agree at both ends of the puzzle',()=>{
  assert.deepEqual(positionOf(40),{col:39,row:0});
  assert.deepEqual(positionOf(41),{col:0,row:1});
  assert.deepEqual(positionOf(1000),{col:39,row:24});
  for(const n of [0,1001,2.5])assert.throws(()=>designFor(n),RangeError);
  for(const n of [1,40,41,417,1000]){
    const doc=metadata(n,designFor(n));
    assert.equal(doc.name,'Part #'+n+' · Durov Figurine Puzzle');
    assert.equal(doc.image,'../images/'+serialFile(n));
    assert.equal(doc.external_url,'https://t.me/durovparts_app');
    assert.equal(doc.attributes.find(x=>x.trait_type==='Votes per part').value,1);
  }
});
