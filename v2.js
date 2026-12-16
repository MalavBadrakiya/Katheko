(function(){
'use strict';
const query = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
const fragment = new URLSearchParams(typeof location === 'undefined' ? '' : location.hash.slice(1));
const freeIntroductionURL = 'https://katheko.co.uk/personal-support/#intro';
const recoveryLink = fragment.get('type') === 'recovery';
const signupLink = !recoveryLink && (query.get('verify') === 'signup' || fragment.get('type') === 'signup');
const emailLinkError = !recoveryLink && (query.has('error_code') || fragment.has('error_code'));
const C = KathekoCore, preview = Boolean(window.KATHEKO_PREVIEW);
const db = preview ? null : window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { detectSessionInUrl: !signupLink && !emailLinkError }
});
const $=s=>document.querySelector(s), esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const id=()=>crypto.randomUUID(); let now=C.today();
let user=null,state=null,revision=null,busy=false,view='habits',mode='week',cursor=now,showArchive=false,social={friends:[],incoming:[],outgoing:[],shares:[],edits:[],results:[]},socialError='',saveStatus='',authMode=query.get('signup')==='1'?'signup':'login',recovery=recoveryLink;
let authEmail = '', authNotice = '';
const sharedWeeks = new Map();
let seenActivity = {};
const btn=(label,action,extra='',cls='')=>`<button type="button" class="${cls}" data-do="${action}" ${extra}>${label}</button>`;
const fmt=(d,options={day:'numeric',month:'short'})=>new Date(d+'T12:00:00').toLocaleDateString('en-GB',options);
const habits=()=>state.habits.filter(h=>!h.archived), total=()=>state.habits.reduce((n,h)=>n+C.points(h,now),0), name=()=>state.users[0].name;
function toast(s){let el=$('#v2toast');if(!el){el=document.createElement('div');el.id='v2toast';el.setAttribute('role','status');document.body.append(el);}el.textContent=s;clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.remove(),4500);}
function seed(){user={id:'preview-user',email:'malav@example.com',user_metadata:{display_name:'Malav'}};state=C.normalise({},user);state.habits=[['Read 20 minutes','build',5,'↗'],['Move your body','build',4,'◈'],['No late-night scrolling','break',6,'☾'],['Write a little','build',3,'✎']].map(([title,type,weeklyTarget,symbol],i)=>({id:'habit-'+i,userId:user.id,title,type,weeklyTarget,symbol,startDate:C.add(now,-25),createdAt:new Date().toISOString(),logs:Object.fromEntries(C.dates(C.add(now,-25),now).filter((d,n)=>(n+i)%7<weeklyTarget&&d!==now).map(d=>[d,true]))}));social.friends=[{id:'friend-1',name:'Alex Morgan',xp:460,gain:100,myGain:160},{id:'friend-2',name:'Priya Shah',xp:590,gain:230,myGain:160}];social.shares=[{owner_id:'friend-1',friend_id:user.id,habit_id:'shared-reading',owner_name:'Alex Morgan',habit:{id:'shared-reading',title:'Read 20 minutes',startDate:C.add(now,-20),weeklyTarget:5,logs:{[C.add(now,-1)]:true}}},{owner_id:'friend-2',friend_id:user.id,habit_id:'shared-writing',owner_name:'Priya Shah',habit:{id:'shared-writing',title:'Morning pages',startDate:C.add(now,-21),weeklyTarget:3,logs:{}}},{owner_id:user.id,friend_id:'friend-1',habit_id:'habit-1',friend_name:'Alex Morgan',habit:state.habits[1]}];}
async function load(){const {data,error}=await db.from('user_state').select('data,updated_at').eq('user_id',user.id).maybeSingle();if(error)throw error;state=C.normalise(data?.data,user);revision=data?.updated_at||null;now=C.today(state.timezone);}
async function mutate(change){if(busy)return;const previous=JSON.parse(JSON.stringify(state));change();if(preview){render();return true;}busy=true;saveStatus='Saving…';render();try{const {data,error}=await db.rpc('katheko_v2_save',{payload:state,expected_revision:revision});if(error)throw error;revision=data;saveStatus='Saved';return true;}catch(e){state=previous;saveStatus='Not saved';toast(e.message?.includes('conflict')?'Updated elsewhere. Reload before making more changes.':`Could not save: ${e.message}`);return false;}finally{busy=false;render();}}
function render(){const root=$('#app');for(const panel of root.querySelectorAll('details[data-panel]'))expandedPanels.set(panel.dataset.panel,panel.open);if(!state||recovery){root.innerHTML=auth();return;}const icons={habits:'◈',social:'◎',analytics:'▥',profile:'△'};if(supportOwner === user?.id)icons.clients='≡';root.innerHTML=`<div class="shell"><aside class="rail"><div class="brand"><img src="./assets/katheko-wordmark.svg?v=62" alt="Kathēkō" width="580" height="120"></div><nav class="${icons.clients?'owner-nav':''}" aria-label="Main navigation">${Object.keys(icons).map(k=>btn(`<span class="navicon" aria-hidden="true">${icons[k]}</span><span>${k[0].toUpperCase()+k.slice(1)}${k==='social'&&(activity().length||inbox.threads.some(thread=>thread.unread))?' <span class="newdot" aria-label="New social activity"></span>':''}</span>`,'nav',`data-view="${k}" aria-current="${view===k?'page':'false'}"`,'navitem '+(view===k?'active':''))).join('')}</nav><div class="railfooter">Appropriate Action,<br>Taken Together.<br><br>${preview?'Interactive preview':esc(saveStatus)}</div></aside><main><div class="brand mobilelabel"><img src="./assets/katheko-wordmark.svg?v=62" alt="Kathēkō" width="580" height="120"></div>${preview?'<div class="notice">Preview · sample people and data</div>':''}${({habits:habitPage,social:socialPage,analytics:analyticsPage,profile:profilePage,clients:ownerPage}[view])()}</main></div><dialog id="editor"></dialog><dialog id="notifications" aria-labelledby="notification-title"></dialog>`;if(busy)root.querySelectorAll('button').forEach(b=>b.disabled=true);}
function header(title,sub,action=''){return `<header class="top"><div><p class="eyebrow">${sub}</p><h1>${title}</h1></div>${action}</header>`;}
function period(){if(mode==='day')return [cursor,cursor];if(mode==='week'){const a=C.monday(cursor);return[a,C.add(a,6)];}const a=cursor.slice(0,7)+'-01',d=new Date(a+'T12:00:00Z');d.setUTCMonth(d.getUTCMonth()+1);return[a,C.add(d.toISOString().slice(0,10),-1)];}
function periodControls(){const[a,b]=period();return `<div class="row wrap"><div class="seg" aria-label="Period">${(view==='analytics'?['week','month']:['day','week','month']).map(k=>btn(k[0].toUpperCase()+k.slice(1),'mode',`data-mode="${k}" aria-pressed="${mode===k}"`,mode===k?'selected':'')).join('')}</div><div class="toolbar">${btn('‹','previous','aria-label="Previous period"')}<span class="period">${mode==='month'?fmt(a,{month:'long',year:'numeric'}):a===b?fmt(a):fmt(a)+' – '+fmt(b)}</span>${btn('›','next',`aria-label="Next period" ${b>=now?'disabled':''}`)}${cursor!==now?btn('Today','today','','quiet'):''}</div></div>`;}
function calendar(h,a,b,shared=false,owner=''){let ds=C.dates(a,b);const blanks=!shared&&mode==='month'?((new Date(a+'T12:00:00Z').getUTCDay()+6)%7):0;return `<div class="days ${!shared&&mode==='month'?'calendar':''}">${'<span class="blank"></span>'.repeat(blanks)}${ds.map(d=>{const done=C.completed(h,d,now),disabled=d>now||d<h.startDate||h.archived;return btn(`<small>${fmt(d,{weekday:'short'})}</small><b>${done?'✓':Number(d.slice(-2))}</b>`,shared?'suggest':'toggle',`data-id="${esc(h.id)}" data-date="${d}" data-owner="${esc(owner)}" aria-label="${esc(h.title)} ${d}${done?', completed':', not logged'}" aria-pressed="${done}" ${disabled?'disabled':''}`,'day '+(done?'done ':'')+(d===now?'today':''));}).join('')}</div>`;}
function iconSVG(icon) {
  return `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${icon.path}"/></svg>`;
}
function habitIconPicker(symbol) {
  const active = C.habitIcon(symbol).id;
  return '<fieldset class="icon-picker"><legend>Habit icon</legend><div class="icon-options">' + C.habitIcons.map(icon =>
    `<label title="${icon.label}"><input type="radio" name="symbol" value="${icon.id}" ${icon.id === active ? 'checked' : ''}><span>${iconSVG(icon)}<span class="visually-hidden">${icon.label}</span></span></label>`
  ).join('') + '</div></fieldset>';
}
function habitPage(){const hs=showArchive?state.habits.filter(h=>h.archived):habits(),[a,b]=period(),done=habits().filter(h=>h.logs?.[now]).length,ratio=habits().length?Math.round(done/habits().length*100):0;return header('Make today count.','Your habits',btn('+ Habit','new','','primary'))+`<div class="hero"><div><strong>${done}<span class="muted"> / ${habits().length}</span></strong><p>Habits logged today</p></div><div class="ring" style="--value:${ratio}"><span>${ratio}%</span></div></div>`+periodControls()+`<div>${hs.length?hs.map(h=>{const w=C.week(h,cursor,now);return `<article class="habit"><div class="row"><div class="habit-title"><span class="habit-symbol" aria-hidden="true">${iconSVG(C.habitIcon(h.symbol))}</span><div><h3>${esc(h.title)}</h3><small>${h.archived?'Archived · history preserved':(h.type==='break'?'Avoided · ':'')+w.done+'/'+w.goal+' this week · '+C.streak(h,now)+'w streak'}</small></div></div><div class="toolbar">${h.archived?btn('Restore','archive',`data-id="${h.id}"`,'quiet')+btn('Delete forever','delete-habit',`data-id="${h.id}"`,'quiet'):(mode==='day'?btn(C.completed(h,cursor,now)?'✓':'+','toggle',`data-id="${h.id}" data-date="${cursor}" aria-label="Toggle ${esc(h.title)}" ${cursor>now||cursor<h.startDate?'disabled':''}`,'check '+(C.completed(h,cursor,now)?'done':'')):'')+btn('···','edit',`data-id="${h.id}" aria-label="Edit ${esc(h.title)}"`,'quiet')}</div></div>${mode!=='day'&&!h.archived?calendar(h,a,b):''}</article>`;}).join(''):`<div class="empty"><h2>${showArchive?'Your archive is empty':'Your next chapter starts small.'}</h2>${showArchive?'Archived habits stay in your history.':'Add one habit. Choose a weekly target. Invite someone to keep you accountable.'}</div>`}</div><div class="foot archive-switch">${btn(showArchive?'Active habits':'Archived habits','archive-view','','quiet')}</div>`;}
const expandedPanels = new Map();
function panelStart(key, title) {
  return `<details class="panel collapsible-panel" data-panel="${key}"${expandedPanels.get(key) ? ' open' : ''}><summary><h2>${title}</h2><span class="panel-chevron" aria-hidden="true"></span></summary>`;
}


