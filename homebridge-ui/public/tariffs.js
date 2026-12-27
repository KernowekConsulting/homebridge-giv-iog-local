'use strict';
window.GivHomeTariffs={
  mount(read,apply){
    const box=document.getElementById('gh-finder'),msg=document.getElementById('gh-pair');
    const rates=document.getElementById('gh-rates');
    const holiday=['holidayImportTariff','holidayExportTariff'];
    const guard=['eveningImportTariff','eveningAgileExportTariff'];
    const normal=x=>typeof x==='string'?x.trim().toUpperCase():'';
    const label=code=>{
      const name=code.slice(5,-2);
      if(name.startsWith('AGILE-OUTGOING-'))return 'Agile Outgoing';
      if(/^(IOG|INTELLI)-/.test(name)&&!name.includes('FLUX'))return 'Intelligent Octopus Go';
      return name.replaceAll('-',' ');
    };
    let visible=false,revision=0,timer,started=false;
    const filled=new Map(),discarded=new Map();
    function render(){
      const c=read();
      box.hidden=!visible||!c.octopusAccountNumber?.trim()||!c.octopusApiKey?.trim();
    }
    async function check(id){
      const c=read(),account=c.octopusAccountNumber.trim(),key=c.octopusApiKey.trim();
      try{
        const {buy,sell}=await homebridge.request('/octopus/tariffs',{account,key});
        if(id!==revision)return;
        const now=read();
        if(![buy,sell].every(x=>typeof x==='string'&&/^E-1R-[A-Z0-9-]{2,75}-[A-P]$/.test(x))||
           buy.at(-1)!==sell.at(-1)||/OUTGOING|EXPORT/.test(buy)||!/OUTGOING|EXPORT/.test(sell))throw Error();
        const agile=/^E-1R-AGILE-OUTGOING-\d{2}-\d{2}-\d{2}-[A-P]$/.test(sell);
        const changes={},notes=[];
        const pair=[buy,sell];
        // A blank holiday field inherits the corresponding evening tariff.
        // Never replace an existing choice or combine two different pairs.
        function populate(keys,name){
          const existing=keys.map((k,i)=>normal(now[k]||(keys===holiday&&now[guard[i]])));
          if(existing.some((v,i)=>v&&v!==pair[i])){
            notes.push('Your tariffs in '+name+' differ from these. Check them before saving.');
            return;
          }
          keys.forEach((k,i)=>{if(!normal(now[k]))changes[k]=pair[i];});
        }
        populate(holiday,'Holiday Mode');
        if(agile)populate(guard,'Evening Excess Export');
        else notes.push('Profit Guard needs Agile Outgoing.'+(now.eveningAgileProfitGuard?' Check your evening export settings.':''));
        if(Object.keys(changes).length){
          for(const [k,v] of Object.entries(changes)){discarded.delete(k);filled.set(k,v);}
          await apply(changes);
          if(id!==revision)return;
          notes.push('Select Save to keep these tariffs in GivHome.');
        }
        document.getElementById('gh-buy').textContent=label(buy);
        document.getElementById('gh-sell').textContent=label(sell);
        rates.hidden=false;
        msg.textContent=notes.join('\n');
      }catch{
        if(id===revision)msg.textContent='We couldn’t confirm both tariffs. Check your Octopus account or enter the codes yourself.';
      }
    }
    function start(delay){
      render();
      if(box.hidden||started)return;
      started=true;
      msg.textContent='Checking your Octopus tariffs…';
      const id=revision;
      if(delay)timer=setTimeout(()=>check(id),600);
      else void check(id);
    }
    return {
      show(on){visible=on;start(false);},
      edit(next,accountChanged){
        // Discard only suggestions from this open editor when the account changes.
        // The renderer can repeat the previous values while the user types.
        for(const [k,v] of discarded){
          if(next[k]===v)delete next[k];
          else discarded.delete(k);
        }
        for(const [k,v] of filled){
          if(next[k]!==v)filled.delete(k);
          else if(accountChanged){discarded.set(k,v);delete next[k];}
        }
        if(accountChanged){
          revision++;clearTimeout(timer);started=false;rates.hidden=true;filled.clear();msg.textContent='';
        }
      },
      reset(){start(true);}
    };
  }
};
