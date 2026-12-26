// This build has only a private staging receiver. Never follow a configured feedback URL.
const stage='';
const api='';
const reasons = {
  move: ['Too harsh', 'Better move is wrong', 'Explanation is wrong', 'Ask AI answer is wrong', 'Other'],
  report: ['Wrong analysis', 'Incorrect stats', 'Missed a key move', 'Hard to understand', 'Other'],
  feature: [],
};
const labels = {move:'Challenge verdict', report:'Flag report', feature:'Suggest a feature'};
const sections = ['Whole report', 'Opening', 'Middlegame', 'Endgame'];
let enabled = false, scope;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function feedbackHeaders(url) {
  return enabled && url===api+'game-report' ? {'X-Feedback-Scope':scope} : {};
}

export function retireFlag(button) {
  if (!button) return;
  if (active && active.key===subjects.get(button)) active.dismiss();
  subjects.delete(button);
  button.remove();
}

const drafts = new Map();
// Rejected reports can donate only editable text and choices. They cannot
// donate a reference, a retry ID, a preview or permission to share publicly.
const rejected = new Set();
const recovered = new Map();
// Retain only unconfirmed submission identities in this tab, never consent.
const uncertain = new Map();
const subjects = new WeakMap();
let game = null, active = null, player = null;

function clearFeedback() {
  scope = crypto.randomUUID();
  active?.forget();
  drafts.clear();
  rejected.clear();
  recovered.clear();
  uncertain.clear();
  document.dispatchEvent(new Event('feedback-boundary'));
}

// Repeated refreshes for the same account must not erase work. When no stable
// identifier exists, treat a new account object as a boundary.
export function feedbackPlayer(signed, info) {
  if (!enabled) return;
  const next = signed ? (info?.sub || info?.email || info || true) : null;
  if (player !== next) clearFeedback();
  player = next;
}

export function feedbackGame(reviewId, records) {
  if (!enabled) return;
  const id = reviewId ?? (records.length > 1 ? crypto.randomUUID() : null);
  if (id === game) return;
  active?.dismiss();
  game = id;
}

export async function enableFeedback(mode) {
  enabled = mode === 'private-stage' && location.origin===stage;
  if (!enabled) return;
  scope = crypto.randomUUID();
  document.querySelector('#header-actions').append(feedbackButton('feature', {}));
  // Invalidate every context on a player edit, account switch or page departure.
  for (const input of document.querySelectorAll('#user, #user-cc')) {
    input.addEventListener('input', clearFeedback);
    input.addEventListener('change', clearFeedback);
  }
  window.addEventListener('storage', event => {
    if ([null,'user','userCc','blunderSession','blunderAccount'].includes(event.key)) clearFeedback();
  });
  window.addEventListener('pagehide', clearFeedback);
}

// Native dialog focus restoration can leave the correct control offscreen.
// Check the top and bottom too, since sticky tabs can cover only part of it.
function exposed(button) {
  const r = button.getBoundingClientRect();
  return r.top >= 5 && r.bottom <= innerHeight - 5 && r.left >= 0 && r.right <= innerWidth &&
    [2, r.height / 2, r.height - 2].every(y =>
      button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + y)));
}

function restoreTrigger(subject) {
  if (!subject) return;
  const focused = document.activeElement;
  if (focused !== document.body && subjects.get(focused) !== subject) return;
  const button = [...document.querySelectorAll('button[data-feedback]')].find(candidate =>
    subjects.get(candidate) === subject && candidate.getClientRects().length && !candidate.disabled);
  if (!button) return;
  if (button !== focused) button.focus({preventScroll:true});
  if (document.activeElement !== button || exposed(button)) return;
  button.scrollIntoView({behavior:'instant',block:'nearest',inline:'nearest'});
  if (!exposed(button)) button.scrollIntoView({behavior:'instant',block:'center',inline:'nearest'});
}

export function preserveFeedbackFocus(redraw) {
  const subject = enabled && subjects.get(document.activeElement);
  redraw();
  restoreTrigger(subject);
}