let support = { account: null, state: 'loading', entries: [] };
let supportRequest = 0;
let supportOwner = null;

const supportTypes = [
  { kind: 'reflection', title: 'Meeting notes & reflections', description: 'Revisit what we discussed, what you learnt and what you want to try next.', empty: 'Your meeting notes will appear here after they are shared.' },
  { kind: 'resource', title: 'Personalised resources & tips', description: 'Find practical ideas and resources chosen for the habits you are working on.', empty: 'Your personalised resources will appear here after they are shared.' }
];

function supportURL(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function supportCards() {
  const current = support.account === user?.id ? support : { state: 'loading', entries: [] };
  if (current.state !== 'active') return '';
  return '<div class="support-grid">' + supportTypes.map(type => {
    const entries = current.entries.filter(entry => entry.kind === type.kind);
    const contents = entries.length ? '<div class="support-entries">' + entries.map(entry => {
      const resource = type.kind === 'resource' && supportURL(entry.resource_url);
      const date = new Date(entry.created_at);
      return '<article class="support-entry"><h3>' + esc(entry.title) + '</h3>' +
        (Number.isFinite(date.getTime()) ? '<small>' + esc(date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })) + '</small>' : '') +
        '<p>' + esc(entry.body) + '</p>' +
        (resource ? '<a target="_blank" rel="noopener noreferrer" href="' + esc(resource) + '">Open resource</a>' : '') + '</article>';
    }).join('') + '</div>' : '<p>' + type.empty + '</p>';
    return '<section class="panel support-card"><small>Premium · Private</small><h2>' + esc(type.title) +
      '</h2><p>' + type.description + '</p>' + contents + '</section>';
  }).join('') + '</div>';
}

async function refreshSupport() {
  const account = user?.id;
  if (!account) return;
  if (preview) {
    const member = typeof location !== 'undefined' && new URLSearchParams(location.search).get('support') === 'member';
    support = { account, state: member ? 'active' : 'locked', entries: member ? [
      { kind: 'reflection', title: 'Make the first step smaller', body: 'Leave the book by the kettle. Try two pages while the water boils.', created_at: new Date().toISOString() },
      { kind: 'resource', title: 'A cue you already have', body: 'Pick something you already do every day and use it as a reminder.', created_at: new Date().toISOString() }
    ] : [] };
  } else {
    const request = ++supportRequest;
    try {
      const { data, error } = await db.rpc('katheko_support_read');
      if (error || !data || typeof data.active !== 'boolean' || !Array.isArray(data.entries)) throw error || Error('Invalid support response');
      if (user?.id !== account || request !== supportRequest) return;
      support = { account, state: data.active ? 'active' : 'locked', entries: data.active ? data.entries : [] };
    } catch {
      if (user?.id !== account || request !== supportRequest) return;
      support = { account, state: 'error', entries: [] };
    }
  }
  if (view === 'analytics' && !$('#editor')?.open) render();
}

async function refreshSupportOwner() {
  if (!user) return;
  if (preview) { supportOwner = previewOwner ? user.id : null; return; }
  const account = user.id;
  try {
    const { data, error } = await db.rpc('katheko_support_is_owner');
    if (user?.id !== account) return;
    supportOwner = !error && data === true ? account : null;
  } catch {
    if (user?.id !== account) return;
    supportOwner = null;
  }
  if (!$('#editor')?.open) render();
}

const ownerWorkspace = { members: [], search: '', offset: 0, client: null, draft: null, loadError: '', loading: false };
let workspaceRequest = 0;
let sharedWithMalav = new Set();
const previewOwner = preview && query.get('owner') === '1';
const sampleMembers = [
  { id: 'sample-1', name: 'Alex Morgan', email: 'alex@example.com', verified: true, support_active: true, unread: true },
  { id: 'sample-2', name: 'Priya Shah', email: 'priya@example.com', verified: true, support_active: false, unread: false },
  { id: 'sample-3', name: 'Sam Lee', email: 'sam@example.com', verified: false, support_active: false, unread: false }
];

async function callWorkspace(operation, account, options = {}) {
  if (previewOwner) {
    const member = sampleMembers.find(item => item.id === account);
    if (operation === 'accounts') {
      return sampleMembers.filter(item => (item.name+' '+item.email).toLowerCase().includes(options.search.toLowerCase()));
    }
    if (operation === 'client') {
      return { ...member, timezone: 'Europe/London', habits: account === 'sample-1' ? state.habits.slice(0, 2) : [],
        drafts: member.drafts || [], published: member.published || [] };
    }
    member.drafts ||= [];
    member.published ||= [];
    if (operation === 'save_draft') {
      member.drafts = [{ ...options, id: options.draft_id }, ...member.drafts.filter(draft => draft.id !== options.draft_id)];
    } else {
      const draft = member.drafts.find(item => item.id === options.draft_id);
      member.drafts = member.drafts.filter(item => item.id !== options.draft_id);
      if (operation === 'publish' && draft) member.published.unshift(draft);
    }
    return {};
  }
  const { data, error } = await db.rpc('katheko_owner_workspace', { operation, account, options });
  if (error) throw error;
  return data;
}

async function loadOwnerWorkspace(clientId = null) {
  if (supportOwner !== user?.id || !user) return;
  const request = ++workspaceRequest;
  ownerWorkspace.loading = true;
  ownerWorkspace.loadError = '';
  ownerWorkspace.draft = null;
  if (!clientId || ownerWorkspace.client?.id !== clientId) ownerWorkspace.client = null;
  render();
  try {
    if (clientId) {
      const person = await callWorkspace('client', clientId);
      if (request === workspaceRequest) ownerWorkspace.client = person;
    } else {
      const members = await callWorkspace('accounts', null, { search: ownerWorkspace.search, offset: ownerWorkspace.offset });
      if (request === workspaceRequest) ownerWorkspace.members = members;
    }
  } catch (error) {
    if (request === workspaceRequest) ownerWorkspace.loadError = error.message || 'Could not load the workspace.';
  } finally {
    if (request === workspaceRequest) {
      ownerWorkspace.loading = false;
      if (view === 'clients') render();
    }
  }
}

async function refreshOwnerView() {
  const request = workspaceRequest;
  const current = ownerWorkspace.client;
  await refreshInbox();
  if (!current || view !== 'clients' || ownerWorkspace.draft || request !== workspaceRequest) return;
  try {
    const person = await callWorkspace('client', current.id);
    if (request !== workspaceRequest || view !== 'clients' || ownerWorkspace.draft) return;
    if (JSON.stringify(person) !== JSON.stringify(ownerWorkspace.client)) {
      ownerWorkspace.client = person;
      render();
    }
  } catch (error) {
    if (request === workspaceRequest && view === 'clients' && error.code === '42501') {
      ownerWorkspace.client = null;
      ownerWorkspace.members = [];
      ownerWorkspace.loadError = 'Owner access is no longer available.';
      render();
    }
  }
}

function ownerHabitHistory(habit, timezone) {
  const date = C.today(timezone);
  const range = C.week(habit, date, date);
  const dates = Object.keys(habit.logs || {}).filter(day => /^\d{4}-\d\d-\d\d$/.test(day) && C.completed(habit, day, date)).sort().reverse();
  const description = habit.archived ? 'Archived' : habit.type === 'break' ? 'Break' : 'Build';
  return '<details class="panel" data-panel="client-habit-'+esc(habit.id)+'"><summary><strong>'+esc(habit.title)+'</strong> · '+
    esc(description)+' · '+range.done+'/'+range.goal+' this week</summary>'+
    '<p class="hint">'+C.streak(habit, date)+' week streak · '+dates.length+' total logged days</p>'+
    (dates.length ? '<ul class="owner-history">'+dates.map(day => '<li><time datetime="'+esc(day)+'">'+esc(fmt(day,{day:'numeric',month:'short',year:'numeric'}))+'</time></li>').join('')+'</ul>' : '<p class="hint">No days logged yet.</p>')+'</details>';
}

