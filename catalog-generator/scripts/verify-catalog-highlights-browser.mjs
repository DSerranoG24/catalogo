import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { devToolsPort } from "./browser-port.mjs";
import { storeRead } from "./store-fixture.mjs";

const require = createRequire(import.meta.url), root = process.cwd();
const { WebSocket } = require('next/dist/compiled/ws');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-highlights-browser-'));
const baseline = process.argv.includes('--baseline');
const layoutSettings = process.argv.includes('--layout-settings');
const layoutSaves = [];

const id = '11111111-1111-4111-8111-111111111111';
const catalog = { id, publicId: id, name: 'Tienda local', slug: 'local', template: 'TECH', themePreset: null, active: true, archivedAt: null, logoUrl: null };
const products = Array.from({length: 48}, (_, i) => ({id:`22222222-2222-4222-8222-${String(i).padStart(12,'0')}`,catalogId:id,name:`Producto ${String(i).padStart(2,'0')}`,slug:`producto-${i}`,price:1000,stock:1,active:true,featured:false,needsCompletion:false,categoryId:null,category:null,images:[],description:null,brand:null,model:null,sku:null,salePrice:null,saleStartsAt:null,saleEndsAt:null}));
const banners = []; const reads = []; let next, chrome, socket, api; let seq = 0, stage = 'startup';
let failBannerUpload = false;
const pending = new Map(), scriptUrls = new Set(), errors = [];
const report = {success:false, productionAccess:false, realDatabase:false, baseline, checks:[], weights:{}};
const pause = ms => new Promise(r=>setTimeout(r,ms));
async function poll(work, timeout=15000) { const end=Date.now()+timeout; while(Date.now()<end){if(await work())return;await pause(60);}throw Error('TIMEOUT:'+stage); }
function command(method,params={}){const key=++seq;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(key);reject(Error('CDP_TIMEOUT:'+method));},15000);pending.set(key,{resolve:v=>{clearTimeout(timer);resolve(v);},reject});socket.send(JSON.stringify({id:key,method,params}));});}
async function evaluate(expression){const r=await command('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error('EVALUATION_FAILED:'+stage);return r.result.value;}
const click = text => evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===${JSON.stringify(text)});if(!b||b.disabled)return false;b.click();return true})()`);
const clickNamed = name => evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(e=>e.getAttribute('aria-label')===${JSON.stringify(name)});if(!b||b.disabled)return false;b.click();return true})()`);
const setInput = (selector,value) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('INPUT_MISSING');const proto=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
function weight(){let bytes=0,gzip=0;for(const url of scriptUrls){const file=path.join(root,'.next',new URL(url).pathname.replace('/_next/',''));if(fs.existsSync(file)){const data=fs.readFileSync(file);bytes+=data.length;gzip+=gzipSync(data).length;}}return {bytes,gzip,chunks:scriptUrls.size};}
try {
  const pem=execFileSync('C:/Program Files/Git/usr/bin/openssl.exe',['req','-x509','-newkey','rsa:2048','-nodes','-keyout','-','-out','-','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost'],{encoding:'utf8',stdio:['ignore','pipe','ignore'],windowsHide:true});
  const cert=pem.match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/)?.[0];
  const key=pem.match(/-----BEGIN (?:RSA )?PRIVATE KEY-----[^]*?-----END (?:RSA )?PRIVATE KEY-----/)?.[0];assert.ok(cert&&key);
  const ca=path.join(folder,'localhost-public-cert.pem');fs.writeFileSync(ca,cert);
  api=https.createServer({key,cert},async(req,res)=>{
    try {
      const url=new URL(req.url,'https://127.0.0.1:4339');reads.push({method:req.method,path:url.pathname,search:url.search});
      if(url.pathname==='/image.png'){res.writeHead(200,{'Content-Type':'image/png'});return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'));}
      const reply=(body,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
      if(req.method==='GET'){
        const read=storeRead(url.pathname.replace('/api',''),url.searchParams,catalog,products);if(read)return reply(read);
        if(url.pathname===`/api/catalogs/${id}/banners`)return reply({banners});
      }
      const chunks=[];for await(const c of req)chunks.push(c);const bytes=Buffer.concat(chunks);
      const multipart=req.headers['content-type']?.startsWith('multipart/form-data');
      const data=multipart?Object.fromEntries(await new Request('http://localhost',{method:'POST',headers:{'Content-Type':req.headers['content-type']},body:bytes}).formData()):bytes.length?JSON.parse(bytes):{};
      if(catalog.archivedAt)return reply({message:'Reactiva el catálogo antes de gestionar sus anuncios.'},409);
      if(layoutSettings&&url.pathname===`/api/catalogs/${id}`&&req.method==='PUT'){layoutSaves.push(data);Object.assign(catalog,data);return reply({success:true});}
      const bannerBase=`/api/catalogs/${id}/banners`;
      if(url.pathname===bannerBase+'/order'){if(data.ids.length!==banners.length)return reply({message:'Incluye todos los banners del catálogo una sola vez.'},400);banners.sort((a,b)=>data.ids.indexOf(a.id)-data.ids.indexOf(b.id));banners.forEach((b,i)=>b.position=i);return reply({success:true});}
      if(url.pathname.startsWith(bannerBase)){
        if(req.method==='POST'&&failBannerUpload)return reply({message:'La subida de prueba falló. Reintenta sin perder tus datos.'},400);
        const banner=banners.find(b=>b.id===url.pathname.split('/').pop());
        if(req.method==='DELETE'){banners.splice(banners.indexOf(banner),1);return reply({success:true});}
        if(req.method==='POST'&&banners.length>=3)return reply({message:'Solo puedes guardar tres banners.'},409);
        const row=banner??{id:`33333333-3333-4333-8333-${String(banners.length+1).padStart(12,'0')}`,position:banners.length,active:true,subtitle:null,imagePath:'fixture/image.png',imageUrl:'https://127.0.0.1:4339/image.png'};
        for(const field of ['title','subtitle','linkType','linkValue'])if(field in data)row[field]=data[field];
        if('active'in data)row.active=data.active===true||data.active==='true';
        if(!banner)banners.push(row);return reply({success:true,banner:row},banner?200:201);
      }
      return reply({message:'Ruta de prueba no encontrada'},404);
    } catch {res.writeHead(500);res.end('{}');}
  });api.listen(4339,'127.0.0.1');await once(api,'listening');
  next=spawn(process.execPath,[require.resolve('next/dist/bin/next'),'start','--hostname','127.0.0.1','--port','4338'],{cwd:root,env:{...process.env,CATALOG_API_URL:'https://127.0.0.1:4339/api',NEXT_PUBLIC_CATALOG_API_URL:'https://127.0.0.1:4339/api',NODE_EXTRA_CA_CERTS:ca},windowsHide:true,stdio:['ignore','pipe','pipe']});next.stdout.resume();next.stderr.resume();
  await poll(async()=>{try{return(await fetch('http://localhost:4338/login')).ok;}catch{return false;}});
  const executable=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(f=>fs.existsSync(f));assert.ok(executable);
  chrome=spawn(executable,['--headless=new','--disable-gpu','--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check','--allow-insecure-localhost','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${path.join(folder,'profile')}`,'about:blank'],{windowsHide:true,stdio:'ignore'});
  const portFile=path.join(folder,'profile','DevToolsActivePort');await poll(()=>devToolsPort(portFile));const port=devToolsPort(portFile);
  const target=(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p=>p.type==='page');assert.ok(target);
  socket=new WebSocket(target.webSocketDebuggerUrl);await once(socket,'open');
  socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);if(m.error)p?.reject(Error('CDP_FAILED:'+m.error.message));else p?.resolve(m.result);}else if(m.method==='Network.responseReceived'&&m.params.type==='Script'&&m.params.response.url.includes('/_next/'))scriptUrls.add(m.params.response.url);else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);});
  await command('Runtime.enable');await command('Page.enable');await command('Network.enable');
  await command('Network.setBlockedURLs',{urls:['*accounts.google.com/*','*fonts.googleapis.com/*','*fonts.gstatic.com/*']});
  await command('Network.setCookie',{name:'catalogo_session',value:'synthetic-local-session',url:'http://localhost:4338/',httpOnly:true,sameSite:'Lax'});
  await command('Page.addScriptToEvaluateOnNewDocument',{source:`if(location.hostname==='localhost')localStorage.setItem('catalogo-session',JSON.stringify({user:{id:'local-test-user',email:'test@example.invalid',name:null}}))`});
  stage='workspace';await command('Page.navigate',{url:`http://localhost:4338/dashboard/catalogo`});
  await poll(()=>evaluate(`document.querySelectorAll('[data-store-row]').length===24`));await pause(150);
  report.weights.initial=weight();
  stage='settings';assert.equal(await click('Diseño'),true);await poll(()=>evaluate(`Boolean([...document.querySelectorAll('h3')].find(e=>e.textContent==='Información del negocio'))`));await pause(300);
  report.weights.settings=weight();
  if(layoutSettings){
    await command('Accessibility.enable');
    for(const width of [320,390,768,1024,1440]){
      stage='layout-settings:'+width;await command('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<500});
      assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
      await evaluate('window.__layoutForm=document.querySelector("form");true');
      await setInput('form input[required][maxlength="100"]','Layout draft '+width);
      for(const layout of ['sidebar','sidebar-compact',null]){
        const selector='input[name="catalog-layout"][value="'+(layout??'')+'"]';
        const count=layoutSaves.length;await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);assert.equal(layoutSaves.length,count);
        assert.equal(await evaluate(`document.querySelector('form input[required][maxlength="100"]').value`),'Layout draft '+width);
        await evaluate('document.querySelector("form button[type=submit]").click()');await poll(()=>layoutSaves.length===count+1);await poll(()=>evaluate('!document.querySelector("form button[type=submit]").disabled'));
        assert.equal(layoutSaves.at(-1).layoutPreset,layout);assert.equal(layoutSaves.at(-1).name,'Layout draft '+width);assert.equal(layoutSaves.at(-1).themePreset,null);
        assert.ok(await evaluate('window.__layoutForm===document.querySelector("form")'));
      }
      await evaluate(`document.querySelector('input[name="catalog-layout"][value=""]').focus()`);
      await command('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await command('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
      await poll(()=>evaluate(`document.querySelector('input[name="catalog-layout"][value="sidebar"]').checked`));
      assert.ok(await evaluate('parseFloat(getComputedStyle(document.activeElement.closest("label")).outlineWidth)>=2'));
      const {nodes}=await command('Accessibility.getFullAXTree');const radios=nodes.filter(n=>n.role?.value==='radio'&&/Cl|Lateral/.test(n.name?.value??''));assert.ok(radios.length>=3);
    }
    report.checks.push('layout selector: 15 saves, explicit null, draft-only selection, native arrows, visible focus, accessibility tree, preserved form/name/theme at five widths');
    assert.deepEqual(errors,[]);
  }
  if(!baseline&&!layoutSettings){
    stage='banner-create-and-failure';
    await evaluate(`(()=>{const e=[...document.querySelectorAll('label')].find(e=>e.textContent.trim().startsWith('Descripción del negocio')).querySelector('textarea');e.dataset.testDraft='true';Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Borrador de negocio sin guardar');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    assert.equal(await click('Banners y destacados'),true);await poll(()=>evaluate(`Boolean([...document.querySelectorAll('button')].find(e=>e.textContent==='Agregar banner'&&!e.disabled))`));
    assert.equal(await click('Agregar banner'),true);await poll(()=>evaluate(`Boolean(document.querySelector('form[aria-label="Nuevo banner"]'))`));
    const editor='form[aria-label="Nuevo banner"]';
    await setInput(editor+' input[name="title"]','Anuncio Uno');await setInput(editor+' input[name="linkValue"]','https://example.invalid/oferta');
    await evaluate(`(async()=>{const c=document.createElement('canvas');c.width=3000;c.height=1500;c.getContext('2d').fillRect(0,0,c.width,c.height);const blob=await new Promise(r=>c.toBlob(r,'image/png'));const d=new DataTransfer();d.items.add(new File([blob],'banner.png',{type:'image/png'}));const input=document.querySelector('form[aria-label="Nuevo banner"] input[type="file"]');input.files=d.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await poll(()=>evaluate(`Boolean(document.querySelector('[data-banner-preview] img'))&&!document.querySelector('main').textContent.includes('Preparando imagen')`));
    const ratio=await evaluate(`(()=>{const r=document.querySelector('[data-banner-preview]').getBoundingClientRect();return r.width/r.height})()`);assert.ok(Math.abs(ratio-16/9)<0.02);
    await poll(()=>evaluate(`document.querySelector('[data-banner-preview] img')?.naturalWidth===2400`));
    const postsBefore=reads.filter(r=>r.method==='POST'&&r.path.endsWith('/banners')).length;
    await setInput(editor+' input[name="linkValue"]','javascript:alert(1)');await click('Guardar banner');await pause(100);
    assert.equal(reads.filter(r=>r.method==='POST'&&r.path.endsWith('/banners')).length,postsBefore);
    await setInput(editor+' input[name="linkValue"]','https://example.invalid/oferta');
    failBannerUpload=true;assert.equal(await click('Guardar banner'),true);await poll(()=>evaluate(`document.querySelector('main').textContent.includes('La subida de prueba falló')`));
    assert.equal(await evaluate(`document.querySelector('form[aria-label="Nuevo banner"] input[name="title"]').value`),'Anuncio Uno');
    assert.equal(await evaluate(`document.querySelector('form[aria-label="Nuevo banner"] input[name="linkValue"]').value`),'https://example.invalid/oferta');
    failBannerUpload=false;assert.equal(await click('Guardar banner'),true);await poll(()=>banners.length===1);await poll(()=>evaluate(`!document.querySelector('form[aria-label="Nuevo banner"]')`));
    assert.equal(reads.filter(r=>r.method==='PUT'&&r.path===`/api/catalogs/${id}`).length,0);
    assert.equal(await evaluate(`document.querySelector('textarea[data-test-draft]')?.value`),'Borrador de negocio sin guardar');
    report.weights.editor=weight();report.checks.push('banner compression, 16:9 preview, failed upload retains draft, save never submits business form');
    stage='banner-order-status-delete';
    banners.push({id:'33333333-3333-4333-8333-000000000002',title:'Anuncio Dos',subtitle:null,linkType:'EXTERNAL',linkValue:'https://example.invalid',position:1,active:false,imagePath:'fixture/image.png',imageUrl:'https://127.0.0.1:4339/image.png'});
    await poll(()=>click('Productos'));await poll(()=>click('Banners y destacados'));await poll(()=>evaluate(`Boolean(document.querySelector('button[aria-label="Subir Anuncio Dos"]'))`));
    await evaluate(`document.querySelector('button[aria-label="Subir Anuncio Dos"]').focus()`);
    await command('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});await command('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
    await poll(()=>banners[0].title==='Anuncio Dos');
    await poll(()=>clickNamed('Desactivar Anuncio Uno'));await poll(()=>banners.find(b=>b.title==='Anuncio Uno')?.active===false);
    await poll(()=>clickNamed('Activar Anuncio Uno'));await poll(()=>banners.find(b=>b.title==='Anuncio Uno')?.active===true);
    const broken=banners.find(b=>b.title==='Anuncio Uno');broken.linkType='PRODUCT';broken.linkValue='44444444-4444-4444-8444-444444444444';
    await poll(()=>clickNamed('Desactivar Anuncio Uno'));await poll(()=>broken.active===false);
    await poll(()=>clickNamed('Editar Anuncio Uno'));await poll(()=>evaluate(`Boolean(document.querySelector('form[aria-label="Editar banner"]'))`));
    await setInput('input[name="productSearch"]','Producto');
    await poll(()=>evaluate(`Boolean([...document.querySelectorAll('button')].find(b=>b.textContent==='Producto 00'))`));
    await poll(()=>click('Producto 00'));await poll(()=>click('Guardar banner'));await poll(()=>evaluate(`!document.querySelector('form[aria-label="Editar banner"]')`));
    assert.equal(broken.linkValue,products[0].id);
    assert.ok(reads.some(r=>r.path==='/api/store/products'&&r.search.includes('q=Producto')));
    await poll(()=>clickNamed('Editar Anuncio Uno'));await poll(()=>evaluate(`Boolean(document.querySelector('form[aria-label="Editar banner"]'))`));
    await poll(()=>click('Cancelar banner'));
    await poll(()=>clickNamed('Eliminar Anuncio Dos'));await poll(()=>evaluate(`Boolean(document.querySelector('[role="alertdialog"]'))`));
    await poll(()=>click('Eliminar banner'));await poll(()=>banners.length===1);await poll(()=>evaluate(`!document.querySelector('[role="alertdialog"]')`));
    report.checks.push('banner order includes inactive banner; edit/cancel, activate, deactivate and confirmed deletion');
    banners.push(...[2,3].map(n=>({id:`33333333-3333-4333-8333-${String(n+5).padStart(12,'0')}`,title:`Extra ${n}`,subtitle:null,linkType:'EXTERNAL',linkValue:'https://example.invalid',position:n-1,active:false,imagePath:'fixture/image.png',imageUrl:'https://127.0.0.1:4339/image.png'})));
    banners.forEach((b,i)=>b.position=i);
    await poll(()=>click('Productos'));await poll(()=>click('Banners y destacados'));await poll(()=>evaluate(`document.querySelector('main').textContent.includes('3 de 3 banners')`));
    assert.ok(await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Agregar banner').disabled`));
    banners.splice(1);await poll(()=>click('Productos'));await poll(()=>click('Banners y destacados'));await poll(()=>evaluate(`document.querySelector('main').textContent.includes('1 de 3 banners')`));
    report.checks.push('three-banner UI limit; broken product destination can be disabled without sending a new destination');
    stage='viewport-keyboard';
    for(const width of [320,390,1024,1440]){
      await command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<500});await pause(100);
      const layout=await evaluate(`({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth})`);assert.ok(layout.scroll<=layout.width+1,JSON.stringify({width,...layout}));
      await click('Agregar banner');await poll(()=>evaluate(`Boolean(document.querySelector('form[aria-label="Nuevo banner"]'))`));
      assert.equal(await evaluate(`document.activeElement?.name`),'title');
      await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
      assert.equal(await evaluate(`document.activeElement?.name`),'subtitle');
      await click('Cancelar banner');await pause(50);
      assert.equal(await evaluate(`document.activeElement?.textContent`),'Agregar banner');
    }
    report.checks.push('320/390/1024/1440 no horizontal overflow; keyboard Tab and focus return');
    stage='archived-controls';catalog.archivedAt=new Date().toISOString();
    await command('Page.reload');await poll(()=>evaluate(`document.querySelector('main')?.textContent.includes('Publica la tienda para cambiar sus banners.')`));
    assert.ok(await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Agregar banner').disabled`));
    report.checks.push('an archived store disables banner management');
    assert.deepEqual(errors,[]);
  }
  report.success=true;
} catch(error){report.failedStage=stage;report.error=error instanceof Error?error.message:'CHECK_FAILED';}
finally{
  if(socket?.readyState===WebSocket.OPEN)socket.close();if(chrome)chrome.kill();if(next)next.kill();if(api)await new Promise(resolve=>api.close(resolve));
  report.browserErrors=errors;console.log(JSON.stringify(report,null,2));
  const resolved=path.resolve(folder);assert.ok(resolved.startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(resolved).startsWith('catalog-highlights-browser-'));
  try{fs.rmSync(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:200});}catch{report.profileCleanupPending=true;}
  if(!report.success)process.exitCode=1;
}
