import { consentLabel } from "../../src/shared/consent-label";

export const claimScript = `
const consentLabel = ${consentLabel.toString()};
const keyName="hither-agent-claim";
const fragmentKey=new URLSearchParams(location.hash.slice(1)).get("key");
const key=fragmentKey===null ? sessionStorage.getItem(keyName)||"":fragmentKey;
sessionStorage.removeItem(keyName);
history.replaceState(null,"","/claim");
const message=document.getElementById("claim-message");
const name=document.getElementById("claim-agent-name");
const confirm=document.getElementById("claim-confirm");
const signin=document.getElementById("claim-signin");
if(signin){signin.addEventListener("click",()=>sessionStorage.setItem(keyName,key));}
async function loadClaim(){
  const response=await fetch("/api/agent-claims/view",{method:"POST",headers:{Authorization:"Bearer "+key}});
  if(!response.ok){throw new Error("This claim link expired or was replaced. Ask your agent for a new claim link.");}
  const data=await response.json();
  name.textContent=consentLabel(data.name);
  message.textContent="Existing computer permissions and expiry stay the same.";
  if(confirm){confirm.disabled=false;}
}
if(confirm){confirm.addEventListener("click",()=>{
  confirm.disabled=true;
  fetch("/api/agent-claims/confirm",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({key})})
    .then(async response=>{if(!response.ok){throw new Error("This claim link is no longer available. Ask your agent for a new one.");}message.textContent="Agent linked to your account. Its existing credentials keep working.";})
    .catch(error=>{message.textContent=error.message;});
});}
loadClaim().catch(error=>{message.textContent=error.message;});
`;