function ownerPage() {
  const { members, client, search, offset, loading, loadError, draft } = ownerWorkspace;
  const accountHeading = client ? 'Client overview' : 'Clients';
  const status = loading ? '<p role="status">Loading…</p>' : loadError ? '<p class="error" role="status">'+esc(loadError)+'</p>' : '';
  const top = header(accountHeading, 'Owner workspace', btn('Inbox'+(inbox.owner&&inbox.threads.some(thread=>thread.unread)?' <span class="newdot" aria-label="Unread messages"></span>':''), 'messages'));
  if (supportOwner !== user?.id) return header('Personal space.', 'Your profile');
  if (!client) {
    return top + '<form class="form owner-search" data-form="owner-search"><label>Search accounts<input name="search" maxlength="254" value="'+esc(search)+'" placeholder="Name or email"></label><button type="submit">Search</button></form>'+status+
      (members.length ? '<ul class="owner-members">' + members.map(person => '<li><button data-do="owner-client" data-id="'+esc(person.id)+'"><strong>'+esc(person.name)+'</strong><span>'+esc(person.email || '')+'</span><small>'+
        (person.verified ? person.support_active ? 'Personal Support active' : 'Registered' : 'Email verification pending')+
        (person.unread ? ' · Unread message' : '')+'</small></button></li>').join('')+'</ul>' : loading ? '' : '<p class="hint">No matching accounts.</p>')+
      '<div class="toolbar">'+(offset ? btn('Previous accounts', 'owner-page', 'data-direction="-1"') : '')+
      (members.length === 50 ? btn('Next accounts', 'owner-page', 'data-direction="1"') : '')+'</div>';
  }
  const composer = draft ? '<form class="form panel" data-form="owner-draft"><label>Section<select name="kind"><option value="reflection" '+(draft.kind==='reflection'?'selected':'')+'>Meeting notes &amp; reflections</option><option value="resource" '+(draft.kind==='resource'?'selected':'')+'>Personalised resources &amp; tips</option></select></label>'+
    '<label>Title<input name="title" maxlength="120" required value="'+esc(draft.title)+'"></label><label>What to share<textarea name="body" maxlength="5000" rows="5" required>'+esc(draft.body)+'</textarea></label>'+
    '<label>HTTPS link (optional, resources only)<input type="url" name="resource_url" maxlength="2048" value="'+esc(draft.resource_url)+'"></label>'+
    '<div class="toolbar"><button class="primary">Save private draft</button>'+btn('Cancel','owner-draft-close')+'</div></form>' : '';
  return top+'<div class="toolbar">'+btn('Back to clients','owner-clients')+'</div>'+
    '<section class="panel"><h2>'+esc(client.name)+'</h2><p class="hint">'+esc(client.email || '')+'</p><div class="toolbar">'+
      (client.verified ? btn('Message', 'owner-message') + btn(client.support_active ? 'End Personal Support' : 'Grant Personal Support', 'owner-access') : '<span class="hint">Email verification pending</span>')+'</div></section>'+status+
    '<section><h2>Shared habits</h2>'+(client.habits.length ? client.habits.map(habit=>ownerHabitHistory(habit,client.timezone)).join('') : '<p class="hint">This person hasn’t shared a habit with you.</p>')+'</section>'+
    '<section class="panel"><h2>Meeting notes and resources</h2><p class="hint">Drafts are private. Publishing sends the entry to '+esc(client.name)+'’s Analytics.</p>'+
      (client.support_active ? '' : '<p class="hint">Personal Support must be active to publish.</p>')+
      btn('New draft','owner-new-draft')+composer+
      client.drafts.map(item=>'<article class="owner-entry"><h3>'+esc(item.title)+'</h3><p>'+esc(item.body)+'</p><div class="toolbar">'+btn('Edit draft','owner-edit-draft','data-id="'+esc(item.id)+'"')+
        (client.support_active ? btn('Publish','owner-publish','data-id="'+esc(item.id)+'"','primary') : '')+btn('Discard','owner-discard','data-id="'+esc(item.id)+'"','quiet')+'</div></article>').join('')+
      (client.published.length ? '<details><summary>Published to client</summary>'+client.published.map(item=>'<article class="owner-entry"><h3>'+esc(item.title)+'</h3><p>'+esc(item.body)+'</p>'+(supportURL(item.resource_url)?'<a href="'+esc(item.resource_url)+'" rel="noopener" target="_blank">Open resource</a>':'')+'</article>').join('')+'</details>' : '')+'</section>';
}

async function ownerAction(action, button) {
  if (supportOwner !== user?.id || ownerWorkspace.loading) return;
  const client = ownerWorkspace.client;
  if (action === 'owner-clients') return loadOwnerWorkspace();
  if (action === 'owner-client') return loadOwnerWorkspace(button.dataset.id);
  if (action === 'owner-page') {
    ownerWorkspace.offset = Math.max(0, ownerWorkspace.offset + 50 * Number(button.dataset.direction));
    return loadOwnerWorkspace();
  }
  if (!client) return;
  if (action === 'owner-message') {
    await refreshInbox();
    return openInbox({ id: client.id, name: client.name }, button);
  }
  if (action === 'owner-draft-close' || action === 'owner-new-draft' || action === 'owner-edit-draft') {
    ownerWorkspace.draft = action === 'owner-draft-close' ? null : action === 'owner-new-draft'
      ? { id: id(), kind: 'reflection', title: '', body: '', resource_url: '' }
      : client.drafts.find(item => item.id === button.dataset.id);
    return render();
  }
  const descriptions = {
    'owner-access': (client.support_active ? 'End' : 'Grant') + ' Personal Support for ' + client.name + '?',
    'owner-publish': 'Publish this draft to ' + client.name + '’s Analytics?',
    'owner-discard': 'Discard this private draft?'
  };
  if (!descriptions[action] || !confirm(descriptions[action])) return;
  const session = user.id;
  button.disabled = true;
  try {
    if (action === 'owner-access') {
      if (previewOwner) sampleMembers.find(person => person.id === client.id).support_active = !client.support_active;
      else {
        const { error } = await db.rpc('katheko_support_set_access',{client_id: client.id, enabled: !client.support_active});
        if (error) throw error;
      }
    } else {
      await callWorkspace(action === 'owner-publish' ? 'publish' : 'discard_draft', client.id, { draft_id: button.dataset.id });
    }
    if (user?.id === session && ownerWorkspace.client?.id === client.id && view === 'clients') {
      await loadOwnerWorkspace(client.id);
    }
  } catch (error) { if (user?.id === session) toast(error.message); }
  finally { button.disabled = false; }
}

async function saveOwnerDraft(fields) {
  const client = ownerWorkspace.client;
  const draft = ownerWorkspace.draft;
  if (supportOwner !== user?.id || !client || !draft) return;
  const resource = fields.resource_url.trim();
  if (resource && (fields.kind !== 'resource' || !supportURL(resource))) throw Error('Use an HTTPS link for a personalised resource.');
  if (!fields.title.trim() || !fields.body.trim()) throw Error('Enter a title and text before saving.');
  const session = user.id;
  await callWorkspace('save_draft', client.id, { ...fields, draft_id: draft.id });
  if (user?.id === session && view === 'clients' && ownerWorkspace.client?.id === client.id) {
    await loadOwnerWorkspace(client.id);
    toast('Private draft saved.');
  }
}

async function shareHabitWithMalav(habit = null) {
  const session = user?.id;
  const editor = $('#editor');
  let selected;
  if (preview) {
    if (habit) {
      if (sharedWithMalav.has(habit.id)) sharedWithMalav.delete(habit.id);
      else sharedWithMalav.add(habit.id);
    }
    selected = [...sharedWithMalav];
  } else {
    const { data, error } = await db.rpc('katheko_owner_sharing', habit ? { habit: habit.id, enabled: !sharedWithMalav.has(habit.id) } : {});
    if (error) throw error;
    selected = data;
  }
  if (session !== user?.id || view !== 'profile') return;
  sharedWithMalav = new Set(selected);
  editor.innerHTML = '<h2>Share habits with Malav</h2><p class="hint">Choose which habits Malav can see, including their full log history. You can stop sharing at any time.</p><ul class="owner-members">'+
    state.habits.map(item=>'<li>'+btn(esc(item.title)+' · '+(sharedWithMalav.has(item.id)?'Stop sharing':'Share with Malav'),'owner-share-toggle','data-id="'+esc(item.id)+'" aria-pressed="'+sharedWithMalav.has(item.id)+'"')+'</li>').join('')+'</ul>'+
    (!state.habits.length?'<p class="hint">Add a habit before sharing it.</p>':'')+'<div class="toolbar">'+btn('Done','close')+'</div>';
  if (!editor.open) editor.showModal();
}

