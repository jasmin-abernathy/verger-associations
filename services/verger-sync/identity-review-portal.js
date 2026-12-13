// Review interface is intentionally separate from association member accounts.
export function reviewPortal(nonce){
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Verger — Validation humaine</title></head>
<body><main><h1>Validation des associations</h1><p>Accès réservé au Potager du Web. Vérifiez le registre et confirmez le mandat auprès d’un contact obtenu indépendamment du dossier. N’accordez jamais d’accès à un espace existant.</p>
<form id="unlock"><label>Jeton de validation <input id="token" type="password" required autocomplete="off"></label><button>Consulter les demandes</button></form>
<p id="message" role="status"></p><section id="queue"></section><button id="logout" hidden>Verrouiller</button></main>
<script nonce="${nonce}">
(() => {
let token="";
const byId=id=>document.getElementById(id), queue=byId("queue"), message=byId("message");
const element=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
async function request(path,body){
  const response=await fetch(new URL(location.pathname.slice(0,location.pathname.lastIndexOf("/identity-review"))+"/api/v1/identity-review/"+path,location.origin),{method:body?"POST":"GET",headers:{Authorization:"Bearer "+token,...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,cache:"no-store",credentials:"omit",redirect:"error"});
  if(!response.ok){const error=await response.json().catch(()=>({}));throw Error(error.message||"Requête refusée");}
  return response;
}
async function refresh(){
  queue.replaceChildren();
  const data=await (await request("queue")).json();
  if(!data.reviews.length)queue.append(element("p","Aucune demande en attente."));
  for(const item of data.reviews){
    const card=element("article","");card.append(element("h2",item.name),element("p",item.domain+" — "+item.identifier),element("p","Compte demandeur : "+item.applicantEmail),element("p","Dossier : "+item.id),element("p","Expiration : "+item.expiresAt));
    const download=element("button","Télécharger le justificatif (PDF)");
    download.onclick=async()=>{try {
      if(!confirm("Téléchargez uniquement sur un poste de confiance. Ouvrez le PDF dans un lecteur isolé, puis supprimez la copie locale."))return;
      const blob=await (await request(encodeURIComponent(item.id)+"/document")).blob();
      const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="justificatif-"+item.id+".pdf";a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
    }catch(e){message.textContent=e.message;}};
    const form=element("form",""),siren=document.createElement("input"),rna=document.createElement("input"),confirmed=document.createElement("input");
    siren.placeholder="SIREN vérifié (si attribué)";rna.placeholder="RNA vérifié (si attribué)";
    siren.maxLength=9;rna.maxLength=10;siren.setAttribute("aria-label","SIREN vérifié");rna.setAttribute("aria-label","RNA vérifié");
    if(item.identifier.startsWith("W"))rna.value=item.identifier;else siren.value=item.identifier;
    const label=element("label","J’ai vérifié indépendamment l’identité, les éventuels autres identifiants, le mandat nominatif et le code de dossier auprès d’un contact fiable. ");confirmed.type="checkbox";confirmed.required=true;label.prepend(confirmed);
    const approve=element("button","Approuver l’habilitation"),reject=element("button","Refuser"); reject.type="button";
    form.append(siren,rna,label,approve,reject);
    async function decide(decision){try{
      if(!confirm("Confirmer la décision ? Le justificatif sera supprimé du serveur."))return;
      await request(encodeURIComponent(item.id)+"/decision",{decision,independentConfirmation:confirmed.checked,verifiedSiren:siren.value,verifiedRna:rna.value});
      message.textContent="Décision enregistrée. Supprimez toute copie locale.";await refresh();
    }catch(e){message.textContent=e.message;}}
    form.onsubmit=e=>{e.preventDefault();void decide("approved");};reject.onclick=()=>void decide("rejected");
    card.append(download,form,element("hr",""));queue.append(card);
  }
}
byId("unlock").onsubmit=async e=>{e.preventDefault();token=byId("token").value;byId("token").value="";try{await refresh();byId("unlock").hidden=true;byId("logout").hidden=false;message.textContent="Interface déverrouillée.";}catch(e){token="";message.textContent=e.message;}};
byId("logout").onclick=()=>{token="";queue.replaceChildren();byId("unlock").hidden=false;byId("logout").hidden=true;message.textContent="Interface verrouillée.";};
})();
</script></body></html>`;
}
