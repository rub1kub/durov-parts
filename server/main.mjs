import http from 'node:http';
import {createReadStream,statSync,existsSync,readFileSync} from 'node:fs';
import {resolve,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {telegramIdentity,walletIdentity,providerKey,equal,fail} from './auth.mjs';
import {openStore,register,createSession,session,linkWallet,unlinkWallet,profile,confirmedOwnership,getUser,inviteLink,random,unix} from './store.mjs';
import {isGiftRelease,root, loadRelease, releaseBase, dataDirectory} from './config.mjs';
import {networkAddress,releaseReader} from './ton.mjs';
import {createQuote,currentOrderTransactions,saleState} from './orders.mjs';
import {withdrawalQuote} from './withdrawals.mjs';
import {marketAccount,marketAction,marketPage} from './market.mjs';
import {votingAction,votingPage} from './voting.mjs';
import {listOrders} from './purchase-data.mjs';
import {publicHolders} from './release-cache.mjs';
import {createReferralRegistrar} from './referral-registration.mjs';
import {languageTag,publicError,storefrontClosed} from './errors.mjs';
import {monitorRelease} from './indexing.mjs';
import {botHandler} from './bot.mjs';
import {chatUnavailable,createHolderChat,holderChatId} from './holder-chat.mjs';
import {telegram} from './telegram.mjs';
import {createActivation,restoredActivation,activationStateDir} from './activation.mjs';
import {createManualReferrals} from './manual-referrals.mjs';
import {editionCommitment,primaryCollection} from './issued-edition.mjs';
import launchPlan from '../config/launch.json' with {type:'json'};

const configured=loadRelease();
const config=restoredActivation(configured,process.env.MAINNET_ACTIVATION_STATE);
if(config!==configured && !process.env.MAINNET_REGISTRAR_PLAN) process.env.MAINNET_REGISTRAR_PLAN=resolve(activationStateDir(configured,process.env.MAINNET_ACTIVATION_STATE),'verified.json');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.webp':'image/webp','.json':'application/json; charset=utf-8','.png':'image/png','.svg':'image/svg+xml'};
async function readBody(req) {
  if (req.headers['content-type']?.split(';',1)[0].trim().toLowerCase() !== 'application/json') fail('Send a JSON object.',415);
  let length=0;
  const chunks=[];
  for await (const chunk of req) {
    length+=chunk.length;
    if (length>64000) fail('Request body is too large.',413);
    chunks.push(chunk);
  }
  let body;
  try { body=JSON.parse(Buffer.concat(chunks).toString()); } catch { fail('Invalid JSON.'); }
  if (body===null || typeof body!=='object' || Array.isArray(body)) fail('Send a JSON object.');
  return body;
}
function json(res,code,obj){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj));}
export function releaseState(db,settings=config){
  const state=confirmedOwnership(db,settings);
  const sale=saleState(settings,state);
  return {name:settings.name,limit:1000,botUsername:settings.botUsername,network:settings.network,ticker:settings.ticker,referralShareBps:settings.referralShareBps,
    contractVersion:state?.contractVersion??settings.contractVersion??null,
    original:settings.original??null,originalCollection:settings.originalCollection??null,partsCollection:settings.partsCollection??null,
    ...(isGiftRelease(settings) && {custodyModel:settings.custodyModel,exitPolicy:settings.exitPolicy,
      custodian:settings.custodian??null,giftCommitment:settings.giftCommitment??null,
      custody:state?.custody??{custodian:settings.custodian??null,giftCommitment:settings.giftCommitment??null,custodianReady:false,registrarReady:false,custodianTxHash:null,registrarTxHash:null}}),
    phase:sale.phase??'prelaunch',sold:sale.sold??null,secondaryUnlocked:sale.sold===1000 && (!isGiftRelease(settings) || state.phase==='secondary'),indexedAt:state?.releaseIndexedAt??null,holdingsIndexedAt:state?.indexedAt??null,
    primaryPriceNano:sale.unitPriceNano,
    ...(settings.contractVersion===5 && {availablePrimary:state?1000-state.nextIndex:null,priceRevision:state?.priceRevision??null}),
    ...(settings.walletActivation && {offerPriceNano:settings.contractVersion===5 && state?sale.unitPriceNano:settings.primaryPriceNano,primaryFeeBps:settings.primaryFeeBps,secondaryFeeBps:settings.secondaryFeeBps,settlementFeeBps:settings.settlementFeeBps}),
    chatEnabled:!!state && state.phase!=='prelaunch' && !!holderChatId(settings),termsVersion:settings.version};
}
export function createApp({settings=config,dir=dataDirectory(settings),base,origin=process.env.ORIGIN||'http://localhost:9482',
  token=process.env.BOT_TOKEN,webhookSecret=process.env.WEBHOOK_SECRET,botSend,staticDir=resolve(root,'dist'),
  read=releaseReader(settings.network),submitReferral,activationDir=process.env.MAINNET_ACTIVATION_STATE,launch=null}={}){
  origin=new URL(origin).origin;
  base=releaseBase(settings,base);
  const retired=!base && launch?.storefrontClosed===true;
  const opensAt=launch ? Date.parse(launch.opensAt) : 0;
  if(!Number.isFinite(opensAt) || (launch && (!Array.isArray(launch.telegramIds) || !launch.telegramIds.every(id=>Number.isSafeInteger(id) && id>0)))) throw Error('Invalid Mini App launch settings.');
  const earlyUsers=new Set(launch?.telegramIds);
  const db=openStore(dir,settings.network),dist=resolve(staticDir);
  const nftBundle=base?'testnet-nft':'mainnet-nft';
  const nftDir=existsSync(resolve(root,nftBundle))?resolve(root,nftBundle):resolve(root,'var',nftBundle);
  const send=botSend??((method,data)=>telegram(method,data,token));
  const chat=!base && webhookSecret ? createHolderChat(db,settings,send) : null;
  const bot=!base && webhookSecret ? botHandler(db,origin,send,{...settings,storefrontClosed:retired},undefined,chat) : null;
  const release=()=>{
    const sale=releaseState(db,settings);
    return retired ? {...sale,phase:'closed',storefrontClosed:true,availablePrimary:0,
      primaryPriceNano:null,offerPriceNano:null,secondaryUnlocked:false} : sale;
  };
  const activation=createActivation(settings,activationDir,read,!retired && settings.walletActivation && createManualReferrals(db,settings,read));
  const userProfile=async(id,state)=>{
    const p=profile(db,id,state);
    p.canManagePrice=Boolean(activation && settings.contractVersion===5 && settings.partsCollection && p.wallet &&
      networkAddress(p.wallet,settings.network).equals(networkAddress(settings.treasury,settings.network)));
    p.market=marketAccount(db,settings,p.wallet);
    p.orders=await currentOrderTransactions(db,settings,p.orders,read);
    return p;
  };
  const registrar=retired?null:createReferralRegistrar(db,settings,read,submitReferral);
  const app=http.createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://*.t.me; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' https: wss:; font-src 'self' data:; worker-src 'self' blob:; frame-src 'self' https:; form-action 'none'");
    try {
      const url=new URL(req.url,origin), external=decodeURIComponent(url.pathname), method=req.method;
      const path=base && external.startsWith(base+'/')?external.slice(base.length):external;
      const remainingMs=retired?0:Math.max(0,opensAt-Date.now());
      if(method==='GET'&&path==='/healthz'){db.prepare('SELECT 1').get();return json(res,200,{service:'durov-parts',ok:true});}
      if((method==='GET'||method==='HEAD')&&path==='/tonconnect-manifest.json'){
        res.setHeader('Access-Control-Allow-Origin','*');
        return json(res,200,{url:origin+base,name:settings.name+(base && !/testnet/i.test(settings.name)?' Testnet':''),iconUrl:origin+base+'/media/icon-192.png',termsOfUseUrl:origin+base+'/?view=terms',privacyPolicyUrl:origin+base+'/?view=privacy'});
      }
      if(method==='POST'&&path==='/telegram/webhook'){
        if(!bot) fail('Page not found.',404);
        if(!equal(req.headers['x-telegram-bot-api-secret-token'],webhookSecret)) fail('Access denied.',403);
        await bot(await readBody(req));return json(res,200,{ok:true});
      }
      if(path.startsWith('/api/')){
        if(method==='POST' && req.headers.origin!==origin) fail('Invalid request origin.',403);
        if(retired && method==='POST' && path==='/api/orders') fail(storefrontClosed,410);
        const launchInfo={remainingMs,referralShareBps:settings.referralShareBps};
        if(method==='GET' && path==='/api/launch')return json(res,200,launchInfo);
        const closed=(user,waitingSession)=>{
          const lang=languageTag((req.headers['accept-language']||'').split(/[,;]/)[0])||'ru';
          res.setHeader('Content-Language',lang);
          return json(res,403,{code:'launch_closed',error:launch.notice[lang],...launchInfo,
            ...(user && {invite:inviteLink(settings,user.code)}),...(waitingSession && {waitingSession})});
        };
        if(method==='POST'&&path==='/api/session'){
          const body=await readBody(req);const identity=telegramIdentity(body.initData,token);
          if (base) identity.start=identity.start?.startsWith('test_r_')?identity.start.slice(5):null;
          const user=register(db,identity);
          const waiting=body.waitForOpening===true;
          // Keep a verified visitor signed in when the countdown outlives Telegram's init data.
          // The same time gate still blocks every protected API request before opening.
          if(remainingMs && !earlyUsers.has(identity.id))return closed(user,waiting?createSession(db,user):null);
          const key=createSession(db,user);
          const cookie=origin.startsWith('https:')?'; Secure; SameSite=None; Partitioned':'; SameSite=Lax';
          res.setHeader('Set-Cookie',`dp_session=${key}; HttpOnly; Path=${base}/api; Max-Age=21600${cookie}`);return json(res,200,{ok:true,session:key,...(waiting && {remainingMs})});
        }
        const s=session(db,req);
        if(remainingMs && !earlyUsers.has(s?.user_id))return closed();
        const state=release();
        if(method==='GET'&&path==='/api/release')return json(res,200,state);
        if(method==='GET'&&path==='/api/voting') {
          return json(res,200,votingPage(db,settings,s && getUser(db,s.user_id)));
        }
        if(method==='GET'&&path==='/api/market') {
          const page=Number(url.searchParams.get('page')??0);
          if (!Number.isSafeInteger(page) || page<0 || page>1000) fail('Invalid page number.');
          return json(res,200,marketPage(db,settings,page));
        }
        if(method==='GET'&&path==='/api/holders'){
          const page=Number(url.searchParams.get('page')||0);if(!Number.isSafeInteger(page)||page<0||page>1000)fail('Invalid page number.');
          const holders=state.holdingsIndexedAt?publicHolders(db,state,page*25):[];
          return json(res,200,{holders:holders.slice(0,25),more:holders.length>25,indexedAt:state.holdingsIndexedAt});
        }
        if(!s)fail('Open the app in Telegram to sign in.',401);
        if(method==='GET'&&path==='/api/profile')return json(res,200,await userProfile(s.user_id,state));
        if(method==='POST'&&path==='/api/wallet/challenge'){
          const payload=random();db.prepare('UPDATE sessions SET challenge=?,challenge_expires=? WHERE hash=?').run(payload,unix()+300,s.hash);return json(res,200,{payload});
        }
        if(method==='POST'&&path==='/api/wallet/link'){
          if(!s.challenge||s.challenge_expires<=unix())fail('Request a new wallet connection.');const body=await readBody(req);const address=await walletIdentity(body,s.challenge,new URL(origin).host,address=>providerKey(address,{network:settings.network}),undefined,settings.network);
          linkWallet(db,s,address,s.challenge);activation?.prove(s.hash,address);void chat?.sync();return json(res,200,await userProfile(s.user_id,state));
        }
        if(method==='POST'&&path==='/api/wallet/unlink'){unlinkWallet(db,s.user_id);void chat?.sync();return json(res,200,{ok:true});}
        if(method==='POST'&&path==='/api/activation' && activation) {
          const body=await readBody(req);
          if(retired && !['status','admin-status'].includes(body.action)) fail(storefrontClosed,410);
          return json(res,200,await activation.handle(s,getUser(db,s.user_id),body));
        }
        if(method==='POST'&&path==='/api/public-name'){
          const {enabled}=await readBody(req);if(typeof enabled!=='boolean')fail('Use true or false for this setting.');
          db.prepare('UPDATE users SET public_name=? WHERE id=?').run(+enabled,s.user_id);
          return json(res,200,{ok:true,publicName:enabled});
        }
        if(method==='POST' && path==='/api/chat') {
          if (!chat) fail(chatUnavailable,409);
          return json(res,200,{url:await chat.link(s.user_id)});
        }
        if(method==='POST' && path==='/api/market') {
          const body=await readBody(req);
          if(retired && !['cancel','retry'].includes(body.action)) fail(storefrontClosed,410);
          return json(res,200,await marketAction(db,s.user_id,body,settings,read,registrar));
        }
        if(path==='/api/voting' && method==='POST') return json(res,200,await votingAction(db,s.user_id,await readBody(req),settings,read));
        if((path==='/api/rewards/withdraw' || path==='/api/market/withdraw') && method==='POST') {
          const empty=!req.headers['transfer-encoding'] && Number(req.headers['content-length']??0)===0;
          return json(res,200,await withdrawalQuote(db,s.user_id,empty?{}:await readBody(req),settings,read,path==='/api/market/withdraw'?'market':'referral'));
        }
        if(path==='/api/orders' && method==='GET') {
          const orders=listOrders(db,getUser(db,s.user_id),state);
          return json(res,200,{orders:await currentOrderTransactions(db,settings,orders,read)});
        }
        if(path==='/api/orders' && method==='POST') {
          const order=await createQuote(db,s.user_id,await readBody(req),settings,release,registrar,read);
          return json(res,200,order);
        }
        fail('Page not found.',404);
      }
      if(!['GET','HEAD'].includes(method))fail('Method not allowed.',405);
      if(base && (path==='/issue.html' || path==='/admin.html'))fail('Page not found.',404);
      const revision=url.searchParams.get('v');
      const versionedMedia=path.startsWith('/media/') && /^[a-f0-9]{24}$/.test(revision||'');
      const nft=path.startsWith('/nft/');
      let asset=versionedMedia?'/assets/'+revision+path:path==='/'?'/index.html':path;
      if (nft) {
        asset=path.slice(4);
        if (base && /^\/v4\/(collection|item-\d{1,3}|manifest)\.json$/.test(asset)) asset=asset.replace('/v4/','/studio-01/');
        else if (base && asset.startsWith('/legacy-v4/')) asset=asset.replace('/legacy-v4/','/v4/');
        if (asset==='/') asset='/collection.json';
        if (!base && /^\/(collection|manifest)\.json$/.test(asset)) asset='/governance-11'+asset;
        else if (!base && /^\/item-\d{1,3}\.json$/.test(asset)) asset='/puzzle-01'+asset;
      }
      const directory=nft?nftDir:dist;
      let file=resolve(directory,'.'+asset);
      const contentType=mime[extname(file)]||(extname(file)==='.tgs'?'application/gzip':null);
      if(!file.startsWith(directory+sep)||!contentType||!existsSync(file)||!statSync(file).isFile())fail('Page not found.',404);
      if(retired && !nft && asset==='/index.html') {
        const html=readFileSync(file,'utf8').replace('data-storefront-closed="false"','data-storefront-closed="true"');
        res.writeHead(200,{'Content-Type':contentType,'Content-Length':Buffer.byteLength(html),'Cache-Control':'no-store'});
        return res.end(method==='HEAD'?undefined:html);
      }
      if(remainingMs && !nft && extname(file)==='.html') {
        const gate=path==='/admin.html'?'launch-admin.page':path==='/issue.html'?'launch-issue.page':'launch-index.page';
        file=resolve(dist,gate);
      }
      if(nft || path==='/media/icon-192.png')res.setHeader('Access-Control-Allow-Origin','*');
      const oldMetadata=!base && settings.contractVersion===5 && settings.giftCommitment===editionCommitment &&
        settings.partsCollection && (path==='/nft/' || /^\/nft\/(collection|item-\d{1,3})\.json$/.test(path));
      if (oldMetadata) {
        const archived=JSON.parse(readFileSync(file,'utf8'));
        archived.name+=' (legacy V4)';
        archived.description='Archived V4 collection. Durov Parts now issues cards from '+primaryCollection+'. @durovparts_app';
        archived.durov_parts={...archived.durov_parts,status:'archived',currentCollection:primaryCollection};
        return json(res,200,archived);
      }
      const zipped=/\bbr\b/.test(req.headers['accept-encoding']||'') && existsSync(file+'.br');const source=zipped?file+'.br':file;
      if(zipped)res.setHeader('Content-Encoding','br');res.setHeader('Vary','Accept-Encoding');
      const immutable=asset.startsWith('/bundles/') || /^\/assets\/[a-f0-9]{24}\/media\//.test(asset);
      res.writeHead(200,{'Content-Type':contentType,'Content-Length':statSync(source).size,'Cache-Control':immutable?'public,max-age=31536000,immutable':nft?'public,max-age=0,must-revalidate':'no-store'});
      if(method==='HEAD')res.end();else createReadStream(source).on('error',()=>res.destroy()).pipe(res);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      const {status,lang,message}=publicError(error,req.headers['accept-language']);
      res.setHeader('Content-Language',lang);
      res.setHeader('Vary','Accept-Language');
      if ((error.code==='referral_pending' || error.code==='withdrawal_pending') && status===409) {
        res.setHeader('Retry-After','4');
        return json(res,status,{error:message,code:error.code,retryAfter:4});
      }
      if (error.code==='market_enable_required' && status===409) return json(res,status,{error:message,code:error.code});
      json(res,status,{error:message});
    }
  });
  app.once('close',()=>{void registrar?.stop();void chat?.stop();});
  app.requestTimeout=15000;app.headersTimeout=10000;return {app,db,registrar,chat,activation};
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {app,db,registrar,chat,activation}=createApp({launch:launchPlan});
  const controller=new AbortController();
  const indexing=monitorRelease(db,config,root,controller.signal,chat?.sync);
  const chatTimer=chat && setInterval(chat.sync,15000).unref();
  void chat?.sync();
  app.listen(Number(process.env.PORT||9482),'127.0.0.1',()=>console.log('Durov Parts ready'));
  const stop=()=>{
    if (controller.signal.aborted) return;
    controller.abort();
    if (chatTimer) clearInterval(chatTimer);
    const stopping=registrar?.stop();
    const stoppingChat=chat?.stop();
    app.close(async()=>{await Promise.all([indexing,stopping,stoppingChat]);db.close();});
  };
  // Reload all consumers of the pinned collection, including the holder group and registrar.
  if(activation && !config.partsCollection) void activation.wait(controller.signal,()=>{process.exitCode=75;stop();});
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
}