function analyticsPage(){
if(mode==='day')mode='week';
const hs=habits(),[start,end]=period(),monthly=mode==='month',label=monthly?'Monthly':'Weekly';
const rows=hs.map(h=>({h,m:monthly?C.month(h,cursor,now):C.week(h,cursor,now)}));
const eligible=rows.filter(r=>r.m.goal>0),goal=eligible.reduce((n,r)=>n+r.m.goal,0),done=eligible.reduce((n,r)=>n+Math.min(r.m.goal,r.m.done),0),pct=goal?Math.round(done/goal*100):0;
return header('See your rhythm.','Your analytics')+periodControls()+`<section class="panel analytics-progress"><h2>${label} progress</h2><div class="stats"><div class="stat"><strong>${pct}%</strong><span>${label} target progress</span></div><div class="stat"><strong>${rows.reduce((n,r)=>n+r.m.done,0)}</strong><span>Logs this ${mode}</span></div><div class="stat"><strong>${eligible.filter(r=>r.m.met).length} / ${eligible.length}</strong><span>${label} targets met</span></div></div></section>${panelStart('targets',label+' targets')}<small>${fmt(start)} – ${fmt(end)}</small>${rows.map(({h,m})=>`<div class="habit"><div class="row"><div><h3>${esc(h.title)}</h3><small>${m.goal?m.met?'Target met':'In progress':'Not active in this period'}</small></div><span>${m.done} / ${m.goal}</span></div><div class="bar" role="meter" aria-label="${esc(h.title)} ${mode} progress" aria-valuenow="${m.percent}" aria-valuemin="0" aria-valuemax="100"><i style="width:${m.percent}%"></i></div></div>`).join('')||'<p class="empty">Add a habit to see progress.</p>'}</details>${panelStart('daily-activity','Daily activity')}${C.dates(start,end<now?end:now).map(d=>`<div class="row activity"><span>${fmt(d,{weekday:'short',day:'numeric',month:'short'})}</span><strong>${hs.reduce((n,h)=>n+C.count(h,d,d),0)} logs</strong></div>`).join('')||'<p class="empty">No elapsed days in this period.</p>'}</details>`+supportCards();
}

function activityItems(){return C.socialActivity(social,user?.id);}
function activity(){return activityItems().filter(x=>seenActivity[x.key]!==x.signature);}
function restoreSeen(){try{seenActivity=JSON.parse(localStorage.getItem('katheko-v2-seen-'+user.id)||'{}')||{};}catch{seenActivity={};}}
let inbox = { account: null, owner: false, threads: [] };
let conversation;
let refreshingInbox = false;
let previewMessages = [{ id: 1, from_owner: true, body: 'What is one action you can make time for this week?' }];
let previewSeen = 0;

async function messageAPI(operation, data = {}) {
  if (preview) {
    const thread = { id: user.id, name: 'Malav', unread: previewSeen < 1 };
    if (operation === 'status') return previewOwner ? {owner:true,threads:[sampleMembers[0]]} : { owner: false, threads: [thread] };
    if (operation === 'seen') previewSeen = Math.max(previewSeen, data.seen_through);
    if (operation === 'send') previewMessages.push({ id: previewMessages.length + 1, body: data.body, from_owner: previewOwner });
    if (operation === 'read') return { messages: previewMessages, older: false };
    return {};
  }
  const { data: result, error } = await db.rpc('katheko_support_messages', { operation, ...data });
  if (error) throw error;
  return result;
}

async function refreshInbox() {
  const account = user?.id;
  if (!account || refreshingInbox) return;
  refreshingInbox = true;
  try {
    const data = await messageAPI('status');
    if (account !== user?.id) return;
    inbox = { account, ...data };
    if (!inbox.owner && conversation?.thread && !inbox.threads.some(thread => thread.id === conversation.thread.id)) {
      conversation.dialog.close();
    }
  } catch {
    // Circle and base app continue working during a staged backend rollout.
    if (account === user?.id) inbox = { account: null, owner: false, threads: [] };
  } finally { refreshingInbox = false; }
}

function drawInbox(current) {
  const { dialog, thread, rows, older, requestError } = current;
  const input = dialog.querySelector('textarea');
  const draft = input?.value || '';
  const selection = input === document.activeElement ? [input.selectionStart, input.selectionEnd] : null;
  dialog.innerHTML = `<header class="row"><h2 id="messages-title">${thread ? esc(thread.name) : 'Inbox'}</h2><form method="dialog"><button>Close</button></form></header>
    ${thread ? `${inbox.owner ? btn('All conversations', 'messages-list', '', 'quiet') : ''}
      ${older ? btn('Load older messages', 'messages-older', '', 'quiet') : ''}
      <ul class="message-list" aria-label="Conversation">${rows.map(row => {
        const own = row.from_owner === inbox.owner;
        const stamp = row.created_at && new Date(row.created_at);
        const time = stamp && Number.isFinite(stamp.getTime()) ? ` <time datetime="${esc(row.created_at)}">${esc(stamp.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</time>` : '';
        return `<li class="${own ? 'mine' : ''}"><strong>${own ? 'You' : esc(thread.name)}</strong>${time}<p>${esc(row.body)}</p></li>`;
      }).join('')}</ul>
      ${rows.length ? '' : '<p class="hint">No messages yet.</p>'}
      <form data-form="support-message" class="form"><label>Message<textarea name="body" maxlength="2000" required></textarea></label><p class="hint">Send a note about your habits or next action. This inbox is checked periodically.</p><button class="primary">Send</button></form>`
      : `<ul class="notification-list">${inbox.threads.map(item => `<li>${btn(esc(item.name) + (item.unread ? ' <span class="newdot" aria-label="Unread messages"></span>' : ''), 'messages-thread', `data-id="${esc(item.id)}"`)}</li>`).join('')}</ul><p class="hint">Start a new conversation from Clients.</p>`}
    <p class="error" role="status">${esc(requestError)}</p>`;
  const updated = dialog.querySelector('textarea');
  if (updated) {
    updated.value = draft;
    if (selection) {
      updated.focus({ preventScroll: true });
      updated.setSelectionRange(...selection);
    }
  }
}

async function loadConversation(thread, before, background = false) {
  const current = conversation;
  if (!current || current.loading) return;
  if (current.thread?.id !== thread.id) {
    Object.assign(current, { thread, rows: [], older: false, requestError: '', pending: null, seen: 0 });
    current.dialog.replaceChildren();
  }
  current.loading = true;
  try {
    const { messages, older } = await messageAPI('read', { client_id: thread.id, ...(before ? { before_id: before } : {}) });
    if (current !== conversation) return;
    const previous = current.rows.at(-1)?.id;
    const byId = new Map(current.rows.map(row => [row.id, row]));
    for (const row of messages) byId.set(row.id, row);
    current.rows = [...byId.values()].sort((a, b) => a.id - b.id);
    if (before || current.drawnThread !== thread.id) current.older = older;
    const latest = messages.at(-1)?.id;
    if (!background || latest !== previous) {
      current.requestError = '';
      drawInbox(current);
    }
    current.drawnThread = thread.id;
    if (!before && latest > (current.seen || 0)) {
      await messageAPI('seen', { client_id: thread.id, seen_through: latest });
      current.seen = latest;
      await refreshInbox();
    }
  } catch (error) {
    if (current !== conversation) return;
    if (error.code === '42501') {
      current.dialog.replaceChildren();
      current.dialog.close();
      await refreshInbox();
      render();
    } else {
      current.requestError = error.message || 'The conversation could not be loaded.';
      if (!background) drawInbox(current);
    }
  } finally { current.loading = false; }
}

async function openInbox(initialThread = null, opener = document.activeElement) {
  if (conversation || inbox.account !== user?.id || (!inbox.owner && !inbox.threads.length)) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'support-inbox';
  dialog.setAttribute('aria-labelledby', 'messages-title');
  const current = { dialog, thread: null, rows: [], older: false };
  conversation = current;
  dialog.addEventListener('close', () => {
    conversation = undefined;
    clearInterval(current.timer);
    dialog.remove();
    render();
    (opener?.isConnected ? opener : $('[data-do="messages"]'))?.focus({ preventScroll: true });
  }, { once: true });
  document.body.append(dialog);
  drawInbox(current);
  dialog.showModal();
  if (initialThread || !inbox.owner) await loadConversation(initialThread || inbox.threads[0]);
  if (current !== conversation) return;
  current.timer = setInterval(() => {
    if (current !== conversation) { clearInterval(current.timer); return; }
    if (document.visibilityState === 'visible' && current.thread && !current.sending) {
      void loadConversation(current.thread, undefined, true);
    }
  }, 15000);
}

