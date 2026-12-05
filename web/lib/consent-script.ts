/**
 * Keeps the approve buttons disabled for 700 ms after load and whenever the
 * person returns to this tab or window, so a click meant for another window
 * cannot approve. Focus moving into the Turnstile frame is not leaving; the
 * frame becomes activeElement only after blur, so the check waits a tick.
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
`;
