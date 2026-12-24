'use strict';
window.GivHomeWallbox={mount(){
 const el=id=>document.getElementById('wallbox-'+id);
 const email=el('email'),password=el('password'),panel=el('panel'),status=el('status');
 const secure=window.isSecureContext===true;
 const messages={
  off:'Wallbox is disconnected.',
  iog:'Save IOG charge mode, EV evidence, charger load and Wallbox control first.',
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
  const payload={action};
  if(action==='connect'){
   if(!secure)return;
   if(!email.value.trim()||!email.checkValidity()||!password.value){
    status.textContent='Enter your Wallbox email and password.';return;
   }
   payload.email=email.value.trim();payload.password=password.value;
  }
  reveal(false);password.value='';email.value='';busy=true;
  el('login').hidden=true;el('disconnect').hidden=true;el('refresh').disabled=true;
  status.textContent='Checking Wallbox…';
  let result;
  try{result=await homebridge.request('/wallbox/control',payload)}
  catch{result={state:'failed'}}
  finally{busy=false;el('refresh').disabled=false}
  const connected=result?.state==='connected';
  el('login').hidden=connected;
  email.disabled=password.disabled=show.disabled=el('connect').disabled=!secure;
  el('disconnect').hidden=!connected;
  status.textContent=connected?'Connected. Wallbox checks apply when IOG battery control is enabled.':
   !secure?'Open Homebridge over HTTPS or on localhost before entering Wallbox credentials.':
   messages[result?.state]||messages.failed;
 }
 el('connect').onclick=()=>send('connect');
 el('disconnect').onclick=()=>send('disconnect');
 el('refresh').onclick=()=>send('status');
 return {show(on){panel.hidden=!on;reveal(false);password.value='';email.value='';if(on)void send('status')}};
}};