async function sendSupportMessage(value, form) {
  const current = conversation;
  const body = value.trim();
  if (!current?.thread || current.sending || !body) return;
  const pending = current.pending?.body === body ? current.pending : { body, key: id() };
  current.pending = pending;
  current.sending = true;
  try {
    await messageAPI('send', { client_id: current.thread.id, body, message_key: pending.key });
    if (current !== conversation) return;
    current.pending = null;
    form.reset();
    await loadConversation(current.thread);
  } catch (error) {
    if (current !== conversation) return;
    current.requestError = error.message || 'Message could not be sent. Try again.';
    drawInbox(current);
  } finally { current.sending = false; }
}
function socialTools() {
  const unread = activity().length > 0;
  const bell = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 8-3 9h18c0-1-3-2-3-9M10 21h4"/></svg>';
  const messageUnread = inbox.threads.some(thread => thread.unread);
  const bubble = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h18v12H8l-5 4z"/></svg>';
  const messages = inbox.account === user?.id && (inbox.owner || inbox.threads.length)
    ? btn(bubble + (messageUnread ? '<span class="newdot" aria-hidden="true"></span>' : ''), 'messages', `aria-label="Messages with Malav${messageUnread ? ', unread' : ''}" aria-haspopup="dialog"`, 'social-icon') : '';
  return `<div class="toolbar social-tools">${btn('↻','reload-social','aria-label="Refresh friends"','social-icon')}${btn(bell + (unread ? '<span class="newdot" aria-hidden="true"></span>' : ''),'notifications',`aria-label="Notifications${unread ? ', new activity' : ''}" aria-haspopup="dialog"`,'social-icon')}${messages}</div>`;
}
function showNotifications() {
  const dialog = $('#notifications');
  const items = activityItems();
  dialog.innerHTML = `<div class="notification-content"><header class="row"><h2 id="notification-title">Notifications</h2><form method="dialog"><button autofocus>Close</button></form></header>${items.length ? `<ul class="notification-list">${items.map(item => `<li>${seenActivity[item.key] !== item.signature ? '<span class="newdot" role="img" aria-label="New notification"></span>' : '<span></span>'}<span>${esc(item.label)}</span></li>`).join('')}</ul>` : '<p class="empty">No notifications yet.</p>'}</div>`;
  dialog.showModal();
  seenActivity = Object.fromEntries(items.map(item => [item.key, item.signature]));
  try { localStorage.setItem('katheko-v2-seen-'+user.id, JSON.stringify(seenActivity)); } catch {}
  dialog.addEventListener('close', () => {
    render();
    $('[data-do="notifications"]')?.focus({ preventScroll: true });
  }, { once: true });
}

function sharedControls(friend, start, end) {
  const data = `data-friend="${esc(friend)}"`;
  return `<div class="toolbar shared-week">${btn('‹','shared-previous',`${data} aria-label="Previous shared week"`)}<span class="period">${fmt(start)} – ${fmt(end)}</span>${btn('›','shared-next',`${data} aria-label="Next shared week" ${end >= now ? 'disabled' : ''}`)}${start !== C.monday(now) ? btn('This week','shared-today',data,'quiet') : ''}</div>`;
}
function friendCard(person) {
  const lead = (person.myGain || 0) - (person.gain || 0);
  const together = Math.max(0, Math.min(person.myGain || 0, person.gain || 0));
  const outgoing = social.shares.filter(share => share.owner_id === user.id && share.friend_id === person.id);
  const incoming = social.shares.filter(share => share.owner_id === person.id && share.friend_id === user.id);
  const start = C.monday(sharedWeeks.get(person.id) || now), end = C.add(start, 6);
  return `<article class="social-card friend-card" aria-label="${esc(person.name)}">
    <div class="friend-card-header">
      <div class="friend-identity"><span class="avatar" aria-hidden="true">${esc(person.name.slice(0, 2).toUpperCase())}</span><div><h3>${esc(person.name)}</h3><small>${person.xp || 0} points</small></div></div>
      <div class="friend-score">
        <dl><div><dt>Your lead</dt><dd class="${lead > 0 ? 'positive' : ''}">${lead >= 0 ? '+' : ''}${lead}</dd></div><div><dt>Together</dt><dd>${together}</dd></div></dl>
        ${btn('Share', 'share', `data-friend="${esc(person.id)}" aria-label="Share a habit with ${esc(person.name)}"`, 'social-action')}
      </div>
    </div>
    <div class="friend-shares"><h4>You're sharing</h4>${outgoing.map(sharingCard).join('') || '<p class="muted">No habits shared yet.</p>'}</div>
    <div class="friend-shares"><h4>Shared with you</h4>${incoming.length ? sharedControls(person.id, start, end) + incoming.map(share => `<div class="shared-habit"><h5>${esc(share.habit.title)}</h5>${calendar(share.habit,start,end,true,share.owner_id)}${btn('Track this together','track-together',`data-id="${esc(share.habit_id)}" data-owner="${esc(share.owner_id)}"`,'quiet')}</div>`).join('') : '<p class="muted">No habits shared yet.</p>'}</div>
  </article>`;
}

function sharingCard(share) {
  const title = share.habit?.title || share.habit_id;
  const recipient = share.friend_name || social.friends.find(friend => friend.id === share.friend_id)?.name || 'friend';
  return `<div class="social-card sharing-card">
    <span>${esc(title)}</span>
    ${btn('Stop sharing', 'unshare', `data-id="${esc(share.habit_id)}" data-friend="${esc(share.friend_id)}" aria-label="Stop sharing ${esc(title)} with ${esc(recipient)}"`, 'social-action')}
  </div>`;
}

function editHistoryEntry(edit) {
  const title = edit.owner_id === user.id
    ? state.habits.find(habit => habit.id === edit.habit_id)?.title
    : social.shares.find(share => share.owner_id === edit.owner_id && share.habit_id === edit.habit_id)?.habit?.title;
  return `<div class="activity">
    <h3>${esc(title || 'Habit unavailable')}</h3>
    <p>${esc(edit.actor_name || 'Friend')} suggested <strong>${edit.completed ? 'completed' : 'not completed'}</strong> · ${esc(edit.log_date)}</p>
    ${edit.reason ? `<p>${esc(edit.reason)}</p>` : ''}
    <span class="badge">${esc(edit.status)}</span>
    ${edit.owner_id === user.id && edit.status === 'pending' ? `<div class="toolbar">${btn('Apply','resolve',`data-id="${esc(edit.id)}" data-accept="true"`)}${btn('Decline','resolve',`data-id="${esc(edit.id)}" data-accept="false"`,'quiet')}</div>` : ''}
  </div>`;
}

