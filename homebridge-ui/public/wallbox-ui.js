'use strict';
window.GivHomeWallbox={mount(){
 const el=id=>document.getElementById('wallbox-'+id);
 const email=el('email'),password=el('password'),panel=el('panel'),status=el('status');
 const secure=window.isSecureContext===true;
 function localPage(){
  try{
   const loc=window.location;
   const embedded=window.parent!==window&&['about:','blob:','data:'].includes(loc.protocol);
   const url=new URL(embedded?(loc.ancestorOrigins?.[0]||document.referrer||document.baseURI):loc.href);
   if(url.protocol!=='http:')return false;
   const h=url.hostname;
   return /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(h)&&/^\d+\.\d+\.\d+\.\d+$/.test(h)||
    h.endsWith('.local')||/^\[(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(h);
  }catch{return false}
 }
 const allowed=secure||localPage();
 el('local').hidden=secure||!allowed;
 const messages={
  off:'Wallbox is disconnected.',
  site:'Save one GivHome inverter configuration before connecting.',
  selection:'GivHome requires a Wallbox account with one charger.',
  failed:'Could not verify Wallbox. Check your sign-in details and connection.',
  busy:'Another connection check is running. Check status again shortly.'
 };
 const show=el('show');
 function reveal(on){
  password.type=on?'text':'password';
  show.textContent=on?'Hide':'Show';
  show.setAttribute?.('aria-pressed',String(on));
 }
 show.onclick=()=>reveal(password.type!=='text');
 let busy=false;
 async function send(action){
  if(busy)return;
  let credentials;
  if(action==='connect'){
   if(!allowed)return;
   if(!email.value.trim()||!email.checkValidity()||!password.value){
    status.textContent='Enter your Wallbox email and password.';return;
   }
   credentials=new TextEncoder().encode(JSON.stringify({email:email.value.trim(),password:password.value}));
  }
  reveal(false);password.value='';email.value='';busy=true;
  el('login').hidden=true;el('disconnect').hidden=true;el('actions').hidden=true;el('refresh').disabled=true;
  status.textContent='Checking Wallbox…';
  let result;
  try{
   const call=payload=>homebridge.request('/wallbox/control',payload);
   if(!credentials)result=await call({action});
   else{
    result=await call({action:'challenge'});
    if(result?.state==='ready'){
     const nacl=window.nacl, pair=nacl.box.keyPair(),nonce=nacl.randomBytes(24);
     try{
      const box=nacl.box(credentials,nonce,Uint8Array.from(result.publicKey),pair.secretKey);
      credentials.fill(0);
      result=await call({action,box:Array.from(box),nonce:Array.from(nonce),publicKey:Array.from(pair.publicKey)});
     }finally{pair.secretKey.fill(0)}
    }
   }
  }
  catch{result={state:'failed'}}
  finally{credentials?.fill(0);busy=false;el('refresh').disabled=false}
  const connected=result?.state==='connected';
  el('login').hidden=connected;
  email.disabled=password.disabled=show.disabled=el('connect').disabled=!allowed;
  el('disconnect').hidden=!connected;
  el('actions').hidden=!connected;el('actions').open=false;
  status.textContent=connected?(result.enabled?'Wallbox connected. Battery checks are on.':
   'Wallbox connected. To enable checks, open Intelligent Octopus Go in GivHome. Choose Charge, allow smart slot control and confirm Home/Load includes your charger. Tick Check Wallbox and save.'):
   !allowed?'Open Homebridge at its local home network address or use HTTPS to sign in.':
   messages[result?.state]||messages.failed;
 }
 el('connect').onclick=()=>send('connect');
 el('disconnect').onclick=()=>send('disconnect');
 el('refresh').onclick=()=>send('status');
 return {show(on){panel.hidden=!on;reveal(false);password.value='';email.value='';if(on)void send('status')}};
}};
