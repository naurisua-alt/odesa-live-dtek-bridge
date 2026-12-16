import {providerRequest} from './official-alert.mjs';

// Each invocation is explicit. A registration conflict must be investigated before an update.
const commands={register:'POST',update:'PATCH',remove:'DELETE'};
const [command] = process.argv.slice(2);
if (!Object.hasOwn(commands,command)) throw new Error('Use register, update, or remove');
const webHookUrl='https://odesa-live-dtek-bridge.onrender.com/ukraine-alarm/webhook';
const response=await providerRequest(process.env.UKRAINE_ALARM_TOKEN,'/webhook',fetch,{
  method:commands[command],headers:{'Content-Type':'application/json'},body:JSON.stringify({webHookUrl}),
});
console.log('Ukraine Alarm webhook '+command+' returned HTTP '+response.status);
if(!response.ok)process.exitCode=1;