function socialPage() {
  const requests = social.incoming.length || social.outgoing.length;
  return header('Better together.','Your circle',socialTools()) + `
    <form data-form="search" class="row"><input name="query" aria-label="Find a friend" placeholder="Find by name or username" required minlength="2" maxlength="60"><button class="primary">Find</button></form>
    ${socialError ? `<p class="error hint" role="alert">${esc(socialError)}</p>` : ''}
    ${social.results.map(person => `<div class="row friend"><span>${esc(person.display_name || person.username)}</span>${btn('Connect','request',`data-id="${esc(person.id)}"`)}</div>`).join('')}
    ${requests ? panelStart('requests','Requests') +
      social.incoming.map(person => `<div class="row friend"><span>${esc(person.name)} wants to connect</span>${btn('Accept','accept',`data-id="${esc(person.id)}"`)}${btn('Decline','decline',`data-id="${esc(person.id)}"`,'quiet')}</div>`).join('') +
      social.outgoing.map(person => `<div class="row friend"><span>${esc(person.name)} · request sent</span>${btn('Cancel','cancel',`data-id="${esc(person.id)}"`,'quiet')}</div>`).join('') + '</details>' : ''}
    <section class="panel"><h2>Friends <span class="muted">${social.friends.length}</span></h2>
      <div class="social-cards">${social.friends.map(friendCard).join('') || '<p class="muted">Find your first accountability partner.</p>'}</div>
    </section>
    ${panelStart('edit-history','Edit history')}${social.edits.map(editHistoryEntry).join('') || '<p class="hint">Suggestions and decisions stay visible here.</p>'}</details>`;
}
function profilePage(){const xp=total(),level=Math.floor(Math.sqrt(xp/100))+1;return header('Personal space.','Your profile')+`<div class="profilehead"><div class="avatar">${esc(name().slice(0,2).toUpperCase())}</div><div><h2>${esc(name())}</h2><p class="muted">${esc(user.email)}</p></div></div><div class="stats"><div class="stat"><strong>${xp}</strong><span>Habit points</span></div><div class="stat"><strong>${level}</strong><span>Level</span></div><div class="stat"><strong>${social.friends.length}</strong><span>Accountability partners</span></div></div><div class="panel"><h2>Help</h2><p class="hint">Tracking, analytics, points, privacy and archived habits—explained in one place.</p><div class="toolbar foot">${btn('How Katheko works','help-open','','primary')}${btn('Replay tutorial','tutorial-open','','quiet')}</div></div><section class="panel"><h2>Personal support</h2><div class="toolbar foot">${btn('Share habits with Malav','owner-share')}<a class="button-link" href="${freeIntroductionURL}" target="_blank" rel="noopener">Arrange a free introduction</a></div></section><div class="panel"><h2>Extra resources</h2><p class="hint">Explore ideas from Mind &amp; Method to build habits, reflect and try new tools in daily life.</p><div class="toolbar foot"><a href="https://malavbadrakiya.blogspot.com/search/label/Mind%20%26%20Method" target="_blank" rel="noopener">Read Mind &amp; Method</a></div></div><div class="panel"><h2>Your data</h2><div class="toolbar foot">${btn('Export account','export')}${btn('Timezone: '+esc(state.timezone),'timezone')}${btn('Reload cloud data','reload')}${btn('Sign out','logout','','quiet')}${btn('Delete account','delete-account','','quiet')}</div><p class="hint status">${preview?'Sample account. Nothing is sent to the live app.':esc(saveStatus||'Connected to your account.')}</p></div>`;}
function showHelp(){const dialog=$('#editor');dialog.innerHTML=`<p class="eyebrow">Help</p><h2>How Katheko works</h2><div class="help-document"><h3>The basic rhythm</h3><p>Log a habit on the day you complete it. Build habits mark an action done; break habits mark a day you successfully avoided the behaviour. Weekly targets are the main measure of consistency.</p><h3>Days, weeks and months</h3><p>Weeks run Monday–Sunday. Monthly targets include eligible days and scheduled target changes. Future days never count as complete, and changing the visible period does not change your data.</p><h3>Points</h3><p><strong>+10</strong> for a logged day and <strong>+30</strong> when a weekly target is met. Undoing a log recalculates points. Earlier V1 seasons, loops, notes and XP remain in your account export.</p><h3>Friends and privacy</h3><p>Friends only see habits you explicitly share. They can suggest corrections, but you decide whether to apply them. Stop sharing removes access without deleting your habit.</p><h3>Messages with Malav</h3><p>You can message Malav from Social on any plan. Messages exchanged during paid support are deleted 90 days after that support period ends. Other messages are kept while you have an account.</p><h3>Archived habits</h3><p>Archiving preserves a habit and its history. Restore it whenever you need it. Permanent deletion is only available from Archived habits and cannot be undone.</p></div><div class="toolbar foot">${btn('Close','close','','primary')}${btn('Replay tutorial','tutorial-open','','quiet')}</div>`;dialog.showModal();}
function auth(){if(recovery)return `<div class="auth"><h1>Choose a new password.</h1><form class="form" data-form="password"><label>New password<input name="password" type="password" required minlength="8" autocomplete="new-password"></label><button class="primary">Update password</button></form></div>`;return `<div class="auth"><div class="brand"><img src="./assets/katheko-wordmark.svg?v=62" alt="Kathēkō" width="580" height="120"></div><p class="eyebrow">Appropriate Action, Taken Together.</p><h1>${authMode==='signup'?'Start with one habit.':'Welcome back.'}</h1>${authStatus()}<form class="form" data-form="auth">${authMode==='signup'?'<label>Name<input name="name" required maxlength="80" autocomplete="name"></label>':''}<label>Email<input name="email" type="email" value="${esc(authEmail)}" required autocomplete="email"></label><label>Password<input name="password" type="password" required minlength="${authMode==='signup'?'8':'1'}" autocomplete="${authMode==='signup'?'new-password':'current-password'}"></label><button class="primary">${authMode==='signup'?'Create account':'Sign in'}</button><p role="alert" id="autherror" class="error"></p></form><div class="foot">${btn(authMode==='signup'?'Already have an account?':'Create an account','auth-mode','','quiet')}${btn('Forgot password?','recover','','quiet')}${authNotice === 'pending' || authNotice === 'link-error' ? btn('Resend verification email','resend-signup','','quiet') : ''}</div><p class="foot"><a href="${freeIntroductionURL}" target="_blank" rel="noopener">Arrange a free introduction</a></p></div><dialog id="verify-email" aria-labelledby="verify-email-title"></dialog>`;}
const tutorialSteps = [
  ['Habits', 'Choose a habit', 'In Habits, press + Habit to choose one change.', [['+ Habit', 'Open the form for a new habit.']]],
  ['Habits', 'Set it up', 'Choose a build or break habit, set a weekly target and pick an icon. The green diamond is the default.', [['Habit name', 'Read 20 minutes'], ['Build a habit', 'Do something more often.'], ['Break a habit', 'Go without something.'], ['Days per week', 'Try 3 days.'], ['Habit icon', 'Pick a symbol or keep the diamond, then save.']]],
  ['Habits', 'Try logging a day', 'Tick a build habit when you do it. Tick a break habit when you avoid it. Tap again to undo.', []],
  ['Social', 'Share with a friend', 'Tap a day on a habit a friend shared with you to suggest a correction. Your friend decides whether to apply it.', [['Connect', 'Send them a request.'], ['Share', 'Once they accept, choose which habit they can see.'], ['Suggest a correction', 'Tap a day under Shared with you and explain why.']]],
  ['Analytics', 'See your progress', 'Switch between a monthly and weekly view of your progress.', [['Week or Month', 'Choose how much time to look at.'], ['Read 20 minutes', '2 of 3 days logged.']]],
  ['Profile', 'Find help again', 'Replay this guide from Help, explore Extra resources or arrange a free introduction with Malav.', [['Replay tutorial', 'Start these steps again whenever you need them.']]]
];
const tutorialClips = ['choose-habit', 'set-target', 'log-a-day', 'share-a-habit', 'review-progress', 'find-support'];
let tutorial = null;

function showTutorial(firstRun = false) {
  if (tutorial) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'tutorial';
  dialog.setAttribute('aria-labelledby', 'tutorial-title');
  tutorial = { dialog, opener: document.activeElement, firstRun, step: 0, checked: false, saving: false };
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    finishTutorial(false).catch(error => toast(error.message));
  });
  document.body.append(dialog);
  renderTutorial();
  dialog.showModal();
}

function renderTutorial(focus = '#tutorial-title') {
  const { dialog, step, checked, firstRun, saving } = tutorial;
  const [section, title, instruction, cues] = tutorialSteps[step];
  const last = step === tutorialSteps.length - 1;
  const play = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const video = `<video class="tutorial-video" controls muted playsinline ${play ? 'autoplay' : ''} preload="metadata" src="./tutorial/${tutorialClips[step]}.mp4" aria-label="Video walkthrough: ${title}"></video>`;
  const practice = step === 2;
  const progress = section === "Analytics" ? '<div class="bar" aria-hidden="true"><i style="width:67%"></i></div>' : "";
  const visual = practice
    ? `<div class="row"><div><strong>Read 20 minutes</strong><small>Today</small></div>${btn(checked ? '✓' : '○', 'tutorial-sample', `aria-label="Mark sample habit for today" aria-pressed="${checked}"`, checked ? 'selected' : '')}</div><p class="hint" role="status">${checked ? 'Marked for today.' : 'No tick for today.'}</p>`
    : `<dl>${cues.map(([label, detail]) => `<dt>${label}</dt><dd>${detail}</dd>`).join('')}</dl>${progress}`;
  const playback = dialog.querySelector('video.tutorial-video');
  const playbackTime = playback?.currentTime;
  const paused = playback?.paused;
  dialog.innerHTML = `<p class="eyebrow">${section} · ${step + 1} of ${tutorialSteps.length}</p>
    <h2 id="tutorial-title" tabindex="-1" autofocus>${title}</h2>
    <p>${instruction}</p>
    ${video}
    ${last ? `<p><a href="${freeIntroductionURL}" target="_blank" rel="noopener">Arrange a free introduction</a></p>` : ''}
    ${practice ? '<div class="tutorial-example"><small class="muted">Practice only</small>' + visual + '</div>'
      : '<details class="tutorial-example"><summary>Read the steps</summary>' + visual + '</details>'}
    <div class="toolbar foot">
      ${step ? btn('Back', 'tutorial-back') : ''}
      ${last ? btn('Add a habit', 'tutorial-add', '', 'primary') + btn('Done', 'tutorial-done') : btn('Next', 'tutorial-next', '', 'primary')}
      ${last ? '' : btn(firstRun ? 'Skip tutorial' : 'Close tutorial', 'tutorial-done', '', 'quiet')}
    </div><p class="hint" role="status">${saving ? 'Saving tutorial preference…' : ''}</p>`;
  const next = dialog.querySelector('video.tutorial-video');
  if (playback?.src && playback.src === next?.src && Number.isFinite(playbackTime)) {
    next.currentTime = playbackTime;
    if (paused) { next.autoplay = false; next.pause(); }
  }
  if (saving) dialog.querySelectorAll('button').forEach(button => button.disabled = true);
  dialog.querySelector(focus).focus();
}

function closeTutorial(restoreFocus = true) {
  if (!tutorial) return;
  const { dialog, opener } = tutorial;
  tutorial = null;
  dialog.close();
  dialog.remove();
  if (restoreFocus) {
    const target = opener?.isConnected && opener !== document.body ? opener : $('[data-do="new"]');
    target?.focus();
  }
}

async function finishTutorial(addHabit) {
  const current = tutorial;
  if (!current || current.saving) return;
  if (current.firstRun && !preview) {
    current.saving = true;
    renderTutorial();
    const saved = await mutate(() => { state.webTutorialVersion = 1; });
    if (tutorial !== current) return;
    if (!saved) {
      current.saving = false;
      closeTutorial();
      return;
    }
  }
  closeTutorial(!addHabit);
  if (addHabit) {
    view = 'habits';
    render();
    openEditor();
  }
}

function maybeShowTutorial() {
  const created = Date.parse(user?.created_at);
  if (state && !recovery && created >= Date.parse('2026-11-23T00:00:00Z') && !state.webTutorialVersion) showTutorial(true);
}

