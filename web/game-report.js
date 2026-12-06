// Report presentation and access messaging only. Analysis runs on the server.
export function mountGameReport({local, account, getReview, openPlan, enabled = false, ownerPreview = false, anonymous = false, api = '/v1/game-report'}) {
  const panel = document.createElement('section');
  panel.id = 'game-report';
  panel.className = 'tool-panel';
  panel.dataset.toolPanel = 'report';
  panel.setAttribute('aria-label','Whole-game analysis');
  panel.innerHTML = `<h2>Game report <span class="plus-badge" ${local || anonymous ? 'hidden' : ''}>Plus</span></h2>
    <p class="muted">Summary, time management and growth opportunities from your engine analysis.</p>
    <div id="game-report-access" role="status"></div>
    <button id="game-report-plan" hidden></button>
    <p id="game-report-options"><label>Your side <select id="game-report-side"><option value="white">White</option><option value="black">Black</option></select></label></p>
    <p id="game-report-status" role="status">Open a reviewed game first.</p>
    <a id="game-report-open" class="link-btn" target="_blank" rel="noopener" hidden>Open in new tab ↗</a>
    <details><summary>How this report is made</summary><p>Engine scores and legal move sequences supply the evidence.${local ? '' : ' Online reports send this game’s analysis to the report service. An AI model may refine the wording using selected moves and engine evidence.'}</p></details>
    <div id="game-report-result"></div>`;
  const tab = document.createElement('button');
  tab.dataset.sheet = 'report';tab.textContent = 'Game report';
  tab.setAttribute('aria-controls',panel.id);tab.setAttribute('aria-pressed','false');
  document.querySelector('#sheet-tabs [data-sheet="explain"]').after(tab);
  document.getElementById('sheet-tabs').after(panel);
  const $ = id => panel.querySelector('#'+id);
  const side=$('game-report-side'),status=$('game-report-status'),result=$('game-report-result');
  const link=$('game-report-open'),access=$('game-report-access'),plan=$('game-report-plan');
  let game=null,request=null,generation=0,shownKey=null,blob=null,paidDenied=false;
  const active=()=>document.body.dataset.sheet==='report';
  const allowed=()=>local || (enabled && anonymous) || (!paidDenied && enabled && account.enabled() && account.signedIn() && account.paid() && (!ownerPreview || account.info()?.owner===true));
  function clear() {
    generation++;request?.abort();request=null;shownKey=null;result.replaceChildren();
    link.hidden=true;link.removeAttribute('href');
    if(blob) {URL.revokeObjectURL(blob);blob=null;}
  }
  function showAccess() {
    const granted=allowed();
    $('game-report-options').hidden=!granted;
    access.hidden=granted;plan.hidden=granted;
    if(granted) return true;
    clear();status.textContent='';
    if(!account.enabled() || !enabled) {
      access.textContent="Game reports are included with Plus. Online reports aren't available yet.";
      plan.hidden=true;
    } else if(!account.signedIn()) {
      access.textContent='Sign in to access Game reports, included with Plus.';
      plan.textContent='Sign in';
    } else if(ownerPreview) {
      access.textContent='Game reports are included with Plus. Online access is currently limited to a private preview.';
      plan.hidden=true;
    } else {
      access.textContent='Game reports are included with Plus. Upgrade to access your report.';
      plan.textContent='View Plus plans';
    }
    return false;
  }
  plan.onclick=()=>openPlan();
  function reset() {
    clear();
    status.textContent=game?.id?'':'Open a reviewed game first.';
    if(active()) showReport();
    else showAccess();
  }
  document.addEventListener('review-state',event=>{
    game=event.detail;side.value=game?.side||'white';reset();
  });
  side.onchange=reset;
  document.addEventListener('click',event=>{if(tab.contains(event.target)) showReport();});
  async function showReport() {
    if(!active() || !showAccess()) return;
    if(!game?.id) {status.textContent='Open a reviewed game first.';return;}
    const key=`${game.id}:${side.value}`;
    if(request || shownKey===key) return;
    const token=++generation,id=game.id,player=side.value;
    request=new AbortController();status.textContent='Loading your game report…';
    try {
      let data;
      if(local) {
        const response=await fetch('/api/game-report',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({id,side:player}),signal:request.signal});
        data=await response.json();
        if(!response.ok) throw Error(data.error||'Your report is currently unavailable.');
      } else {
        const review=getReview();
        if(!review || review.id!==id) throw Error('Open a reviewed game first.');
        if(anonymous) {
          const response=await fetch(api,{method:'POST',credentials:'omit',signal:request.signal,
            headers:{'Content-Type':'application/json','X-Api-Level':'1'},body:JSON.stringify({review,side:player})});
          data=await response.json();
          if(!response.ok) throw Error('Your game report is currently unavailable. Please try again later.');
        } else data=await account.api('POST','/v1/game-report',{review,side:player},{signal:request.signal});
      }
      if(token!==generation) return;
      const frame=document.createElement('iframe');
      frame.id='game-report-frame';frame.title='Whole-game phase report';
      frame.style.cssText='width:100%;height:70vh;min-height:420px;border:0;display:block;min-width:0';
      frame.setAttribute('sandbox','allow-same-origin');
      frame.onload=()=>frame.contentDocument?.addEventListener('click',event=>{
        const target=event.target.closest('[data-ply]');
        if(target && token===generation) {
          event.preventDefault();document.querySelector('#sheet-tabs [data-sheet="explain"]').click();
          document.dispatchEvent(new CustomEvent('review-navigate',{detail:{id,side:player,ply:Number(target.dataset.ply)}}));
        }
      });
      if(local) {
        const url=new URL(data.view,location.origin);
        if(url.origin!==location.origin || url.pathname!=='/api/game-report/view') throw Error('Your report could not be opened.');
        frame.src=url.href;link.href=url.href;
      } else {
        if(typeof data.html!=='string' || data.html.length>2_000_000) throw Error('Your report could not be opened.');
        // srcdoc remains sandboxed; the standalone document carries its own restrictive policy.
        frame.srcdoc=data.html;
        blob=URL.createObjectURL(new Blob([data.html],{type:'text/html'}));link.href=blob;
      }
      result.replaceChildren(frame);shownKey=key;link.hidden=false;
      status.textContent=data.cached?'Saved report reopened.':'Report ready. Explore a position to see it on the board.';
    } catch(error) {
      if(token!==generation || error.name==='AbortError') return;
      if(!anonymous && ['paid_required','no_subscription','preview_required'].includes(error.code)) {paidDenied=true;showAccess();return;}
      status.textContent=local?error.message:'Your game report is currently unavailable. Please try again later.';
    } finally {if(token===generation) request=null;}
  }
  document.dispatchEvent(new CustomEvent('review-state-request'));
  showAccess();
  return {refreshAccess() {paidDenied=false;if(!showAccess()) return;if(active()) showReport();}};
}
