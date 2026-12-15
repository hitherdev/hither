/**
 * Disables the approve buttons for 700 ms after load and on each return to the
 * tab, so a click meant for another window cannot approve; the Turnstile frame
 * is not leaving. The Connect button names the machines checked.
 */
export const consentArmScript = `
const buttons=[...document.querySelectorAll("button[data-arm]")].filter(button=>!button.disabled);
let timer;
let away=false;
function arm(){
  clearTimeout(timer);
  for(const button of buttons){button.disabled=true;}
  timer=setTimeout(()=>{for(const button of buttons){button.disabled=false;}},700);
}
addEventListener("blur",()=>{setTimeout(()=>{away=!(document.activeElement instanceof HTMLIFrameElement);},0);});
addEventListener("focus",()=>{if(away){away=false;arm();}});
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"){arm();}});
arm();
const connect=document.querySelector("button[data-connect-label]");
const machines=[...document.querySelectorAll("input[data-machine]")];
function label(){
  const app=connect.dataset.connectLabel;
  const chosen=machines.filter(machine=>machine.checked);
  connect.textContent=chosen.length===0?"Connect "+app:chosen.length===1?"Connect "+app+" to "+chosen[0].dataset.machine:"Connect "+app+" to "+chosen.length+" machines";
}
if(connect){for(const machine of machines){machine.addEventListener("change",label);}}
`;