function openEditor(h){$('#editor').innerHTML=`<h2>${h?'Edit habit':'Start something good.'}</h2><form data-form="habit" class="form"><input type="hidden" name="id" value="${esc(h?.id||'')}"><label>Habit name<input name="title" required maxlength="80" value="${esc(h?.title||'')}" placeholder="Read 20 minutes" autofocus></label><label>Direction<select name="type"><option value="build">Build a habit</option><option value="break" ${h?.type==='break'?'selected':''}>Break a habit</option></select></label><label>Days per week<input name="target" type="number" min="1" max="7" required value="${h?.weeklyTarget||4}"></label>${habitIconPicker(h?.symbol)}${h?'<p class="hint">Target changes begin next Monday. Earlier weeks keep their targets.</p>':''}<div class="toolbar"><button class="primary">Save habit</button>${btn('Cancel','close','','quiet')}${h?btn(h.archived?'Restore':'Archive','archive',`data-id="${h.id}"`,'quiet'):''}</div></form>`;$('#editor').showModal();}
async function refreshSocial() {
  if (preview) { await refreshInbox(); render(); return; }
  const account = user?.id;
  socialError = '';
  try {
    const {data,error} = await db.rpc('katheko_v2_social');
    if (account !== user?.id) return;
    if (error) throw error;
    social = {...data,results:social.results};
  } catch (e) {
    if (account !== user?.id) return;
    socialError = 'Could not load your circle. '+e.message;
  }
  await refreshInbox();
  if (view !== 'clients' && !$('#notifications')?.open && !conversation) render();
}
async function rpc(fn,args){if(preview)return true;const {error}=await db.rpc(fn,args);if(error){toast(error.message);return false;}return true;}
async function act(b){now=C.today(state?.timezone);const a=b.dataset.do,h=state?.habits.find(h=>h.id===b.dataset.id);if(busy)return;
if(a==='tutorial-open'){if($('#editor')?.open)$('#editor').close();showTutorial();return;}
if(a==='help-open'){showHelp();return;}
if(a==='tutorial-done'||a==='tutorial-add'){await finishTutorial(a==='tutorial-add');return;}
if(a==='tutorial-next'||a==='tutorial-back'){tutorial.step+=a==='tutorial-next'?1:-1;renderTutorial();return;}
if(a==='tutorial-sample'){tutorial.checked=!tutorial.checked;renderTutorial('[data-do="tutorial-sample"]');return;}
if(a==='nav'){view=b.dataset.view;render();if(view==='social'||view==='profile')await refreshSocial();if(view==='analytics')await refreshSupport();if(view==='clients'){await refreshInbox();await loadOwnerWorkspace();}}
if(a==='support-retry')await refreshSupport();
if (a === 'owner-share' || a === 'owner-share-toggle') {
  b.disabled = true;
  try { await shareHabitWithMalav(a === 'owner-share-toggle' ? h : null); } catch (error) { toast(error.message); }
  finally { b.disabled = false; }
  return;
}
if (a.startsWith('owner-')) { await ownerAction(a,b); return; }
if (a === 'messages') { await openInbox(); return; }
if (a === 'messages-list' && conversation && !conversation.loading && !conversation.sending) {
  Object.assign(conversation, { thread: null, drawnThread: null, older: false, pending: null, rows: [], requestError: '' });
  drawInbox(conversation); return;
}
if (a === 'messages-thread') {
  const thread = inbox.threads.find(item => item.id === b.dataset.id);
  if (thread) await loadConversation(thread);
  return;
}
if (a === 'messages-older' && conversation?.rows.length) {
  await loadConversation(conversation.thread, conversation.rows[0].id); return;
}
if (a === 'notifications') { showNotifications(); return; }
if (['shared-previous','shared-next','shared-today'].includes(a)) {
  const friend = b.dataset.friend;
  const week = sharedWeeks.get(friend) || now;
  const target = a === 'shared-today' ? now : C.add(week, a === 'shared-previous' ? -7 : 7);
  sharedWeeks.set(friend, target > now ? now : target);
  render();
  const controls = [...document.querySelectorAll('.shared-week button')].filter(button => button.dataset.friend === friend);
  (controls.find(button => button.dataset.do === a && !button.disabled) || controls[0])?.focus();
  return;
}
if(a==='mode'){mode=b.dataset.mode;render();}if(a==='today'){cursor=now;render();}if(a==='previous'||a==='next'){const n=a==='previous'?-1:1;if(mode==='month'){const d=new Date(cursor.slice(0,7)+'-01T12:00:00Z');d.setUTCMonth(d.getUTCMonth()+n);cursor=d.toISOString().slice(0,10);}else cursor=C.add(cursor,n*(mode==='week'?7:1));if(cursor>now)cursor=now;render();}
if(a==='new')openEditor();if(a==='edit')openEditor(h);if(a==='close')$('#editor').close();if(a==='archive-view'){showArchive=!showArchive;render();}
if(a==='archive'&&h&&confirm(h.archived?'Restore this habit?':'Archive this habit? Its history and points will stay.')){await mutate(()=>{h.archived=!h.archived;if(h.archived)h.archivedAt=now;else delete h.archivedAt;});}
if(a==='delete-habit'&&h&&h.archived&&confirm('Delete '+h.title+' and its complete history forever?\n\nKeeping it archived preserves the points you earned and your progress over time. Delete only if it was created by mistake or you want its record removed. This cannot be undone.')){const shares=social.shares.filter(s=>s.owner_id===user.id&&s.habit_id===h.id);if(!preview){for(const share of shares){if(!await rpc('katheko_v2_share',{habit:h.id,friend:share.friend_id,enabled:false}))return;}}if(await mutate(()=>{state.habits=state.habits.filter(item=>item.id!==h.id);})){social.shares=social.shares.filter(s=>!(s.owner_id===user.id&&s.habit_id===h.id));render();toast('Habit permanently deleted.');}}
if(a==='toggle'&&h){const d=b.dataset.date;if(d>now||d<h.startDate||h.archived)return;await mutate(()=>{if(h.logs[d])delete h.logs[d];else h.logs[d]=true;});}
if (a === 'auth-mode') {
  authEmail = $('input[name="email"]')?.value || authEmail;
  authMode = authMode === 'login' ? 'signup' : 'login';
  authNotice = '';
  render();
}
if (a === 'resend-signup') {
  const input = $('input[name="email"]');
  if (!input.reportValidity()) return;
  b.disabled = true;
  try {
    const email = input.value.trim();
    const {error} = await db.auth.resend({type:'signup',email,options:{emailRedirectTo:signupRedirect()}});
    if (error) throw error;
    verificationSent(email);
  } catch (error) {
    $('#autherror').textContent = error.message;
  } finally {
    b.disabled = false;
  }
  return;
}
if(a==='recover'){const email=prompt('Your account email');if(email){const {error}=await db.auth.resetPasswordForEmail(email.trim(),{redirectTo:appEntry().href});if(error)throw error;toast('Check your email for a password reset link.');}}
if(a==='timezone'){const timezone=prompt('Account timezone (for example Europe/London or Asia/Kolkata)',state.timezone);if(timezone){try{C.today(timezone);}catch{throw Error('Enter a valid timezone, such as Europe/London.');}await mutate(()=>state.timezone=timezone);now=C.today(state.timezone);render();}}
if(a==='reload-social')await refreshSocial();
if(a==='reload'){if(preview){toast('Preview data stays in this session.');return;}try{await load();render();}catch(e){toast('Could not reload. Your current view is preserved.');}}
if(a==='delete-account'){if(preview){toast('Deletion is unavailable in the preview.');return;}if(prompt('Permanently delete your account, habits, friendships and archived records? Type DELETE to confirm.')!=='DELETE')return;busy=true;try{const {error}=await db.functions.invoke('katheko-delete-account',{body:{confirmation:'DELETE'}});if(error)throw error;await db.auth.signOut();state=null;user=null;render();}finally{busy=false;}return;}if(a==='logout'){if(preview){toast('This is a sample account.');return;}if(confirm('Sign out?'))await db.auth.signOut();}
if(a==='export'){const blob=new Blob([JSON.stringify(state,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='katheko-account-'+now+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
if(a==='request'){if(await rpc('katheko_v2_friend',{other_id:b.dataset.id})){toast('Request sent.');social.results=[];await refreshSocial();}}
if(['accept','decline','cancel'].includes(a)){if(await rpc('katheko_v2_respond',{request_id:b.dataset.id,decision:a}))await refreshSocial();}
if(a==='share'){const f=b.dataset.friend;$('#editor').innerHTML=`<h2>Share a habit</h2><form data-form="share" class="form"><input type="hidden" name="friend" value="${f}"><label>Habit<select name="habit">${habits().map(h=>`<option value="${h.id}">${esc(h.title)}</option>`).join('')}</select></label><p class="hint">Your friend can see this habit’s history and suggest corrections. You approve each change.</p><div class="toolbar"><button class="primary" ${habits().length?'':'disabled'}>Share</button>${btn('Cancel','close')}</div></form>`;$('#editor').showModal();}
if(a==='unshare'&&confirm('Stop sharing this habit?')){if(preview)social.shares=social.shares.filter(s=>!(s.habit_id===b.dataset.id&&s.friend_id===b.dataset.friend));else await rpc('katheko_v2_share',{habit:b.dataset.id,friend:b.dataset.friend,enabled:false});await refreshSocial();}
if(a==='suggest'){const s=social.shares.find(s=>s.habit_id===b.dataset.id&&s.owner_id===b.dataset.owner),d=b.dataset.date;if(!s||d>now||d<s.habit.startDate)return;$('#editor').innerHTML=`<h2>Suggest a correction</h2><form data-form="suggest" class="form"><input type="hidden" name="owner" value="${esc(s.owner_id)}"><input type="hidden" name="habit" value="${esc(s.habit_id)}"><input type="hidden" name="date" value="${d}"><input type="hidden" name="completed" value="${!s.habit.logs?.[d]}"><p>${esc(s.habit.title)} · ${fmt(d)} → ${s.habit.logs?.[d]?'not completed':'completed'}</p><label>Reason<input name="reason" required maxlength="240" placeholder="What should change, and why?"></label><div class="toolbar"><button class="primary">Send suggestion</button>${btn('Cancel','close')}</div></form>`;$('#editor').showModal();}
if(a==='track-together'){const shared=social.shares.find(s=>s.habit_id===b.dataset.id&&s.owner_id===b.dataset.owner);if(!shared)return;if(state.habits.some(h=>h.sharedOrigin===shared.owner_id+':'+shared.habit_id)){toast('Already in your habits.');return;}const newId=id();if(await mutate(()=>state.habits.push({id:newId,userId:user.id,title:shared.habit.title,type:shared.habit.type||'build',weeklyTarget:C.target(shared.habit,now),startDate:now,createdAt:new Date().toISOString(),logs:{},sharedOrigin:shared.owner_id+':'+shared.habit_id}))){if(preview)social.shares.push({owner_id:user.id,friend_id:shared.owner_id,habit_id:newId,habit:state.habits.find(h=>h.id===newId),friend_name:shared.owner_name});else await rpc('katheko_v2_share',{habit:newId,friend:shared.owner_id,enabled:true});toast('Added to your habits. Each of you keeps your own progress.');await refreshSocial();}}
if(a==='resolve'){if(await rpc('katheko_v2_resolve',{edit_id:b.dataset.id,accept_edit:b.dataset.accept==='true'})){if(!preview)await load();await refreshSocial();}}
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-do]');if(b)return act(b).catch(err=>toast(err.message));});
document.addEventListener('submit',async e=>{const f=e.target.closest('[data-form]');if(!f)return;e.preventDefault();const d=Object.fromEntries(new FormData(f)),submit=f.querySelector('[type=submit],button:not([type])');if(submit)submit.disabled=true;try{
if(f.dataset.form==='support-message'){await sendSupportMessage(d.body, f);return;}
if(f.dataset.form==='password'){const {error}=await db.auth.updateUser({password:d.password});if(error)throw error;recovery=false;await load();render();toast('Password updated.');}
if (f.dataset.form === 'auth') {
  const signup = authMode === 'signup';
  const email = d.email.trim();
  const result = signup
    ? await db.auth.signUp({email,password:d.password,options:{data:{display_name:d.name},emailRedirectTo:signupRedirect()}})
    : await db.auth.signInWithPassword({email,password:d.password});
  if (result.error) throw result.error;
  if (signup && !result.data?.session) verificationSent(email);
}
if(f.dataset.form==='owner-search'){ownerWorkspace.search=d.search.trim();ownerWorkspace.offset=0;await loadOwnerWorkspace();}
if(f.dataset.form==='owner-draft') await saveOwnerDraft(d);
if(f.dataset.form==='habit'){if(!d.title.trim())return;const target=Number(d.target);if(!Number.isInteger(target)||target<1||target>7)throw Error('Choose 1–7 days.');await mutate(()=>{const h=state.habits.find(x=>x.id===d.id);if(h){h.title=d.title.trim();h.type=d.type;h.symbol=C.habitIcon(d.symbol ?? h.symbol).id;if(h.weeklyTarget!==target){h.targetHistory ||= [{from:h.startDate,target:h.weeklyTarget}];const from=C.add(C.monday(now),7);h.targetHistory=h.targetHistory.filter(t=>t.from!==from);h.targetHistory.push({from,target});h.weeklyTarget=target;}}else state.habits.push({id:id(),userId:user.id,title:d.title.trim(),type:d.type,symbol:C.habitIcon(d.symbol).id,weeklyTarget:target,startDate:now,createdAt:new Date().toISOString(),logs:{}});});}
if(f.dataset.form==='search'){if(preview){social.results=[{id:'sample-new',display_name:'Jordan Lee'}];render();}else{const query=d.query.trim().replace(/[%_,().]/g,'');if(query.length<2)throw Error('Enter at least two letters.');const {data,error}=await db.rpc('katheko_v2_search',{query});if(error)throw error;social.results=data;render();if(!data.length)toast('No matching people.');}}
if(f.dataset.form==='share'){if(preview){const h=state.habits.find(h=>h.id===d.habit);social.shares.push({owner_id:user.id,friend_id:d.friend,habit_id:h.id,habit:h,friend_name:social.friends.find(x=>x.id===d.friend)?.name});render();}else if(await rpc('katheko_v2_share',{habit:d.habit,friend:d.friend,enabled:true}))await refreshSocial();}
if(f.dataset.form==='suggest'){if(preview){social.edits.unshift({id:id(),owner_id:d.owner,habit_id:d.habit,actor_name:'You',log_date:d.date,completed:d.completed==='true',reason:d.reason,status:'pending'});render();toast('Suggestion sent for approval.');}else if(await rpc('katheko_v2_suggest',{owner:d.owner,habit:d.habit,log_day:d.date,done:d.completed==='true',note:d.reason}))await refreshSocial();}
}catch(err){if(f.dataset.form==='auth'&&$('#autherror'))$('#autherror').textContent=err.message;else toast(err.message);}finally{if(submit)submit.disabled=false;}});
function appEntry() {
  return new URL(location.pathname.startsWith('/app/') ? '/app/' : '/', location.origin);
}

function signupRedirect() {
  const entry = appEntry();
  entry.searchParams.set('verify', 'signup');
  return entry.href;
}

function authStatus() {
  if (authNotice === 'pending') return '<div class="notice" role="status"><strong>Verify your email before signing in.</strong><p>Use the link in the verification email. Check your spam or junk folder if it hasn’t arrived.</p></div>';
  if (authNotice === 'verified') return '<div class="notice" role="status"><strong>Email verified</strong><p>Your email address is confirmed. Sign in to open Katheko.</p></div>';
  if (authNotice === 'link-error') return '<div class="notice" role="status"><strong>This email link could not be used.</strong><p>If you’ve already verified your email, you can sign in. Otherwise, request a fresh verification email or password reset below.</p></div>';
  return '';
}

function verificationSent(email) {
  authEmail = email;
  authNotice = 'pending';
  authMode = 'login';
  render();
  const dialog = $('#verify-email');
  dialog.innerHTML = `<h2 id="verify-email-title">Check your email</h2><p>Look for a verification email at <strong>${esc(email)}</strong>. Open it and choose <strong>Verify email</strong> before signing in.</p><p class="hint">Check your spam or junk folder if the email hasn’t arrived.</p><form class="foot" method="dialog"><button class="primary" autofocus>Back to sign in</button></form>`;
  dialog.showModal();
}

async function finishEmailVerification() {
  // Keep callback tokens out of the sign-in URL and the persisted browser session.
  history.replaceState(history.state, '', location.pathname);
  authNotice = 'link-error';
  const accessToken = fragment.get('access_token');
  if (signupLink && !emailLinkError && accessToken) {
    try {
      const {data,error} = await db.auth.getUser(accessToken);
      if (!error && data?.user?.email_confirmed_at) {
        authEmail = data.user.email || '';
        authNotice = 'verified';
      }
    } catch {
      // Keep sign-in and resend available if the verification check is unavailable.
    }
  }
  render();
}

async function boot() {
  if (preview) {
    seed();supportOwner = previewOwner ? user.id : null;restoreSeen();render();
    if (query.has('tutorial')) showTutorial(true);
    return;
  }
  $('#app').innerHTML = '<div class="auth"><h2>Opening Katheko…</h2></div>';
  try {
    if (signupLink || emailLinkError) {
      await finishEmailVerification();
    } else {
      const {data,error} = await db.auth.getSession();
      if (error) throw error;
      user = data.session?.user || null;
      if (user) { await load(); await refreshSupportOwner(); restoreSeen(); await refreshSocial(); }
      render();
      maybeShowTutorial();
    }
    db.auth.onAuthStateChange((event,session)=>{if(event==='PASSWORD_RECOVERY'){closeTutorial(false);recovery=true;render();return;}if(event==='TOKEN_REFRESHED'||event==='INITIAL_SESSION')return;setTimeout(async()=>{if(session?.user?.id===user?.id && state)return;conversation?.dialog.close();inbox={account:null,owner:false,threads:[]};closeTutorial(false);supportRequest++;support={account:null,state:'loading',entries:[]};supportOwner=null;workspaceRequest++;Object.assign(ownerWorkspace,{members:[],search:'',offset:0,client:null,draft:null,loadError:'',loading:false});sharedWithMalav.clear();view='habits';user=session?.user||null;state=null;seenActivity={};sharedWeeks.clear();social={friends:[],incoming:[],outgoing:[],shares:[],edits:[],results:[]};try{if(user){authNotice='';authEmail='';await load();await refreshSupportOwner();restoreSeen();await refreshSocial();}render();maybeShowTutorial();if(user&&view==='analytics')await refreshSupport();}catch(e){loadError(e);}},0);});
  } catch (error) {
    loadError(error);
  }
}
function loadError(e){$('#app').innerHTML=`<div class="auth"><h1>Your data is safe.</h1><p class="hint">We couldn’t load it. No changes have been saved.</p><p class="error">${esc(e.message)}</p><button onclick="location.reload()">Try again</button></div>`;}
if(!preview && 'serviceWorker' in navigator) navigator.serviceWorker.register('./service-worker.js').catch(()=>{});
if(!preview){let syncing=false;async function syncVisible(){if(syncing||busy||!state||document.visibilityState!=='visible'||document.querySelector('dialog[open]')||document.activeElement?.matches('input,textarea,select'))return;syncing=true;try{if(view==='analytics')await refreshSupport();if(view==='clients'){if(!ownerWorkspace.draft&&!ownerWorkspace.loading)await refreshOwnerView();return;}await load();await refreshSocial();}catch{}finally{syncing=false;}}setInterval(syncVisible,30000);document.addEventListener('visibilitychange',syncVisible);}
boot();
})();
