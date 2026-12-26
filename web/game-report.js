import { feedbackButton, feedbackHeaders, retireFlag } from '/feedback.js';
// Report presentation and access messaging only. Analysis runs on the server.
const REPORT_STREAM = 'application/x-ndjson';

async function readReportStream(body, receive) {
  const reader=body.getReader(),decoder=new TextDecoder();
  let pending='';
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if(done) break;
      pending+=decoder.decode(value,{stream:true});
      if(pending.length>12_000_000) throw Error('Your report could not be opened.');
      let newline;
      while((newline=pending.indexOf('\n'))!==-1) {
        receive(JSON.parse(pending.slice(0,newline)));
        pending=pending.slice(newline+1);
      }
    }
    if(pending) throw Error('The report response was interrupted.');
  } finally {
    await reader.cancel().catch(()=>{});
  }
}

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
    <button id="game-report-refresh" type="button" hidden>Refresh report</button>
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
  const refresh=$('game-report-refresh');
  refresh.onclick=()=>showReport();
  function invalidateFlag() {
    shownKey=null;
    status.textContent='Flagging is unavailable. Refresh this report to get a new reference.';
    refresh.hidden=false;
    return refresh;
  }
  let game=null,request=null,generation=0,shownKey=null,blob=null,paidDenied=false;
  const readyMessage='Report ready. Explore a position to see it on the board.';
  const refiningMessage='Report ready. Refining summary…';
  const active=()=>document.body.dataset.sheet==='report';
  const allowed=()=>local || (enabled && anonymous) || (!paidDenied && enabled && account.enabled() && account.signedIn() && account.paid() && (!ownerPreview || account.info()?.owner===true));
  function clear() {
    refresh.hidden=true;refresh.disabled=false;
    retireFlag(result.querySelector('[data-feedback=report]'));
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
  document.addEventListener('feedback-boundary',()=>{
    clear();
    status.textContent='Reopen the report for the current player.';
  });
  side.onchange=reset;
  document.addEventListener('click',event=>{if(tab.contains(event.target)) showReport();});
  function updateBlob(html) {
    if(blob) URL.revokeObjectURL(blob);
    blob=URL.createObjectURL(new Blob([html],{type:'text/html'}));
    link.href=blob;
  }
  function display(data, token, id, player, key) {
    const frame=document.createElement('iframe');
    frame.id='game-report-frame';frame.title='Whole-game phase report';
    frame.style.cssText='width:100%;height:70vh;min-height:420px;border:0;display:block;min-width:0';
    frame.setAttribute('sandbox','allow-same-origin');
    let loaded=false,pending=null,flag=null;
    function setFlag(ref,edition) {
      retireFlag(flag);
      flag=feedbackButton('report',{side:player},undefined,ref,()=>{
        // Immediately retire the cached association without dismissing its dialog.
        flag.remove();
        return invalidateFlag();
      },edition);
      if (flag) {
        const recovering=!refresh.hidden;
        refresh.hidden=true;
        result.prepend(flag);
        if (recovering) {
          status.textContent='Report refreshed. Review it, then open Flag report.';
          if (active()) flag.focus();
        }
      } else if (feedbackHeaders(api)['X-Feedback-Scope']) invalidateFlag();
    }
    function apply(update) {
      if(token!==generation || update.report_id!==data.report_id || update.status!=='refined') return;
      if(!loaded) {pending=update;return;}
      const doc=frame.contentDocument;
      if(!doc?.scrollingElement) return;
      const fields=[...doc.querySelectorAll('[data-report-prose]')];
      const note=doc.querySelector('[data-report-refinement]');
      if(!fields.length || !note || typeof update.note!=='string' || update.note.length>200 ||
          !update.prose || typeof update.prose!=='object' || Array.isArray(update.prose) ||
          Object.keys(update.prose).length!==fields.length ||
          fields.some(field=>{
            const text=update.prose[field.dataset.reportProse];
            return typeof text!=='string' || !text.trim() || text.length>650;
          })) return;
      setFlag(update.reportRef,update.reportEdition);
      const top=doc.scrollingElement.scrollTop;
      for(const field of fields) field.textContent=update.prose[field.dataset.reportProse];
      note.textContent=' '+update.note;
      doc.scrollingElement.scrollTop=top;
      updateBlob('<!doctype html>\n'+doc.documentElement.outerHTML);
    }
    frame.onload=()=>{
      if(token!==generation) return;
      frame.contentDocument?.addEventListener('click',event=>{
        const target=event.target.closest('[data-ply]');
        if(target && token===generation) {
          event.preventDefault();document.querySelector('#sheet-tabs [data-sheet="explain"]').click();
          document.dispatchEvent(new CustomEvent('review-navigate',{detail:{id,side:player,ply:Number(target.dataset.ply)}}));
        }
      });
      loaded=true;
      if(pending) {apply(pending);pending=null;}
    };
    if(local) {
      const url=new URL(data.view,location.origin);
      if(url.origin!==location.origin || url.pathname!=='/api/game-report/view') throw Error('Your report could not be opened.');
      frame.src=url.href;link.href=url.href;
    } else {
      if(typeof data.html!=='string' || data.html.length>2_000_000) throw Error('Your report could not be opened.');
      // srcdoc remains sandboxed; the standalone document carries its own restrictive policy.
      frame.srcdoc=data.html;
      updateBlob(data.html);
    }
    result.replaceChildren(frame);shownKey=key;link.hidden=false;
    status.textContent=data.cached?'Saved report reopened.':data.refining?refiningMessage:readyMessage;
    if (!local && !data.refining) setFlag(data.report_id ? data.reportRef : null,data.reportEdition);
    return apply;
  }
  async function showReport() {
    if(!active() || !showAccess()) return;
    if(!game?.id) {status.textContent='Open a reviewed game first.';return;}
    const key=`${game.id}:${side.value}`;
    if(request || shownKey===key) return;
    const token=++generation,id=game.id,player=side.value;
    refresh.disabled=true;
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
          const binding=feedbackHeaders(api);
          const response=await fetch(api,{method:'POST',credentials:'omit',signal:request.signal,
            ...(binding['X-Feedback-Scope'] ? {redirect:'error'} : {}),
            headers:{'Content-Type':'application/json','X-Api-Level':'1',...binding,
              ...(typeof ReadableStream!=='undefined' ? {'Accept':REPORT_STREAM} : {})},
            body:JSON.stringify({review,side:player})});
          if(binding['X-Feedback-Scope']!==feedbackHeaders(api)['X-Feedback-Scope']) return;
          if(!response.ok) throw Error('Your game report is currently unavailable. Please try again later.');
          if(response.headers.get('Content-Type')?.split(';')[0]===REPORT_STREAM) {
            let apply;
            await readReportStream(response.body,event=>{
              if(token!==generation) return;
              if(apply) apply(event);
              else if(event.status==='done' && typeof event.report_id==='string') apply=display(event,token,id,player,key);
            });
            if(token!==generation) return;
            if(!apply) throw Error('Your report could not be opened.');
            if(status.textContent===refiningMessage) status.textContent=readyMessage;
            return;
          }
          data=await response.json();
        } else data=await account.api('POST','/v1/game-report',{review,side:player},{signal:request.signal});
      }
      if(token!==generation) return;
      display(data,token,id,player,key);
    } catch(error) {
      if(token!==generation || error.name==='AbortError') return;
      if(shownKey===key) {status.textContent=readyMessage;return;}
      if(!anonymous && ['paid_required','no_subscription','preview_required'].includes(error.code)) {paidDenied=true;showAccess();return;}
      status.textContent=local?error.message:'Your game report is currently unavailable. Please try again later.';
    } finally {if(token===generation) {request=null;refresh.disabled=false;}}
  }
  document.dispatchEvent(new CustomEvent('review-state-request'));
  showAccess();
  return {refreshAccess() {paidDenied=false;if(!showAccess()) return;if(active()) showReport();}};
}
