import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {metadataRootFor,nftRoot,primaryCollection} from '../server/issued-edition.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function buildV5Metadata(root) {
  const directory=join(root,'v5'),base=metadataRootFor(5),files={};
  await mkdir(directory,{recursive:true});
  for (let index=-1;index<1000;index++) {
    const collection=index<0,name=collection?'collection.json':'item-'+index+'.json';
    const source=join(root,collection?'governance-11':'puzzle-01',name);
    const card=JSON.parse(await readFile(source,'utf8'));
    const art=card.durov_parts;
    if (art.artEdition!=='puzzle-01' || (!collection && art.index!==index) ||
        !card.image.startsWith(nftRoot+'puzzle-01/images/') ||
        sha(await readFile(join(root,'puzzle-01/images',basename(card.image))))!==art.imageSha256)
      throw Error('Invalid published artwork for '+name);
    card.durov_parts={...art,contractVersion:5,collection:primaryCollection};
    const bytes=JSON.stringify(card,null,2)+'\n';
    files[name]=sha(bytes);
    await writeFile(join(directory,name),bytes);
  }
  const manifest={artEdition:'puzzle-01',network:'-239',editionLimit:1000,collection:primaryCollection,
    collectionUri:base+'collection.json',itemBaseUri:base,filesBaseUri:base,imageBaseUri:nftRoot+'puzzle-01/images/',files};
  await writeFile(join(directory,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
}