const samples = {feature:'Let me bookmark a position.', move:'Show me why the knight move fails.',
  report:'Please explain the attack on f7.'};

// Check the whole punctuation-connected run. A list cannot hide an adjacent phone.
function containsPhone(note) {
  const runs = note.normalize('NFKC').split(/[^\p{Nd}\p{P}\p{White_Space}\p{Cf}\u2212]+/u);
  for (const run of runs) {
    if ((run.match(/\p{Nd}/gu) || []).length < 7) continue;
    const items = run.replace(/^\P{Nd}+|\P{Nd}+$/gu, '').split(/\p{White_Space}*[,;]\p{White_Space}*/u);
    if (items.every(s => /^[1-9][0-9]?(?: *[-–—−] *[1-9][0-9]?)?$/.test(s))) continue;
    if (items.every(s => /^[0-9]{1,2}:[0-5][0-9]$/.test(s))) continue;
    return true;
  }
  return false;
}

// Check both the form and intake against the same small set of allowed fields.
export function validFeedback(data) {
  if (!data || typeof data.kind !== 'string' || !Object.hasOwn(reasons, data.kind)) return false;
  const {kind, note, id, reason, move, verdict, position, side, section} = data;
  const keys = ['kind','note','id'];
  if (typeof id !== 'string' || !uuid.test(id)) return false;
  if (typeof note !== 'string' || note.length > 500 || note !== note.trim() ||
      /[\x00-\x09\x0b-\x1f\x7f]|@|https?:|www\.|\b(?:bearer|password|token|secret|api[_-]?key)\b|\S{48}|\[\w+\s+"|\d+\.\s*\S+\s+\S+\s+\d+\./i.test(note)) return false;
  if (containsPhone(note)) return false;
  if ((kind === 'feature' || reason === 'Other') && !note) return false;
  if (kind !== 'feature') {
    keys.push('reason');
    if (typeof reason !== 'string' || !reasons[kind].includes(reason)) return false;
  }
  if (kind === 'move') {
    keys.push('move','verdict','position');
    if (!['Blunder','Mistake','Inaccuracy'].includes(verdict) || typeof move !== 'string' ||
        !/^\d{1,4}[.…] (?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?$/.test(move)) return false;
    if (position !== undefined && (typeof position !== 'string' ||
        !/^(?:[prnbqkPRNBQK1-8]{1,8}\/){7}[prnbqkPRNBQK1-8]{1,8} [wb] (?:-|[KQkq]{1,4}) (?:-|[a-h][36]) \d{1,4} \d{1,4}$/.test(position))) return false;
  }
  if (kind === 'report') {
    keys.push('side','section','reportRef');
    if (typeof data.reportRef!=='string' || !uuid.test(data.reportRef)) return false;
    if (!['white','black'].includes(side) || !sections.includes(section)) return false;
  }
  return Object.keys(data).every(key => keys.includes(key));
}

export function feedbackButton(kind, context, fen, reportId, onStale, edition) {
  if (!enabled) return null;
  if (kind==='report') {
    if (typeof edition!=='string'||!/^[a-f0-9]{64}$/.test(edition)) return null;
    if (typeof reportId!=='string' || !uuid.test(reportId) || rejected.has(reportId)) return null;
    context={...context,reportRef:reportId};
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'feedback-link link-btn';
  button.dataset.feedback = kind;
  button.textContent = labels[kind];
  button.setAttribute('aria-haspopup','dialog');
  if (kind === 'move') button.setAttribute('aria-label', 'Challenge verdict for ' + context.move);
  // Include the board even when not shared, solely to distinguish local drafts.
  const subject = () => kind==='report' ? JSON.stringify([game,kind,context.side,edition]) :
    JSON.stringify([game,kind,context,fen]);
  if (kind !== 'feature') subjects.set(button, subject());
  button.onclick = event => {
    event.stopPropagation();
    const key = subject();
    if (kind === 'feature') subjects.set(button, key);
    if (kind==='report' && rejected.has(reportId)) return;
    if (!active && subjects.get(button) === key) openFeedback(kind, context, fen, key, onStale);
  };
  return button;
}

function openFeedback(kind, context, fen, key, onStale) {
  const recovery = kind==='report' ? JSON.stringify([game,context.side]) : null;
  const dialog = document.createElement('dialog');
  dialog.id = 'feedback';
  dialog.setAttribute('aria-labelledby','fb-title');
  dialog.setAttribute('aria-describedby','fb-context fb-privacy');
  dialog.innerHTML = `<form autocomplete="off">
    <small>STAGING</small>
    <h2 id="fb-title"></h2>
    <p id="fb-context"></p>
    <label id="fb-section">Report section <select name="section"></select></label>
    <fieldset><legend>What went wrong?</legend></fieldset>
    <label id="fb-note"><span></span><textarea name="note" rows="3" maxlength="500" aria-describedby="fb-privacy" spellcheck="false"></textarea></label>
    <label id="fb-board"><input type="checkbox" name="board"> Include the position before this move
      <code></code></label>
    <p id="fb-privacy">Use test notes only. Preview sends a fingerprint and reference. Save sends the details privately to staging. GitHub posting is off. Close or press Escape to keep your draft in this tab.</p>
    <p role="alert"></p>
    <button type="button" data-refresh-report hidden>Refresh report</button>
    <label id="fb-recheck" hidden><input type="checkbox" name="recheck">
      I reviewed the refreshed report and this draft still applies.</label>
    <button type="button" class="sample" hidden></button>
    <p id="fb-disclosure" hidden></p>
    <section id="fb-confirm" hidden tabindex="-1"><strong>Review before saving</strong>
      <p id="fb-summary"></p>
      <details><summary>Exact private request</summary><pre id="fb-preview"></pre></details>
      <label><input type="checkbox" name="consent"> I agree to save this preview on staging.</label>
      <button type="submit" data-save disabled>Save privately</button></section>
    <footer><button data-discard type="button" class="secondary">Discard draft</button><button class="secondary" type="button" data-close>Close</button><button type="submit">Preview</button></footer>
    </form>`;
  const find = s => dialog.querySelector(s);
  const form = find('form'), fields = form.elements, submit = find('footer [type=submit]');
  find('h2').textContent = labels[kind];
  find('#fb-context').textContent = kind === 'move' ? context.move + ' · ' + context.verdict :
    kind === 'report' ? 'Game report · ' + (context.side === 'white' ? 'White' : 'Black') : 'What would help you review your games?';
  find('#fb-section').hidden = kind !== 'report';
  for (const name of sections) fields.section.add(new Option(name,name));
  find('fieldset').hidden = kind === 'feature';
  for (const reason of reasons[kind]) {
    const label = document.createElement('label'), input = document.createElement('input');
    input.type = 'radio'; input.name = 'reason'; input.value = reason; input.required = true;
    label.append(input, reason);
    find('fieldset').append(label);
  }
  find('#fb-board').hidden = !fen;
  find('code').textContent = fen || '';

  const sample = find('.sample'), preview = find('#fb-preview'), save = find('[data-save]'), confirm = find('#fb-confirm');
  sample.textContent = 'Try a sample · '+samples[kind];
  sample.onclick = () => { fields.note.value = samples[kind]; update(); };
  const content=()=>JSON.stringify([key,fields.note.value,fields.reason?.value,fields.section.value,fields.board.checked]);
  let displayed;
  function payloadFromForm() {
    const data = {kind, ...context, note:fields.note.value.trim()};
    if (kind !== 'feature') data.reason = fields.reason.value;
    if (kind === 'report') data.section = fields.section.value;
    if (fen && fields.board.checked) data.position = fen;
    return data;
  }
  let reviewed,approval;
  async function prepare(payload) {
    const owner=scope, subject=game;
    async function digest(value) {
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([value])));
      return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
    }
    async function send(path,data) {
      const r=await fetch(api+'feedback/'+path,{method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
        headers:{'Content-Type':'application/json','X-Feedback-Scope':owner},body:JSON.stringify(data),signal:AbortSignal.timeout(5000)});
      if(!r.ok)throw Error(String(r.status));
      return r.json();
    }
    const {game:ref}=await send('context',{fingerprint:await digest(subject)});
    const {ticket}=await send('preview',{game:ref,id:payload.id,digest:await digest(payload),reportRef:payload.reportRef,side:payload.side});
    if(!uuid.test(ticket)||!uuid.test(ref)||scope!==owner||game!==subject)throw Error('Stale draft');
    return {'X-Feedback-Preview':ticket,'X-Feedback-Game':ref,'X-Feedback-Scope':owner};
  }
  function dirty() {
    return Boolean(fields.note.value || fields.reason?.value || fields.board.checked || fields.section.selectedIndex);
  }
  function update(event) {
    if (event?.target===fields.consent) {
      save.disabled=!fields.consent.checked || !reviewed || content()!==displayed;
      return;
    }
    if(event && event.target!==fields.recheck)fields.recheck.checked=false;
    fields.consent.checked=false;
    displayed=content();
    reviewed = undefined;
    confirm.hidden = true;
    save.disabled = true;
    submit.hidden = false;
    save.textContent = 'Save privately';
    preview.textContent = '';
    const data = payloadFromForm();
    find('details').open = false;
    find('#fb-summary').textContent = '';
    submit.textContent = 'Preview';
    const required = kind === 'feature' || fields.reason?.value === 'Other';
    fields.note.required = required;
    sample.hidden = !required;
    find('#fb-note span').textContent = kind === 'feature' ? 'Your idea' : required ? 'Describe the issue' : 'Details (optional)';
    fields.note.setCustomValidity('');
    find('[data-close]').hidden = !dirty();
    find('[data-discard]').textContent = dirty() ? 'Discard draft' : 'Cancel';
    find('[data-refresh-report]').before(find('[role=alert]'));
    find('[role=alert]').textContent = '';
  }
  const draft = drafts.get(key) || recovered.get(recovery);
  const needsReview = Boolean(draft?.needsReview ||
    (kind==='report' && draft?.ref && draft.ref!==context.reportRef));
  find('#fb-recheck').hidden = !needsReview;
  fields.recheck.required = needsReview;
  if (needsReview) find('#fb-context').textContent += ' · Earlier draft. Check the current report before saving.';
  if (draft) {
    fields.note.value = draft.note;
    if (draft.reason) fields.reason.value = draft.reason;
    fields.section.value = draft.section;
    fields.board.checked = draft.board;
  }
  update();
  // An older edition can have its receipt checked without sending its note
  // or copying any of its fields into this edition.
  if (recovery) for (const [oldKey,entries] of uncertain) {
    if(oldKey===key)continue;
    for(const [signature,entry] of entries) {
      if(entry.recovery!==recovery)continue;
      const button=document.createElement('button');
      button.type='button';button.dataset.checkPrior='';
      button.textContent='Check earlier report save · '+entry.id.slice(0,8);
      find('footer').before(button);
      button.onclick=async()=>{
        button.disabled=true;
        try {
          const response=await fetch(api+'feedback/preview',{method:'POST',credentials:'omit',redirect:'error',
            referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json','X-Feedback-Scope':scope},
            body:JSON.stringify({id:entry.id,check:entry.ticket,game:entry.game}),signal:AbortSignal.timeout(5000)});
          const result=await response.json();
          if(!dialog.open)return;
          if(!response.ok||result.state!=='private'||result.saved!==entry.id)throw Error();
          entries.delete(signature);
          if(!entries.size)uncertain.delete(oldKey);
          if(drafts.get(oldKey)?.id===entry.id)drafts.delete(oldKey);
          button.textContent='Earlier report saved privately · '+entry.id.slice(0,8);
        }catch {
          button.textContent='Earlier save unconfirmed. Check again';
          button.disabled=false;
        }
      };
    }
  }
  if (uncertain.has(key)) find('[role=alert]').textContent =
    'Earlier save unconfirmed. Preview the same details and approve again to check or retry it. Changed details are a new submission.';
  form.oninput = update;
  form.onchange = () => { if (content()!==displayed) update(); };
  let refresh = null, blocked = false;
  let pending = false, saved = false, lastBody = draft?.lastBody, id = draft?.id;
  function close(keep, restore = true) {
    if (active?.dialog !== dialog) return;
    drafts.delete(key);
    if (needsReview || blocked) recovered.delete(recovery);
    if (keep && !saved && dirty()) {
      const choices = {note:fields.note.value,reason:fields.reason?.value,section:fields.section.value};
      if (blocked) recovered.set(recovery,{...choices,needsReview:true});
      else drafts.set(key,{...choices,ref:context.reportRef,board:fields.board.checked,lastBody,id,needsReview});
    }
    active = null;
    dialog.close();
    dialog.remove();
    if (restore && refresh) refresh.focus();
    else if (restore) restoreTrigger(key);
  }
  active = {key, dialog, forget:()=>close(false,false), dismiss:()=>close(true,false)};
  find('[data-discard]').onclick = () => close(false);
  find('[data-close]').onclick = () => close(true);
  dialog.oncancel = e => {
    e.preventDefault();
    if (!pending) close(true);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (blocked || pending || saved || !dialog.open) return;
    if (content()!==displayed) update();
    if (needsReview && !fields.recheck.checked) return;
    const payload = payloadFromForm();
    const body = JSON.stringify(payload);
    // After an ambiguous reply, a new rendering may carry a refreshed ticket.
    // Retry the original envelope only for the same edition and identical choices.
    const signature=JSON.stringify({...payload,reportRef:undefined});
    const retry=uncertain.get(key)?.get(signature);
    if(retry) {
      id=retry.id;
      if(kind==='report')payload.reportRef=retry.ref;
      lastBody=JSON.stringify(payload);
    } else if (body !== lastBody) { id = crypto.randomUUID(); lastBody = body; }
    payload.id = id;
    if (!validFeedback(payload)) {
      fields.note.setCustomValidity(!payload.note ? 'Describe your idea or issue.' : 'Remove links, contact details, long numbers, private codes or game notation.');
      fields.note.reportValidity();
      return;
    }
    const envelope = JSON.stringify(payload,null,2);
    if (reviewed !== envelope || event.submitter !== save) {
      find('[role=alert]').textContent='';
      reviewed = envelope;
      // Register only the digest and association. No note or board is sent until save.
      approval=prepare(payload).catch(error=>({error:error.message}));
      preview.textContent = envelope;
      confirm.hidden = false;
      fields.consent.checked=false;
      save.disabled = true;
      submit.hidden = true;
      find('#fb-summary').textContent = [
        find('#fb-context').textContent, payload.section, payload.reason, payload.note,
        fen ? payload.position || 'Position omitted' : '', kind==='report' ? 'Private report reference included' : '',
        'Private feedback only'
      ].filter(Boolean).join('\n');
      confirm.focus({preventScroll:true});
      confirm.scrollIntoView({block:'center',behavior:'instant'});
      return;
    }
    if(!fields.consent.checked)return;
    pending = true;
    const controls = [...fields], submittedContent=content();
    function keepEditedDraft(message) {
      if (reviewed===envelope && submittedContent===content()) return false;
      controls.forEach(el=>el.disabled=false);
      update();
      find('[role=alert]').textContent=message+' Your edits are a separate draft. Review them before saving.';
      fields.note.focus();
      return true;
    }
    controls.forEach(el => el.disabled = true);
    save.textContent = 'Saving…';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const headers=await (approval??=prepare(payload).catch(error=>({error:error.message})));
      if(!dialog.open||keepEditedDraft('Nothing was sent.'))return;
      if(headers.error&&headers.error!=='409') {
        approval=null;
        throw Error();
      }
      if(!headers.error) {
        if(!uncertain.has(key))uncertain.set(key,new Map());
        uncertain.get(key).set(signature,{id,ref:payload.reportRef,recovery,
          ticket:headers['X-Feedback-Preview'],game:headers['X-Feedback-Game']});
      }
      const res = headers.error ? {status:409} : await fetch(api+'feedback', {method:'POST', credentials:'omit', redirect:'error',
        referrerPolicy:'no-referrer', headers:{'Content-Type':'application/json',...headers},
        signal:controller.signal, body:reviewed});
      if (res.status===409 && dialog.open && kind==='report') {
        uncertain.get(key)?.delete(signature);
        if(!uncertain.get(key)?.size)uncertain.delete(key);
        blocked = true;
        rejected.add(context.reportRef);
        refresh = onStale?.();
        fields.consent.checked = false;
        fields.recheck.checked = false;
        update();
        submit.hidden = true;
        find('[data-close]').disabled = false;
        find('[data-discard]').disabled = false;
        const retry = find('[data-refresh-report]');
        retry.hidden = !refresh;
        retry.disabled = false;
        retry.onclick = () => {
          close(true,false);
          refresh.click();
        };
        find('[role=alert]').textContent = 'Save blocked. This report reference is no longer valid. Refresh the report, then open Flag report to check your draft. Nothing was saved.';
        (refresh ? retry : find('[data-close]')).focus();
        return;
      }
      const receipt = await res.json();
      if (res.status===409 && kind!=='report' && receipt.error==='preview_expired' &&
          receipt.id===id && receipt.ticket===headers['X-Feedback-Preview'] && dialog.open) {
        // This exact ticket expired without a commit. An ambiguous failure
        // must instead keep the original envelope and idempotency key.
        controls.forEach(el=>el.disabled=false);
        uncertain.get(key)?.delete(signature);
        if(!uncertain.get(key)?.size)uncertain.delete(key);
        approval=null;lastBody=undefined;id=undefined;
        update();
        const alert=find('[role=alert]');
        find('footer').before(alert);
        alert.textContent='Preview expired. Nothing was saved. Your draft is here. Review and approve a fresh preview.';
        submit.focus();submit.scrollIntoView({behavior:'instant',block:'center'});
        return;
      }
      if (!res.ok || receipt.saved !== id || receipt.state!=='private' || receipt.issue) throw Error();
      if(uncertain.get(key)?.get(signature)?.id===id)uncertain.get(key).delete(signature);
      if(!uncertain.get(key)?.size)uncertain.delete(key);
      if (!dialog.open) return;
      if (keepEditedDraft('Earlier version saved privately.')) return;
      saved = true;
      drafts.delete(key);
      if (needsReview) recovered.delete(recovery);
      dialog.setAttribute('aria-describedby','fb-context');
      form.oninput=form.onchange=null;
      form.replaceChildren(find('h2'),find('#fb-context'),find('[data-discard]'));
      find('h2').textContent='Saved privately on staging';
      find('#fb-context').textContent='Receipt '+id.slice(0,8)+' · No GitHub request was made.';
      const done=find('[data-discard]');
      done.textContent='Done';done.disabled=false;done.focus();

    } catch {
      if (!dialog.open) return;
      if (keepEditedDraft('The earlier save is unconfirmed.')) return;
      controls.forEach(el => el.disabled = false);
      save.before(find('[role=alert]'));
      find('[role=alert]').textContent = 'Save unconfirmed. Your draft is here. Retry to check or save it once.';
      save.textContent = 'Retry'; save.focus();
      save.scrollIntoView({behavior:'instant',block:'center'});
    } finally { clearTimeout(timer); pending = false; }
  };
  document.body.append(dialog);
  dialog.showModal();
}
