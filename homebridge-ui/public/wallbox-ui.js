'use strict';
window.GivHomeWallbox={mount(){
 const el=id=>document.getElementById('wallbox-'+id);
 const email=el('email'),password=el('password'),panel=el('panel'),status=el('status');
 const secure=window.isSecureContext===true;
 const messages={
  off:'Optional. Monitoring is off.',
  iog:'Enable and save Intelligent Octopus Go and EV evidence checks first.',
  site:'Save one GivHome inverter configuration before connecting.',
  selection:'This trial requires a Wallbox account with one charger.',
  failed:'Could not verify Wallbox. Check your sign-in details and connection.',
  busy:'Another connection check is running. Check status again shortly.'
 };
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
  password.value='';email.value='';busy=true;
  el('login').hidden=true;el('disconnect').hidden=true;el('refresh').disabled=true;
  status.textContent='Checking Wallbox…';
  let result;
  try{result=await homebridge.request('/wallbox/observation',payload)}
  catch{result={state:'failed'}}
  finally{busy=false;el('refresh').disabled=false}
  const connected=result?.state==='connected';
  el('login').hidden=connected||!secure;
  el('disconnect').hidden=!connected;
  status.textContent=connected?'Connected. Observation ends '+new Date(result.end).toLocaleString()+'. Check Flight Logs for measured readings.':
   !secure?'Open Homebridge over HTTPS or on localhost before entering Wallbox credentials.':
   messages[result?.state]||messages.failed;
 }
 el('connect').onclick=()=>send('connect');
 el('disconnect').onclick=()=>send('disconnect');
 el('refresh').onclick=()=>send('status');
 return {show(on){panel.hidden=!on;password.value='';email.value='';if(on)void send('status')}};
}};
