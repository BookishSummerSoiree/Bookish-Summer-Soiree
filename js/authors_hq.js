// authors_hq.js — clean rewrite

// Stored yes/no flags on each author. The author card shows five things:
// To-Do list (from the Author Info app), Ticket purchased, Multi-author story,
// Books sent and SWAG sent.
const AUTHOR_CHECKS = [
  {key:'ticket',       label:'Ticket purchased'},
  {key:'multiAuthor',  label:'Multi-author story'},
  {key:'booksDonated', label:'Books sent'},
  {key:'swagSent',     label:'SWAG sent'},
];

// Progress reported by the Author Info app, keyed by the author's name slug.
let _progress = {};
function authorSlug(name) { return String(name||'').toLowerCase().replace(/[^a-z0-9]+/g,'-'); }
function _slugDist(a, b) {
  if (Math.abs(a.length - b.length) > 4) return 99;
  let prev = Array.from({length: b.length + 1}, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j-1] + 1, prev[j-1] + (a[i-1] === b[j-1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
// An author whose name was corrected after they started in Author Info has their
// to-do progress filed under the old spelling; borrow it (display only) until they next save.
function authorProgress(a) {
  const slug = authorSlug(a.name);
  const cur = _progress[slug] || null;
  if (cur && cur.total !== undefined) return cur;
  const taken = new Set((S.authors || []).map(x => authorSlug(x.name)));
  let best = null, bestD = 99;
  Object.keys(_progress || {}).forEach(k => {
    const q = _progress[k];
    if (k === slug || taken.has(k) || !q || q.total === undefined) return;
    const d = _slugDist(slug, k);
    if (d <= 4 && d < bestD) { best = q; bestD = d; }
  });
  return best ? Object.assign({}, best, cur || {}, {total: best.total, done: best.done, items: best.items || (cur && cur.items)}) : cur;
}

// What counts toward the "3/5" on the collapsed card.
function authorTally(a) {
  const p = authorProgress(a);
  const items = [
    !!(p && p.total > 0 && p.done >= p.total),   // to-do list finished
    !!a.ticket,
    !!a.multiAuthor,
  ];
  if (!(p && p.prizes === 'no')) items.push(!!a.booksDonated);
  if (!(p && p.swag   === 'no')) items.push(!!a.swagSent);
  return {done: items.filter(Boolean).length, total: items.length};
}

const QNA_GOAL    = 6;
const TOTAL_GOAL  = 18;
const SIGNING_GOAL = TOTAL_GOAL - QNA_GOAL;

// Sort by last name
function byLastName(arr) {
  return [...arr].sort((a,b) => {
    const la = (a.name||'').split(' ').pop();
    const lb = (b.name||'').split(' ').pop();
    return la.localeCompare(lb);
  });
}

// ── Fill the plans (pre-selling, at Soirée, swag, prizes) from what authors saved in Author Info ──
let _plansFetchedAt = 0, _plansRunning = false;
const _DON_UNDECIDED = "I don't know what prizes I'll donate, but I know how many";
function plansFromData(d) {
  d = d || {};
  const yn = (v, yes, no) => v === yes ? 'yes' : (v === no ? 'no' : 'undecided');
  const out = {
    presale: yn(d.preorderPlan, 'Yes', 'No'),
    atEvent: yn(d.sellingPlan, 'I plan to sell books at the Soirée', "I won't be selling books at the Soirée"),
    swag:    yn(d.swagPlan, "I'd love to get some of my swag in the totes!", "I'll pass on adding swag to the totes."),
    prizes:  yn(d.prizesPlan, "I'd love to donate some prizes!", "I'll pass on donating prizes."),
    prizeCount: 0,
    bingo: String(d.bingoBook || '').trim().slice(0, 120)
  };
  if (out.prizes === 'yes') {
    const list = (d.donatedBooksList || []).filter(e => e && String(e.title||'').trim());
    let n = list.reduce((t,e) => t + Math.max(1, parseInt(e.qty,10) || 1), 0);
    if (!list.length && d.donationKnowledge === _DON_UNDECIDED) n = Math.min(parseInt(d.donatedCount,10) || 0, 200);
    out.prizeCount = n;
  }
  return out;
}
async function refreshPlansFromAuthorInfo(force) {
  if (_plansRunning || !window.FIREBASE_DB_URL || !window.PRESALES_API_URL) return;
  if (!force && Date.now() - _plansFetchedAt < 10 * 60 * 1000) return;
  _plansRunning = true; _plansFetchedAt = Date.now();
  let changed = false;
  try {
    const authors = (S.authors || []).filter(a => a && a.name);
    for (let i = 0; i < authors.length; i += 4) {
      await Promise.all(authors.slice(i, i + 4).map(async a => {
        try {
          const r = await fetch(window.PRESALES_API_URL + '?action=getAuthorData&authorName=' + encodeURIComponent(a.name));
          const j = await r.json();
          if (!j || !j.success || !j.exists) return;
          const slug = authorSlug(a.name);
          const plans = Object.assign(plansFromData(j.data), {plansAt: Date.now()});
          await fetch(window.FIREBASE_DB_URL + '/authorProgress/' + slug + '.json', {
            method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(plans)
          });
          const cur = _progress[slug] || {};
          if (JSON.stringify([cur.presale,cur.atEvent,cur.swag,cur.prizes,cur.prizeCount,cur.bingo]) !== JSON.stringify([plans.presale,plans.atEvent,plans.swag,plans.prizes,plans.prizeCount,plans.bingo])) changed = true;
          _progress[slug] = Object.assign({}, cur, plans);
        } catch (e) {}
      }));
    }
  } finally {
    _plansRunning = false;
    const el = document.activeElement;
    const typing = el && /^(TEXTAREA|INPUT|SELECT)$/.test(el.tagName) && el.closest('#authors-content');
    if (changed && !typing) renderAuthors();
  }
}

function renderAuthors() {
  const el = document.getElementById('authors-content');
  if (!el) return;

  // Rescue: an author whose status is neither Confirmed nor Asked (e.g. the
  // old "Maybe") matches no section and would be invisible. Move them to the
  // wishlist instead.
  const stray = (S.authors||[]).filter(a => a && a.status !== 'Confirmed' && a.status !== 'Asked');
  if (stray.length) {
    S.wishlist = S.wishlist || [];
    stray.forEach(a => {
      S.wishlist.push({name:a.name, note:a.notes||'', _expanded:false});
      if (window.FIREBASE_DB_URL && a.id) fetch(window.FIREBASE_DB_URL + '/authors/' + a.id + '.json', {method:'DELETE'}).catch(()=>{});
    });
    S.authors = S.authors.filter(a => a.status === 'Confirmed' || a.status === 'Asked');
    saveState();
  }

  const all  = S.authors  || [];
  const wish = S.wishlist || [];

  const qnaConfirmed = byLastName(all.filter(a => (a.role==='Q&A'||a.role==='Both') && a.status==='Confirmed'));
  const qnaAsked     = byLastName(all.filter(a => (a.role==='Q&A'||a.role==='Both') && a.status==='Asked'));
  const sigConf      = byLastName(all.filter(a => a.role==='Book Signing' && a.status==='Confirmed'));
  const sigAsked     = byLastName(all.filter(a => a.role==='Book Signing' && a.status==='Asked'));
  const wishSorted   = byLastName(wish.filter(w => !w.next));
  const possSorted   = byLastName(wish.filter(w => w.next));   // "2027 Possibilities" live in the wishlist array, flagged next:true

  const qnaNeeded = Math.max(0, QNA_GOAL - qnaConfirmed.length);
  const sigNeeded = Math.max(0, SIGNING_GOAL - sigConf.length);

  // If completely empty, show restore option
  if (all.length === 0 && wish.length === 0) {
    el.innerHTML = `<div style="text-align:center;padding:2rem;color:var(--text2)">
      <div style="font-size:13px;margin-bottom:12px">No authors yet.</div>
      <button class="btn primary" onclick="resetAuthors()"><i class="ti ti-refresh"></i> Restore defaults</button>
      <div style="margin-top:8px"><button class="btn" onclick="openAddAuthorModal()"><i class="ti ti-user-plus"></i> Add author</button></div>
    </div>`;
    if (window.FIREBASE_DB_URL) restoreAuthorsFromFirebase();
    return;
  }

  let html = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px">
      <div>
        <div style="font-size:13px;font-weight:600">
          ${all.filter(a=>a.status==='Confirmed').length} confirmed &nbsp;·&nbsp;
          ${Math.max(0,TOTAL_GOAL-all.filter(a=>a.status==='Confirmed').length)} still needed &nbsp;·&nbsp;
          ${all.filter(a=>a.status==='Asked').length} asked
        </div>
        <div style="font-size:11px;color:var(--text2);margin-top:2px">
          <strong>Q&amp;A:</strong> ${qnaConfirmed.length} confirmed, ${qnaNeeded} needed, ${qnaAsked.length} asked &nbsp;·&nbsp;
          <strong>Book Signing:</strong> ${sigConf.length} confirmed, ${sigNeeded} needed, ${sigAsked.length} asked
        </div>
        ${(function(){ const conf = all.filter(a=>a.status==='Confirmed'); const known = conf.filter(a=>{const q=authorProgress(a); return q && q.plansAt;}); if(!known.length) return ''; const miss = conf.filter(a=>{const q=authorProgress(a); return !(q && q.bingo && !/^(tbd|tba|n\/a|none|idk|\?+|todo)\.?$/i.test(q.bingo.trim()));}); return '<div style="font-size:11px;color:var(--text2);margin-top:2px"><strong>BINGO book:</strong> '+(conf.length-miss.length)+' of '+conf.length+' confirmed authors'+(miss.length?' · still missing: '+miss.map(a=>escHtml(a.name)).join(', '):' · everyone is in!')+'</div>'; })()}
      </div>
      <button class="btn primary" onclick="openAddAuthorModal()"><i class="ti ti-user-plus"></i> Add author</button>
    </div>`;

  html += storyCard();

  // Q&A section
  if (qnaConfirmed.length || qnaAsked.length) {
    html += `<div style="font-size:11px;font-weight:600;color:var(--purple);margin-bottom:6px;text-transform:uppercase;letter-spacing:.05em">Q&amp;A Panel</div>`;
    html += qnaConfirmed.map(a => authorCard(a)).join('');
    if (qnaAsked.length) {
      html += `<div style="font-size:11px;color:var(--amber);margin:6px 0 4px;font-weight:500">Asked / Pending</div>`;
      html += qnaAsked.map(a => authorCard(a)).join('');
    }
  }

  // Book Signing section
  if (sigConf.length || sigAsked.length) {
    html += `<div style="font-size:11px;font-weight:600;color:var(--text2);margin:10px 0 6px;text-transform:uppercase;letter-spacing:.05em">Book Signing</div>`;
    html += sigConf.map(a => authorCard(a)).join('');
    if (sigAsked.length) {
      html += `<div style="font-size:11px;color:var(--amber);margin:6px 0 4px;font-weight:500">Asked / Pending</div>`;
      html += sigAsked.map(a => authorCard(a)).join('');
    }
  }

  // Wishlist
  if (wishSorted.length) {
    html += `<div class="card" style="margin-top:10px">
      <div class="card-title">Wishlist (${wishSorted.length})</div>
      ${wishSorted.map((w) => {
        const realIdx = wish.findIndex(x => x.name === w.name && !x.next);
        return wishCard(w, realIdx);
      }).join('')}
    </div>`;
  }

  // 2027 Possibilities (sits right under the Wishlist)
  if (possSorted.length) {
    html += `<div class="card" style="margin-top:10px">
      <div class="card-title">2027 Possibilities (${possSorted.length})</div>
      ${possSorted.map((w) => {
        const realIdx = wish.findIndex(x => x.name === w.name && x.next);
        return wishCard(w, realIdx);
      }).join('')}
    </div>`;
  }

  el.innerHTML = html;
  syncStoryFromFirebase();
}

function authorCard(a) {
  const idx = (S.authors||[]).findIndex(x => x.id===a.id);
  const tally = authorTally(a);
  const ini  = (a.name||'?').split(' ').map(x=>x[0]).join('').slice(0,2).toUpperCase();
  const isQA = a.role==='Q&A' || a.role==='Both';

  return `<div style="border:.5px solid var(--border);border-radius:var(--radius-sm);margin-bottom:6px;overflow:hidden">
    <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;cursor:pointer;background:var(--bg)"
      onclick="toggleAuthorExpand('${a.id}')">
      <div class="avatar">${escHtml(ini)}</div>
      <div style="flex:1;min-width:0">
        <div style="font-size:13px;font-weight:600">${escHtml(a.name)}</div>
        <div style="font-size:11px;color:var(--text2)">${escHtml(a.role)} · ${escHtml(a.status)}</div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
        ${tally.total>0 && tally.done>=tally.total
          ? `<span title="All done" style="display:inline-flex;align-items:center;gap:5px;background:var(--green);color:#fff;font-size:15px;font-weight:700;line-height:1;padding:5px 10px 5px 7px;border-radius:999px"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="8" fill="#fff"/><path d="M4.5 8.4l2.4 2.4 4.6-5" stroke="var(--green)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>${tally.done}/${tally.total}</span>`
          : `<span style="font-size:17px;font-weight:700;line-height:1;color:var(--text)">${tally.done}<span style="font-weight:500;color:var(--text2)">/${tally.total}</span></span>`}
        <i class="ti ti-chevron-${a._expanded?'up':'down'}" style="font-size:12px;color:var(--text3)"></i>
      </div>
    </div>
    ${a._expanded ? authorDetail(a, idx) : ''}
  </div>`;
}

// Pop-up: which required to-do items this author has and hasn't finished.
function showAuthorTodo(id) {
  const a = (S.authors||[]).find(x => x.id === id);
  if (!a) return;
  const p = authorProgress(a);
  const list = (p && Array.isArray(p.todo)) ? p.todo : null;
  const line = (it, ok) => `<div style="display:flex;gap:8px;align-items:flex-start;padding:5px 0;border-bottom:.5px solid var(--border);font-size:13px">
      <i class="ti ti-${ok?'circle-check':'circle'}" style="font-size:16px;margin-top:1px;color:${ok?'var(--green)':'var(--amber, #b7791f)'}"></i>
      <span style="${ok?'color:var(--text2)':''}">${escHtml(it.l)}</span></div>`;
  let body;
  if (!p || p.total === undefined) {
    body = '<div style="font-size:13px;color:var(--text2);padding:8px 0">This author hasn\u2019t started their info form yet.</div>';
  } else if (!list) {
    body = `<div style="font-size:13px;color:var(--text2);padding:8px 0">They have ${p.done} of ${p.total} required items done. The list of which ones will show up the next time this author opens or saves their info form.</div>`;
  } else {
    const todo = list.filter(it => !it.d), done = list.filter(it => it.d);
    body = (todo.length ? `<div style="font-size:11px;font-weight:600;color:var(--text2);margin:6px 0 2px">STILL TO DO (${todo.length})</div>${todo.map(it=>line(it,false)).join('')}` : `<div style="font-size:13px;color:var(--green);padding:6px 0">Everything required is done.</div>`)
      + (done.length ? `<div style="font-size:11px;font-weight:600;color:var(--text2);margin:12px 0 2px">DONE (${done.length})</div>${done.map(it=>line(it,true)).join('')}` : '');
    if (p.at) body += `<div style="font-size:10px;color:var(--text3);margin-top:10px">Last updated ${new Date(p.at).toLocaleString()}</div>`;
  }
  showModal(`<h3>${escHtml(a.name)} \u2014 required items</h3>${body}
    <div class="m-actions"><button class="btn" onclick="closeModal()">Close</button></div>`);
}

// What the author told Author Info: Yes / No / Undecided for each plan.
function planPill(v, count) {
  if (v === undefined || v === null) return '<span style="color:var(--text3)">no answer yet</span>';
  const map = {yes:['Yes','var(--green)'], no:['No','var(--text3)'], undecided:['Undecided','#b7791f']};
  const m = map[v] || map.undecided;
  return `<strong style="color:${m[1]}">${m[0]}${v==='yes' && count!==undefined ? ' ('+(+count||0)+')' : ''}</strong>`;
}
function plansBlock(p) {
  const cell = (lbl, html) => `<div style="min-width:0"><div style="font-size:10px;color:var(--text3)">${lbl}</div><div style="font-size:12px">${html}</div></div>`;
  return `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;border-top:.5px solid var(--border);border-bottom:.5px solid var(--border);padding:6px 0;margin-bottom:10px">
    ${cell('Pre-selling books', planPill(p && p.presale))}
    ${cell('Selling books @ Soirée', planPill(p && p.atEvent))}
    ${cell('Swag', planPill(p && p.swag))}
    ${cell('Donating prizes', planPill(p && p.prizes, p && p.prizeCount))}
    <div style="grid-column:1 / -1;min-width:0"><div style="font-size:10px;color:var(--text3)">BINGO book</div><div style="font-size:12px">${p && p.bingo ? escHtml(p.bingo) + (/^(tbd|tba|n\/a|none|idk|\?+|todo)\.?$/i.test(p.bingo.trim()) ? ' <span style="color:var(--amber,#b7791f);font-size:11px">(placeholder)</span>' : '') : (p && p.plansAt ? '<span style="color:var(--text3)">not added yet</span>' : '<span style="color:var(--text3)">no answer yet</span>')}</div></div>
  </div>`;
}

function authorDetail(a, idx) {
  const isQA = a.role==='Q&A'||a.role==='Both';
  const p = authorProgress(a);
  const noPrizes = !!(p && p.prizes === 'no');
  const noSwag   = !!(p && p.swag   === 'no');
  const todoDone = !!(p && p.total > 0 && p.done >= p.total);
  const hasTodo = !!(p && p.total !== undefined);
  const row = 'display:flex;align-items:center;gap:6px;font-size:12px;min-height:22px';
  const box = (key, label, opts={}) => `<label style="${row};cursor:${opts.off?'default':'pointer'};${opts.off?'color:var(--text3)':''}">
      <input type="checkbox" ${a[key]&&!opts.off?'checked':''} ${opts.off?'disabled':''} style="accent-color:var(--purple)"
        onchange="toggleAuthorCheck('${a.id}','${key}',this.checked)">
      <span>${escHtml(label)}${opts.note?` <span style="font-size:10px;color:var(--text3)">${escHtml(opts.note)}</span>`:''}</span>
    </label>`;
  return `<div style="padding:10px 12px;border-top:.5px solid var(--border);background:var(--bg2)">
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 12px;margin-bottom:10px">
      <div>
        <div style="${row}">
          <i class="ti ti-${todoDone?'circle-check':'list-check'}" style="font-size:14px;color:${todoDone?'var(--green)':'var(--text3)'}"></i>
          <span${(p && p.total !== undefined) ? ` onclick="showAuthorTodo('${a.id}')" style="cursor:pointer;border-bottom:1px dotted var(--text3)" title="Tap to see which items"` : ''}>To-Do list: <strong style="color:${todoDone?'var(--green)':'var(--text)'}">${hasTodo ? p.done+'/'+p.total : '—'}</strong>${hasTodo ? ' <i class="ti ti-list-details" style="font-size:12px;color:var(--text3)"></i>' : ' <span style="font-size:10px;color:var(--text3)">not reported yet</span>'}</span>
        </div>
        ${box('ticket','Ticket purchased')}
        ${box('multiAuthor','Multi-author story',{note:'auto'})}
      </div>
      <div>
        <div style="${row};font-weight:600;color:var(--text2)">Donations</div>
        ${box('booksDonated','Books sent', noPrizes ? {off:true,note:'not donating'} : {})}
        ${box('swagSent','SWAG sent', noSwag ? {off:true,note:'not sending'} : {})}
      </div>
    </div>
    ${plansBlock(p)}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px">
      <div>
        <div style="font-size:10px;color:var(--text3);margin-bottom:2px">Status</div>
        <select style="width:100%;font-size:12px;padding:4px 6px" onchange="setAuthorField('${a.id}','status',this.value)">
          ${['Confirmed','Asked','Maybe','Declined'].map(s=>`<option${a.status===s?' selected':''}>${s}</option>`).join('')}
        </select>
      </div>
      <div>
        <div style="font-size:10px;color:var(--text3);margin-bottom:2px">Role</div>
        <select style="width:100%;font-size:12px;padding:4px 6px" onchange="setAuthorField('${a.id}','role',this.value)">
          ${['Book Signing','Q&A'].map(r=>`<option${(isQA?'Q&A':'Book Signing')===r?' selected':''}>${r}</option>`).join('')}
        </select>
      </div>
    </div>
    <textarea style="width:100%;font-size:12px;padding:4px 7px;border:.5px solid var(--border2);border-radius:var(--radius-sm);min-height:40px;background:var(--bg);color:var(--text);font-family:inherit"
      placeholder="Notes…" onblur="setAuthorField('${a.id}','notes',this.value)">${escHtml(a.notes||'')}</textarea>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;flex-wrap:wrap;gap:6px">
      <div style="display:flex;gap:5px;flex-wrap:wrap">
        <button class="btn" style="font-size:11px" onclick="moveAuthorRole('${a.id}','${isQA?'Book Signing':'Q&A'}')">
          → ${isQA?'Book Signing':'Q&A'}
        </button>
        <button class="btn" style="font-size:11px" onclick="moveAuthorToWishlist('${a.id}')">
          → Wishlist
        </button>
        <button class="btn" style="font-size:11px" onclick="moveAuthorToWishlist('${a.id}',true)">
          → 2027 Possibilities
        </button>
        <button class="btn" style="font-size:11px" onclick="editAuthorName('${a.id}')">
          <i class="ti ti-pencil"></i> Edit name
        </button>
      </div>
      <button class="btn danger" style="font-size:11px" onclick="confirmDelete('Remove ${jsq(a.name)} from authors?',()=>deleteAuthor('${a.id}'))">
        <i class="ti ti-trash"></i> Remove
      </button>
    </div>
  </div>`;
}

function wishCard(w, realIdx) {
  return `<div style="border:.5px solid var(--border);border-radius:var(--radius-sm);margin-bottom:4px;overflow:hidden">
    <div style="display:flex;align-items:center;gap:10px;padding:9px 12px;cursor:pointer;background:var(--bg)"
      onclick="toggleWishExpand(${realIdx})">
      <div style="flex:1;min-width:0">
        <div style="font-size:13px;font-weight:500">${escHtml(w.name)}</div>
        ${w.note?`<div style="font-size:11px;color:var(--text2)">${escHtml(w.note)}</div>`:''}
      </div>
      <i class="ti ti-chevron-${w._expanded?'up':'down'}" style="font-size:12px;color:var(--text3);flex-shrink:0"></i>
    </div>
    ${w._expanded ? wishDetail(w, realIdx) : ''}
  </div>`;
}

function wishDetail(w, realIdx) {
  return `<div style="padding:10px 12px;border-top:.5px solid var(--border);background:var(--bg2)">
    <div style="font-size:12px;font-weight:500;margin-bottom:8px">Add to 2027 as:</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:10px">
      <button class="btn primary" onclick="addWishlistToYear(${realIdx},'Q&A','Confirmed')">Q&A (Confirmed)</button>
      <button class="btn primary" onclick="addWishlistToYear(${realIdx},'Q&A','Asked')">Q&A (Asked)</button>
      <button class="btn primary" onclick="addWishlistToYear(${realIdx},'Book Signing','Confirmed')">Book Signing (Confirmed)</button>
      <button class="btn primary" onclick="addWishlistToYear(${realIdx},'Book Signing','Asked')">Book Signing (Asked)</button>
    </div>
    <button class="btn" style="font-size:11px;width:100%;margin-bottom:6px" onclick="toggleWishNext(${realIdx})">${w.next ? '\u2190 Move back to Wishlist' : '\u2192 Move to 2027 Possibilities'}</button>
    <div style="margin-bottom:6px">
      <div style="font-size:10px;color:var(--text3);margin-bottom:2px">Note</div>
      <input type="text" value="${escHtml(w.note||'')}" style="width:100%;font-size:12px;padding:4px 6px"
        onblur="setWishNote(${realIdx},this.value)" placeholder="Notes…">
    </div>
    <button class="btn" style="font-size:11px;width:100%;margin-bottom:6px" onclick="editWishName(${realIdx})"><i class="ti ti-pencil"></i> Edit name</button>
    <button class="btn danger" style="font-size:11px;width:100%" onclick="confirmDelete('Remove ${jsq(w.name)} from ${w.next?'2027 Possibilities':'the wishlist'}?',()=>deleteWishlist(${realIdx}))">
      <i class="ti ti-trash"></i> Remove from ${w.next ? '2027 Possibilities' : 'wishlist'}
    </button>
  </div>`;
}

// ── Author mutations ──────────────────────────────────────────────────────────

function toggleAuthorExpand(id) {
  const a = (S.authors||[]).find(x => x.id===id);
  if (a) { a._expanded = !a._expanded; saveState(); renderAuthors(); }
}

function toggleWishExpand(idx) {
  const w = (S.wishlist||[])[idx];
  if (w) { w._expanded = !w._expanded; saveState(); renderAuthors(); }
}

function setAuthorField(id, field, val) {
  const a = (S.authors||[]).find(x => x.id===id);
  if (a) { a[field] = val; saveState(); renderAuthors(); saveAuthorToFirebase(id); }
}

function toggleWishNext(idx) {
  const w = (S.wishlist||[])[idx];
  if (!w) return;
  w.next = !w.next;
  w._expanded = false;
  saveState(); renderAuthors();
}

function setWishNote(idx, val) {
  if (S.wishlist && S.wishlist[idx]) { S.wishlist[idx].note = val; saveState(); }
}

async function toggleAuthorCheck(id, key, val) {
  const a = (S.authors||[]).find(x => x.id===id);
  if (!a) return;
  a[key] = val;
  saveState();
  saveAuthorToFirebase(id);
  if (val && key==='booksDonated') await createPrizeForAuthor(a, 'books');
  if (val && key==='swagSent')     await createPrizeForAuthor(a, 'swag');
  renderAuthors();
}

function saveAuthorToFirebase(id) {
  const a = (S.authors||[]).find(x => x.id===id);
  if (!a || !window.FIREBASE_DB_URL) return;
  fetch(window.FIREBASE_DB_URL + '/authors/' + a.id + '.json', {
    method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(a)
  }).catch(()=>{});
}

function moveAuthorRole(id, newRole) {
  const a = (S.authors||[]).find(x => x.id===id);
  if (!a) return;
  a.role = newRole;
  a._expanded = false;
  saveState(); saveAuthorToFirebase(id); renderAuthors();
}

function moveAuthorToWishlist(id, next) {
  const idx = (S.authors||[]).findIndex(x => x.id===id);
  if (idx<0) return;
  const a = S.authors[idx];
  S.wishlist = S.wishlist || [];
  S.wishlist.push({name:a.name, note:a.notes||'', _expanded:false, next:!!next});
  S.authors.splice(idx,1);
  saveState(); renderAuthors();
}

function editAuthorName(id) {
  const a = (S.authors||[]).find(x => x.id===id);
  if (!a) return;
  const nn = (window.prompt('Correct the author name:', a.name) || '').trim();
  if (!nn || nn === a.name) return;
  a.name = nn;
  saveState(); renderAuthors(); saveAuthorToFirebase(id);
}

function editWishName(idx) {
  const w = (S.wishlist||[])[idx];
  if (!w) return;
  const nn = (window.prompt('Correct the name:', w.name) || '').trim();
  if (!nn || nn === w.name) return;
  w.name = nn;
  saveState(); renderAuthors();
}

function deleteAuthor(id) {
  S.authors = (S.authors||[]).filter(a => a.id!==id);
  saveState(); renderAuthors();
}

function deleteWishlist(idx) {
  (S.wishlist||[]).splice(idx,1);
  saveState(); renderAuthors();
}

function addWishlistToYear(wishIdx, role, status) {
  const w = (S.wishlist||[])[wishIdx];
  if (!w) return;
  const a = {
    id: 'a'+S.nextId++, name:w.name, status, role,
    notes:w.note||'', website:'', _expanded:false,
  };
  AUTHOR_CHECKS.forEach(c => { a[c.key] = false; });
  if (!S.authors) S.authors = [];
  S.authors.push(a);
  S.wishlist.splice(wishIdx,1);
  saveState();
  saveAuthorToFirebase(a.id);
  renderAuthors();
}

function openAddAuthorModal() {
  showModal(`
    <h3>Add author</h3>
    <div class="field"><label>Name</label><input type="text" id="aa-name" placeholder="Full name"></div>
    <div class="field"><label>Role</label>
      <select id="aa-role" onchange="document.getElementById('aa-status-field').style.display = (this.value==='Wishlist'||this.value==='2027 Possibilities') ? 'none' : ''">
        <option>Book Signing</option><option>Q&A</option><option>Wishlist</option><option>2027 Possibilities</option>
      </select>
    </div>
    <div class="field" id="aa-status-field"><label>Status</label>
      <select id="aa-status">
        <option>Confirmed</option><option>Asked</option>
      </select>
    </div>
    <div class="field"><label>Notes (optional)</label><input type="text" id="aa-notes"></div>
    <div class="m-actions">
      <button class="btn" onclick="closeModal()">Cancel</button>
      <button class="btn primary" onclick="doAddAuthor()"><i class="ti ti-plus"></i> Add</button>
    </div>`);
  setTimeout(()=>document.getElementById('aa-name')?.focus(),50);
}

function doAddAuthor() {
  const name = document.getElementById('aa-name')?.value?.trim();
  if (!name) { alert('Please enter a name.'); return; }
  const roleSel = document.getElementById('aa-role')?.value;
  if (roleSel === 'Wishlist' || roleSel === '2027 Possibilities') {
    S.wishlist = S.wishlist || [];
    S.wishlist.push({name, note: document.getElementById('aa-notes')?.value?.trim() || '', _expanded:false, next: roleSel === '2027 Possibilities'});
    saveState(); closeModal(); renderAuthors();
    return;
  }
  const a = {
    id: 'a'+S.nextId++, name,
    role:    document.getElementById('aa-role')?.value   || 'Book Signing',
    status:  document.getElementById('aa-status')?.value || 'Confirmed',
    website: document.getElementById('aa-web')?.value?.trim()   || '',
    notes:   document.getElementById('aa-notes')?.value?.trim() || '',
    _expanded: false,
  };
  AUTHOR_CHECKS.forEach(c => { a[c.key] = false; });
  if (!S.authors) S.authors = [];
  S.authors.push(a);
  saveState(); saveAuthorToFirebase(a.id); closeModal(); renderAuthors();
}

function restoreAuthorsFromFirebase() {
  if (!window.FIREBASE_DB_URL) return;
  fetch(window.FIREBASE_DB_URL + '/authors.json')
    .then(r => r.json())
    .then(data => {
      if (data && typeof data==='object') {
        const authors = Object.values(data).filter(a => a && a.name);
        if (authors.length > 0) {
          S.authors = authors;
          saveState();
          showToast('Restored ' + authors.length + ' authors');
          renderAuthors();
        }
      }
    }).catch(()=>{});
}

async function createPrizeForAuthor(author, type) {
  if (!window.FIREBASE_DB_URL) { showToast('Set Firebase URL in Settings first','error'); return; }
  const cat = type==='books' ? 'BINGO' : 'SWAG Bag';
  try {
    const res    = await fetch(window.FIREBASE_DB_URL + '/meta/nextId.json');
    const nextId = (await res.json()) || 1;
    const prize  = {
      id:nextId, cat, qty:1, paid:0, value:0,
      name:`${author.name} — ${type==='books'?'Book donation':'SWAG donation'}`,
      donor:author.name, donorType:'author',
      needTag:type==="books", tagMade:false, tagPrinted:false, tagAttached:false,
      onTote:false, tagGenerated:false, notes:'Auto-created from HQ', _mod:Date.now()
    };
    await fetch(window.FIREBASE_DB_URL + '/prizes/' + nextId + '.json', {
      method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(prize)
    });
    await fetch(window.FIREBASE_DB_URL + '/meta/nextId.json', {
      method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(nextId+1)
    });
    showToast('Prize created for ' + author.name);
  } catch(e) { showToast('Could not create prize','error'); }
}

// ── Multi-author story ────────────────────────────────────────────────────────
// The author-facing story page lives in its own repo and saves to /story in the
// same Firebase database. HQ reads it here: anyone who has written a part gets
// "Multi-author story" checked off automatically.

window.STORY_APP_URL = localStorage.getItem('soiree_story_url') || 'https://bookishsummersoiree.github.io/Soiree-Story';

let _story = null;        // last /story snapshot from Firebase
let _storyFetchedAt = 0;
let _storyLoading = false;

function storyParts() {
  const p = _story && _story.parts;
  if (!p) return [];
  return (Array.isArray(p) ? p : Object.values(p)).filter(Boolean).sort((a,b) => a.seq - b.seq);
}

function storyIsClosed() { return !!(_story && _story.latest && _story.latest.closed); }

function joinStoryPart(p) {
  const body = p.body || '', tail = p.tail || '';
  return tail ? body + ' ' + tail : body;
}

function syncStoryFromFirebase(force) {
  setTimeout(() => refreshPlansFromAuthorInfo(false), 1500);
  if (!window.FIREBASE_DB_URL || _storyLoading) return;
  if (!force && Date.now() - _storyFetchedAt < 15000) return;
  _storyLoading = true;
  let dirty = false;
  const grab = path => fetch(window.FIREBASE_DB_URL + path, {cache:'no-store'}).then(r => r.json());
  Promise.all([grab('/story.json'), grab('/authorProgress.json').catch(() => null)])
    .then(([data, progress]) => {
      const before = JSON.stringify([_story, _progress]);
      _story = data || {};
      if (progress && typeof progress === 'object') _progress = progress;
      dirty = JSON.stringify([_story, _progress]) !== before;
      const doneIds = new Set(storyParts().map(p => p.authorId));
      let changed = false;
      (S.authors||[]).forEach(a => {
        if (doneIds.has(a.id) && !a.multiAuthor) { a.multiAuthor = true; changed = true; }
      });
      if (changed) saveState();
    })
    .catch(() => {})
    .finally(() => {
      _storyLoading = false;
      _storyFetchedAt = Date.now();
      // Only redraw when something changed, and never while you're typing a note.
      const el = document.activeElement;
      const typing = el && /^(TEXTAREA|INPUT|SELECT)$/.test(el.tagName) && el.closest('#authors-content');
      if (dirty && !typing) renderAuthors();
    });
}

function storyCard() {
  const parts   = storyParts();
  const closed  = storyIsClosed();
  const doneIds = new Set(parts.map(p => p.authorId));
  const pool    = byLastName((S.authors||[]).filter(a => a.status==='Confirmed'));
  const todo    = pool.filter(a => !doneIds.has(a.id));
  const total   = pool.filter(a => doneIds.has(a.id)).length + todo.length;
  const waiting = _story && _story.waiting && !doneIds.has(_story.waiting.id) ? _story.waiting : null;
  const lastPart = parts[parts.length-1];

  let status;
  if (_story === null)      status = 'Loading…';
  else if (closed)          status = 'Finished — ' + parts.length + ' parts';
  else if (!parts.length)   status = 'Not started';
  else                      status = parts.length + ' of ' + total + ' written';

  let body = '';
  if (_story !== null && !closed) {
    if (waiting) {
      const when = new Date(waiting.ts).toLocaleDateString('en-US',{month:'short',day:'numeric'});
      body += `<div style="font-size:12px;background:var(--amber-bg);color:var(--amber-text);border-radius:var(--radius-sm);padding:6px 9px;margin-bottom:8px">
        <i class="ti ti-hourglass"></i> Waiting on <strong>${escHtml(waiting.name)}</strong>${waiting.finale?' (final author)':''} — link copied ${escHtml(when)}</div>`;
    } else if (lastPart) {
      body += `<div style="font-size:12px;color:var(--text2);margin-bottom:8px"><i class="ti ti-check" style="color:var(--green)"></i> ${escHtml(lastPart.name)} finished. Ready for the next author.</div>`;
    }
    if (todo.length) {
      body += `<div style="font-size:10px;color:var(--text3);margin-bottom:2px">${parts.length ? 'Next author' : 'First author'}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <select id="story-next" style="flex:1;min-width:150px;font-size:12px;padding:5px 6px">
            ${todo.map(a => `<option value="${a.id}"${waiting && waiting.id===a.id?' selected':''}>${escHtml(a.name)}</option>`).join('')}
          </select>
          <button class="btn primary" style="font-size:12px" onclick="copyStoryLink()"><i class="ti ti-link"></i> Copy their link</button>
        </div>
        ${parts.length ? `<label style="display:flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;margin-top:7px">
          <input type="checkbox" id="story-finale" style="accent-color:var(--purple)"${todo.length===1?' checked':''}>
          This is the final author (they write the ending)
        </label>` : `<div style="font-size:11px;color:var(--text2);margin-top:6px">Whoever goes first automatically gets the “start the story” version.</div>`}`;
    } else {
      body += `<div style="font-size:12px;color:var(--text2)">Every confirmed author has written a part.</div>`;
    }
  }

  return `<div class="card" style="margin-bottom:10px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap">
      <div style="font-size:13px;font-weight:600"><i class="ti ti-book-2"></i> Multi-author story
        <span style="font-weight:400;color:${closed?'var(--green)':'var(--text2)'}">· ${escHtml(status)}</span></div>
      <div style="display:flex;gap:5px">
        <button class="btn" style="font-size:11px" onclick="syncStoryFromFirebase(true)" title="Refresh"><i class="ti ti-refresh"></i></button>
        ${parts.length ? `<button class="btn" style="font-size:11px" onclick="openStoryModal()"><i class="ti ti-eye"></i> Read story</button>` : ''}
      </div>
    </div>
    ${body}
  </div>`;
}

function copyText(text, okMsg) {
  const done = () => showToast(okMsg);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => prompt('Copy this:', text));
  } else {
    prompt('Copy this:', text);
  }
}

function copyStoryLink() {
  const id = document.getElementById('story-next')?.value;
  const a  = (S.authors||[]).find(x => x.id===id);
  if (!a) return;
  const finale = !!document.getElementById('story-finale')?.checked;
  const url = window.STORY_APP_URL.replace(/\/+$/,'') + '/?a=' + encodeURIComponent(a.id) + (finale ? '&finale=1' : '');
  copyText(url, 'Link for ' + a.name + ' copied');
  // Remember who it went to, so HQ can show who the story is waiting on.
  const waiting = {id:a.id, name:a.name, finale, ts:Date.now()};
  if (_story) _story.waiting = waiting;
  if (window.FIREBASE_DB_URL) fetch(window.FIREBASE_DB_URL + '/story/waiting.json', {
    method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(waiting)
  }).catch(()=>{});
  renderAuthors();
}

function openStoryModal() {
  const parts = storyParts();
  showModal(`
    <h3>Multi-author story ${storyIsClosed() ? '(finished)' : '(so far)'}</h3>
    <div style="font-size:11px;color:var(--text2);margin-bottom:10px">Names show here for you only. “Copy story” copies the text with no names.</div>
    <div style="max-height:55vh;overflow-y:auto;margin-bottom:12px">
      ${parts.map(p => `<div style="margin-bottom:12px">
        <div style="font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:var(--text3);margin-bottom:2px">${p.seq}. ${escHtml(p.name)}</div>
        <div style="font-family:Georgia,serif;font-size:14px;line-height:1.55;white-space:pre-wrap">${escHtml(p.body)}${p.tail ? ` <span style="background:var(--amber-bg);color:var(--amber-text)">${escHtml(p.tail)}</span>` : ''}</div>
      </div>`).join('')}
    </div>
    <div style="font-size:11px;color:var(--text2);margin-bottom:10px">Highlighted = the 150 characters passed to the next author.</div>
    <div class="m-actions">
      <button class="btn danger" style="font-size:11px" onclick="clearStory()"><i class="ti ti-trash"></i> Start over</button>
      <button class="btn primary" onclick="copyText(storyParts().map(joinStoryPart).join('\\n\\n'),'Story copied')"><i class="ti ti-copy"></i> Copy story</button>
    </div>`);
}

function clearStory() {
  if (!confirm('Delete EVERY part of the multi-author story and uncheck it for all authors? This cannot be undone.')) return;
  fetch(window.FIREBASE_DB_URL + '/story.json', {method:'DELETE'})
    .then(r => { if (!r.ok) throw new Error(); })
    .then(() => {
      _story = {};
      (S.authors||[]).forEach(a => { a.multiAuthor = false; });
      saveState(); closeModal(); renderAuthors(); showToast('Story cleared');
    })
    .catch(() => showToast('Could not clear the story', 'error'));
}

// Keep the Authors tab fresh while it's open: story progress and each author's
// To-Do count are re-read every 20 seconds.
setInterval(() => {
  if (typeof _activeTab !== 'undefined' && _activeTab === 'authors-hq' && !document.hidden) syncStoryFromFirebase(true);
}, 20000);
