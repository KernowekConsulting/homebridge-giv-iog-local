'use strict';

(function () {
  const status = document.getElementById('givhome-config-status');
  let passthrough = [];

  homebridge.addEventListener('ready', async () => {
    try {
      const blocks = await homebridge.getPluginConfig();
      const pluginSchema = await homebridge.getPluginConfigSchema();
      // Only change the way visible, bounded whole numbers are displayed.
      // Keep Homebridge's min/max checks and enforce whole numbers on Save.
      const numbers=new Map();
      function numberBoxes(nodes){
        for(const node of nodes){
          if(node?.items)numberBoxes(node.items);
          const key=typeof node==='string'?node:node?.key;
          const field=pluginSchema.schema?.properties?.[key];
          if(!key||key.startsWith('marstek')||(field?.type!=='integer'&&!(field?.type==='number'&&field.multipleOf))||field.enum||
             !Number.isFinite(field.minimum)||!Number.isFinite(field.maximum))continue;
          numbers.set(key,field);
          const {multipleOf,...display}=field;
          pluginSchema.schema.properties[key]={...display,type:'number'};
        }
      }
      numberBoxes(pluginSchema.form||[]);
      const known = new Set(Object.keys((pluginSchema.schema && pluginSchema.schema.properties) || {}));
      passthrough = (blocks || []).map((block) => Object.fromEntries(Object.entries(block)
        .filter(([key]) => !known.has(key) && !['platform', 'accessory', '_bridge'].includes(key))));
      const prepared = Array.isArray(blocks) && blocks.length > 0
        ? blocks.map((block) => GivHomeConfigMigration.migrateExistingConfig(block).config)
        : [{}];
      if (Array.isArray(blocks) && blocks.length > 0) await homebridge.updatePluginConfig(prepared);
      status.textContent = '';
      status.hidden = true;

      // Use the same schema renderer as Homebridge, but keep its working copy
      // separate from the parent's config object. The stock embedded form
      // deletes properties it does not recognise before Save; older GivHome
      // versions and owner-managed extensions may legitimately have such
      // properties. Reconcile every edit back into the parent while retaining
      // those values, then leave Homebridge's normal outer Save button and
      // restart prompt in control.
      let current = prepared[0];
      const options=pluginSchema.form.find(s=>s.title==='Holiday Mode')?.items[1]?.items
        ?.find(s=>s.items?.includes('holidayVenusEnabled'))?.items[1];
      // Never hide an existing override from someone reviewing the trip.
      if(options&&(current.holidayDualReserveSoc!=null||
        (current.holidayVenusEfficiencyPercent??78)!==78))options.expanded=true;
      const dates=window.GivHomeDates;
      if(dates){
        for(const key of ['holidayFrom','holidayThrough']){
          if(current[key])current[key]=dates.display(current[key],key==='holidayThrough');
        }
      }
      function validSettings(){
        const alert=document.getElementById('gh-invalid');
        if(!alert)return true;
        try{
          if(current.powerUpStandalone===true&&current.powerUpBatteryControl===true)
            throw Error('Two Power Up options were saved. Switch Power Up charging off, then on again to use your current setup. Save your changes.');
          if(current.holidayEnabled&&dates)dates.range(current);
          for(const [key,field] of numbers){
            const value=current[key];
            if(value==null||value===blocks?.[0]?.[key])continue;
            const step=field.multipleOf||1;
            if(!Number.isFinite(value)||value<field.minimum||value>field.maximum||
               Math.abs(value/step-Math.round(value/step))>1e-7)
              throw Error(field.title+' needs '+(step===1?'a whole number':'a number in steps of '+step)+' from '+field.minimum+' to '+field.maximum+'.');
          }
          alert.hidden=true;
          return true;
        }catch(e){
          alert.textContent=e.message;
          alert.hidden=false;
          return false;
        }
      }
      let form,marstekSectionActive=false;
      const panel = document.createElement('section');
      panel.hidden = !(current.marstekIntegrationEnabled === true || (current.marstekIntegrationEnabled !== false && current.marstekDevices?.length));
      panel.className = 'card mt-3 p-3 givhome-venus-setup';
      panel.innerHTML = '<h5>Venus Gateway connection</h5><p class="small">Reads the Gateway and checks its serial. No device settings are changed.</p><button type="button" class="btn btn-primary">Test Gateway connection</button><p class="mt-2" role="status" aria-live="polite"></p><button type="button" class="btn btn-secondary" disabled>Download connection report</button>';
      const commissioningUi=typeof window!=='undefined'&&window.GivHomeCommissioning?window.GivHomeCommissioning.mount(current):null;
      if(commissioningUi)panel.hidden=true;else document.body.appendChild(panel);
      const plainStatus=document.createElement('p');plainStatus.setAttribute('role','status');panel.appendChild(plainStatus);
      const refreshStatus=async()=>{if(panel.hidden)return;try{const state=await homebridge.request('/marstek/status');plainStatus.textContent=state.title+'. '+state.detail;}catch{plainStatus.textContent='Waiting for the battery.';}};
      let statusTimer;const scheduleStatus=()=>{if(panel.hidden){clearInterval(statusTimer);statusTimer=null;}else{refreshStatus();if(!statusTimer)statusTimer=setInterval(refreshStatus,5000);}};scheduleStatus();if(typeof window!=='undefined')window.addEventListener('unload',()=>clearInterval(statusTimer));
      const buttons = panel.querySelectorAll('button'), reportStatus = panel.querySelector('[role="status"]');
      let report = null, settingsRevision = 0;
      buttons[0].onclick = async () => {
        const revision = settingsRevision;
        buttons[0].disabled = true; buttons[1].disabled = true; report = null;
        reportStatus.textContent = 'Checking Gateway…';
        try {
          const result = await homebridge.request('/marstek/gateway-test', { marstekGatewayHost: current.marstekGatewayHost, marstekGatewaySerial: current.marstekGatewaySerial });
          if(revision !== settingsRevision)return;
          report = result;
          reportStatus.textContent = 'Gateway serial verified at ' + new Date(report.observedAtMs).toLocaleTimeString() + '.';
          buttons[1].disabled = false;
        } catch(error) { if(revision === settingsRevision)reportStatus.textContent = 'Gateway not verified: ' + (error.message || String(error)); }
        finally { buttons[0].disabled = false; }
      };
      buttons[1].onclick = () => {
        if(!report)return;
        const { serial, ...redacted } = report;
        const url = URL.createObjectURL(new Blob([JSON.stringify(redacted, null, 2)], {type:'application/json'}));
        const link = document.createElement('a');link.href=url;link.download='givhome-gateway-check.json';link.click();URL.revokeObjectURL(url);
      };
      const hasVenus=()=>current.marstekIntegrationEnabled===true &&
        Array.isArray(current.marstekDevices) && current.marstekDevices.some(d=>
          d && d.enabled!==false && typeof d.host==='string' && d.host.trim());
      const venusOnly=new Set(['holidayVenusEnabled','holidayDualReserveSoc','holidayVenusEfficiencyPercent','powerUpBatteryControl']);
      const directOnly=new Set(['powerUpStandalone','powerUpWholeHome','powerUpSiteLimitW','powerUpNoEv']);
      const hiddenSetting=k=>k.startsWith('marstek')||(!hasVenus()&&venusOnly.has(k))||
        (hasVenus()&&directOnly.has(k));
      const onFormChange = async (formData,{fromMarstek=false}={}) => {
        if(!fromMarstek){formData={...formData};for(const key of Object.keys({...formData,...current}).filter(hiddenSetting)){if(Object.hasOwn(current,key))formData[key]=current[key];else delete formData[key];}}
        formData=GivHomeConfigMigration.migrateExistingConfig(formData).config;
        // Only an explicit edit of the visible option can replace the old choice.
        // A form can keep returning the old hidden value after this edit.
        if(!fromMarstek){
          const [visible,hidden]=hasVenus()?['powerUpBatteryControl','powerUpStandalone']:['powerUpStandalone','powerUpBatteryControl'];
          if(typeof formData[visible]==='boolean' && formData[visible]!==current[visible] &&
             (formData[visible]===true || current[visible]===true))formData[hidden]=false;
        }
        const accountChanged=current.octopusApiKey!==formData.octopusApiKey||current.octopusAccountNumber!==formData.octopusAccountNumber;
        finder?.edit(formData,accountChanged);
        current = formData;
        updateTabLabel();
        if(accountChanged)finder?.reset();
        if(commissioningUi)commissioningUi.update(current);panel.hidden = commissioningUi?true:!marstekSectionActive||current.marstekIntegrationEnabled !== true; settingsRevision++; scheduleStatus(); report = null; buttons[1].disabled = true; reportStatus.textContent = "Settings changed; test again to verify this Gateway.";
        const merged = [{ ...(passthrough[0] || {}), ...formData }];
        for (let index = 1; index < prepared.length; index += 1) {
          merged.push({ ...(passthrough[index] || {}), ...prepared[index] });
        }
        homebridge.disableSaveButton();
        try { await homebridge.updatePluginConfig(merged); }
        finally { if(validSettings()&&marstekUi.valid())homebridge.enableSaveButton();else homebridge.disableSaveButton(); }
      };
      const tabs=document.getElementById('givhome-settings-tabs'),mainTab=document.getElementById('givhome-main-tab'),marstekTab=document.getElementById('givhome-marstek-tab');
      const marstekUi=window.GivHomeMarstekSettings.mount(()=>current,onFormChange);
      const marstekSection=pluginSchema.form.find(section=>section.title==='Marstek Integration');
      const wallbox=window.GivHomeWallbox?.mount();
      const wbTab=document.getElementById('givhome-wallbox-tab');
      const finder=window.GivHomeTariffs?.mount(()=>current,async changes=>{
        await onFormChange({...current,...changes});
        if(form)selectSection(false);
      });
      function updateTabLabel(){
        marstekTab.textContent=hasVenus()?'Marstek':'Add-ons';
      }
      function mainSchema(){
        // The standard schema also serves standalone Homebridge forms.
        // In our tabbed editor keep one account, independent of any feature.
        function shared(items){
          return items.flatMap(item=>{
            const key=item?.key||item;
            if(key==='octopusAccountNumber'||key==='octopusApiKey'||key==='powerUpBatteryControl')return [];
            if(!item?.items)return [item];
            const children=shared(item.items);
            return children.length?[{...item,items:children}]:[];
          });
        }
        const sections=shared(pluginSchema.form.filter(section=>section!==marstekSection));
        if(current.inverterHost&&current.inverterSerial&&sections[0]?.title==='GivEnergy Setup')
          sections[0].expanded=false;
        const iog=sections.findIndex(section=>section.title==='Intelligent Octopus Go');
        const account={type:'fieldset',title:'Octopus account',expandable:true,expanded:false,
          description:current.octopusAccountNumber?.trim()&&current.octopusApiKey?.trim()
            ?'GivHome uses this account for smart slots, Power Up and tariff checks. Open to edit your details.'
            :'Enter your account number and API key here once for smart slots, Power Up and tariff checks. You can skip this if you don’t use Octopus.',
          items:['octopusAccountNumber',{key:'octopusApiKey',type:'password'}]};
        if(iog>=0)sections.splice(1,0,account,...sections.splice(iog,1));
        else sections.splice(1,0,account);
        // Keep setup instructions beside the controls they describe.
        const power=sections.find(section=>section.title==='Octopus Power Up');
        const chargingOption=hasVenus()?'powerUpBatteryControl':'powerUpStandalone';
        power.items=power.items.filter(item=>item!=='powerUpAxle').map(item=>
          item?.items?.includes('powerUpOptimise')?{...item,condition:{
            functionBody:'return (model.holidayEnabled === true || (model.enableEveningExcessExport === true && model.eveningAgileProfitGuard === true && (model.optimiserMode === "standard" || model.optimiserMode === "aggressive"))) && model.'+chargingOption+' === true;'
          }}:item);
        power.items.push({type:'fieldset',title:'Axle events',expandable:true,
          expanded:current.powerUpAxle===true,items:['powerUpAxle']});
        const forecast=sections.find(x=>x.title==='Predicted Solar');
        const panels=sections.findIndex(x=>x.title==='Predicted Solar — panels and location');
        if(forecast&&panels>=0){
          const [panel]=sections.splice(panels,1);
          forecast.items.push({...panel,title:'Panels and location',
            condition:{functionBody:'return model.enablePredictedSolar === true;'}});
        }
        if(hasVenus()){
          const properties={...pluginSchema.schema.properties};
          power.description='Join a session in the Octopus app first. GivHome checks grid import at your Gateway.';
          power.items=power.items.filter(item=>item!=='powerUpStandalone'&&!item?.items?.includes('powerUpWholeHome'));
          if(current.powerUpStandalone===true)power.expanded=true;
          power.items.unshift({type:'div',notitle:true,
            condition:{functionBody:'return model.enableOctopusSmartWindows === true || model.powerUpBatteryControl === true;'},
            items:['powerUpBatteryControl']});
          power.items.splice(1,0,{type:'fieldset',title:'What you need for Power Up',
            expandable:true,expanded:current.powerUpBatteryControl!==true,
            description:'One 6 kW All-in-One, a Gateway and a Venus set up for local control. Parallel All-in-Ones aren’t supported.',
            items:[{type:'help',helpvalue:'Use one eligible meter and one EV charger up to 7.4 kW. In Intelligent Octopus Go, turn on smart slots, choose Charge and confirm Home/Load includes your charger.'}]});
          return {...pluginSchema,form:sections,schema:{...pluginSchema.schema,properties}};
        }
        // Keep the full schema for the next visit after adding a battery.
        function visible(items){
          return items.filter(item=>item!=='powerUpBatteryControl'&&!item?.items?.includes('holidayVenusEnabled'))
            .map(item=>{
              if(!item?.items)return item;
              const copy={...item,items:visible(item.items)};
              if(item.title==='Octopus Power Up')copy.description='Join a session in the Octopus app first. Only extra use earns rewards. Use one meter and at most one EV charger up to 7.4 kW.';
              return copy;
            });
        }
        const properties={...pluginSchema.schema.properties};
        properties.powerUpStandalone={...properties.powerUpStandalone,
          description:'For one inverter only. Leave off for two or more All-in-Ones. GivHome aims for 100% during sessions you’ve joined. Cheap Overnight takes priority.'};
        return {...pluginSchema,form:visible(sections),schema:{...pluginSchema.schema,properties}};
      }
      function selectSection(marstek,wb=false){
        updateTabLabel();
        wallbox?.show(wb);
        finder?.show(!marstek&&!wb);
        if(wallbox){wbTab.className=wb?'btn btn-primary':'btn btn-secondary';wbTab.setAttribute('aria-pressed',String(wb));}
        marstekSectionActive=marstek;
        form?.end();
        form=null;
        if(!marstek&&!wb){const selected=mainSchema();form=homebridge.createForm(selected,JSON.parse(JSON.stringify(current)));form.onChange(onFormChange);}
        marstekUi.setVisible(marstek);
        for(const [button,active] of [[mainTab,!marstek&&!wb],[marstekTab,marstek]]){button.className=active?'btn btn-primary':'btn btn-secondary';button.setAttribute('aria-pressed',String(active));}
        commissioningUi?.setSectionActive(marstek);
        if(!validSettings())homebridge.disableSaveButton();
        panel.hidden=Boolean(commissioningUi)||!marstek||current.marstekIntegrationEnabled!==true;scheduleStatus();
      }
      if(wallbox)wbTab.onclick=()=>selectSection(false,true);
      mainTab.onclick=()=>selectSection(false);marstekTab.onclick=()=>selectSection(true);tabs.hidden=false;selectSection(false);
    } catch (error) {
      status.textContent = 'GivHome could not safely prepare the configuration form. Close this window without saving and try again.';
      homebridge.disableSaveButton();
      homebridge.toast.error(error && error.message ? error.message : String(error), 'Configuration not changed');
    }
  });
}());
