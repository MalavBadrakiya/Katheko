const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto');
function app(preview=true,db,location,storage=new Map()){const root={innerHTML:'',focus(){},remove(){},querySelectorAll:()=>[]},editor={innerHTML:'',showModal(){this.open=true},close(){this.open=false}},events={},dialogs=[],verifyEmail={innerHTML:'',showModal(){this.open=true}},history={replaceState(_state,_title,path){this.path=path}},notifications={innerHTML:'',showModal(){this.open=true},addEventListener(_,close){this.onclose=close},close(){this.open=false;this.onclose()}};const body={append:dialog=>dialogs.push(dialog)};const context=vm.createContext({KathekoCore:require('./v2-core'),crypto,console,location,history,FormData:class {constructor(form){return Object.entries(form.fields)}},localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},navigator:{},Date,setTimeout,clearTimeout,setInterval:()=>0,Blob,URL,URLSearchParams,window:{KATHEKO_PREVIEW:preview,supabase:{createClient:()=>db}},SUPABASE_URL:'test',SUPABASE_KEY:'test',document:{body,activeElement:body,querySelector:selector=>selector==='#editor'?editor:selector==='#notifications'?notifications:selector==='#verify-email'?verifyEmail:root,querySelectorAll:()=>[],addEventListener:(k,f)=>events[k]=f,createElement:()=>({innerHTML:'',addEventListener(){},setAttribute(){},querySelector:()=>({focus(){}}),querySelectorAll:()=>[],showModal(){this.open=true},close(){this.open=false},remove(){dialogs.splice(dialogs.indexOf(this),1)}})},confirm:()=>true});vm.runInContext(fs.readFileSync(__dirname+'/v2.js','utf8'),context);return{root,events,dialogs,editor,notifications,verifyEmail,history};}
test('preview renders four routes and three periods',async()=>{const a=app();assert.match(a.root.innerHTML,/Make today count/);for(const view of ['analytics','social','profile','habits']){await a.events.click({target:{closest:()=>({dataset:{do:'nav',view}})}});assert.ok(a.root.innerHTML.includes('class="shell"'));assert.ok(!a.root.innerHTML.includes('undefined'));}for(const mode of ['day','week','month']){await a.events.click({target:{closest:()=>({dataset:{do:'mode',mode}})}});assert.match(a.root.innerHTML,/Read 20 minutes/);}});
test('shared history moves independently for each friend', async () => {
  const a = app();
  await click(a, 'nav', {view:'social'});
  const dates = friend => [...a.root.innerHTML.matchAll(new RegExp('data-date="([^"]+)" data-owner="' + friend + '"','g'))].map(match => match[1]);
  const alex = dates('friend-1'), priya = dates('friend-2');
  assert.equal(alex.length, 7);
  assert.equal(priya.length, 7);
  await click(a, 'shared-previous', {friend:'friend-1'});
  assert.equal(require('./v2-core').day(alex[0]) - require('./v2-core').day(dates('friend-1')[0]), 7);
  assert.deepEqual(dates('friend-2'), priya);
  await click(a, 'shared-today', {friend:'friend-1'});
  assert.deepEqual(dates('friend-1'), alex);
});

test('opening notifications marks activity seen while retaining the list across reloads', async () => {
  const storage = new Map();
  const a = app(true, undefined, undefined, storage);
  await click(a, 'nav', {view:'social'});
  assert.match(a.root.innerHTML, /aria-label="Notifications, new activity"/);
  await click(a, 'notifications');
  assert.equal(a.notifications.open, true);
  assert.equal((a.notifications.innerHTML.match(/aria-label="New notification"/g) || []).length, 2);
  assert.match(a.notifications.innerHTML, /Alex Morgan shared or updated Read 20 minutes/);
  assert.match(a.notifications.innerHTML, /Priya Shah shared or updated Morning pages/);
  a.notifications.close();
  assert.doesNotMatch(a.root.innerHTML, /Notifications, new activity|Mark seen/);
  const reloaded = app(true, undefined, undefined, storage);
  await click(reloaded, 'nav', {view:'social'});
  await click(reloaded, 'notifications');
  assert.doesNotMatch(reloaded.notifications.innerHTML, /aria-label="New notification"/);
  assert.match(reloaded.notifications.innerHTML, /Morning pages/);
});
test('failed reads never save blank state',async()=>{let writes=0;const db={auth:{getSession:async()=>({data:{session:{user:{id:'real'}}}})},from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({error:{message:'offline'}})}),rpc:()=>{writes++;}};const a=app(false,db);await new Promise(r=>setTimeout(r,10));assert.equal(writes,0);assert.match(a.root.innerHTML,/No changes have been saved/);});

test('Analytics switches every period surface and excludes Day',async()=>{const a=app();await a.events.click({target:{closest:()=>({dataset:{do:'mode',mode:'day'}})}});await a.events.click({target:{closest:()=>({dataset:{do:'nav',view:'analytics'}})}});assert.match(a.root.innerHTML,/Weekly targets/);assert.doesNotMatch(a.root.innerHTML,/data-mode="day"/);await a.events.click({target:{closest:()=>({dataset:{do:'mode',mode:'month'}})}});assert.match(a.root.innerHTML,/Monthly target progress/);assert.match(a.root.innerHTML,/Monthly targets met/);assert.match(a.root.innerHTML,/Monthly targets/);assert.doesNotMatch(a.root.innerHTML,/Weekly target progress|Last 7 days/);await a.events.click({target:{closest:()=>({dataset:{do:'nav',view:'habits'}})}});assert.match(a.root.innerHTML,/data-mode="day"/);});

const click = (app, action, data = {}) =>
  app.events.click({target:{closest:()=>({dataset:{do:action,...data}})}});

test('signup shows a verification dialog and keeps the instruction on sign-in', async () => {
  let signup;
  const db = {auth:{
    getSession:async()=>({data:{session:null}}), onAuthStateChange(){},
    async signUp(details) { signup=details; return {data:{session:null}}; }
  }};
  const a = app(false, db, new URL('https://katheko.vercel.app/'));
  await new Promise(resolve=>setImmediate(resolve));
  await click(a,'auth-mode');
  assert.match(a.root.innerHTML,/Create account/);
  const form = {dataset:{form:'auth'},fields:{email:'new@example.com',name:'New user',password:'example-password'},querySelector:()=>({})};
  await a.events.submit({target:{closest:()=>form},preventDefault(){}});
  assert.equal(signup.options.emailRedirectTo,'https://katheko.vercel.app/?verify=signup');
  assert.equal(a.verifyEmail.open,true);
  assert.match(a.verifyEmail.innerHTML,/Check your email.*new@example.com/);
  assert.match(a.root.innerHTML,/Verify your email before signing in/);
  assert.match(a.root.innerHTML,/Resend verification email/);
  assert.match(a.root.innerHTML,/value="new@example.com"/);
});

test('a verified signup link returns to sign-in without adopting its session', async () => {
  const db = {auth:{
    getSession:()=>assert.fail('The callback should not restore a stored session'), onAuthStateChange(){},
    async getUser(token) {
      assert.equal(token,'callback-token');
      return {data:{user:{email:'new@example.com',email_confirmed_at:'2026-12-12T00:00:00Z'}}};
    }
  }};
  const a = app(false, db, new URL('https://katheko.vercel.app/?verify=signup#access_token=callback-token&type=signup'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(a.history.path,'/');
  assert.match(a.root.innerHTML,/Email verified/);
  assert.match(a.root.innerHTML,/Welcome back/);
  assert.match(a.root.innerHTML,/value="new@example.com"/);
  assert.doesNotMatch(a.root.innerHTML,/callback-token|Make today count/);
});

test('expired links offer sign-in and resend without claiming success; recovery still opens the reset form', async () => {
  const db = {auth:{
    getSession:async()=>({data:{session:null}}), onAuthStateChange(){},
    getUser:()=>assert.fail('An expired link cannot be verified')
  }};
  const expired = app(false, db, new URL('https://katheko.vercel.app/?verify=signup#error_code=otp_expired'));
  const recovery = app(false, db, new URL('https://katheko.vercel.app/#access_token=recovery-token&type=recovery'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(expired.root.innerHTML,/If you’ve already verified your email, you can sign in/);
  assert.match(expired.root.innerHTML,/Resend verification email/);
  assert.doesNotMatch(expired.root.innerHTML,/Email verified/);
  assert.match(recovery.root.innerHTML,/Choose a new password/);
});

test('Profile replay supports practice, back, close, and resets the sample on reopening', async () => {
  const a = app();
  await click(a, 'nav', {view:'profile'});
  assert.match(a.root.innerHTML, /Replay tutorial/);
  const profile = a.root.innerHTML;
  await click(a, 'tutorial-open');
  const [dialog] = a.dialogs;
  assert.match(dialog.innerHTML, /Choose a habit/);
  await click(a, 'tutorial-next');
  await click(a, 'tutorial-next');
  await click(a, 'tutorial-sample');
  assert.match(dialog.innerHTML, /aria-pressed="true"/);
  await click(a, 'tutorial-back');
  await click(a, 'tutorial-back');
  assert.match(dialog.innerHTML, /Choose a habit/);
  await click(a, 'tutorial-done');
  assert.equal(a.dialogs.length, 0);
  assert.equal(a.root.innerHTML, profile);
  await click(a, 'tutorial-open');
  await click(a, 'tutorial-next');
  await click(a, 'tutorial-next');
  assert.match(a.dialogs[0].innerHTML, /aria-pressed="false"/);
});

test('automatic tutorial is limited to eligible accounts and saves its dismissal once', async () => {
  const social = {friends:[], incoming:[], outgoing:[], shares:[], edits:[], results:[]};
  let stored = null;
  let writes = 0;
  function signIn(created_at, withSession = true) {
    const user = {id:'learner', created_at};
    let listener;
    const db = {
      auth:{
        getSession:async()=>({data:{session:withSession ? {user} : null}}),
        onAuthStateChange:callback=>{listener=callback;}
      },
      from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({data:stored})}),
      async rpc(name,args) {
        if(name==='katheko_v2_social') return {data:social};
        assert.equal(name,'katheko_v2_save');
        assert.equal(args.expected_revision,null);
        stored={data:args.payload,updated_at:'saved'};
        writes++;
        return {data:'saved'};
      }
    };
    return {app:app(false,db), signIn:()=>listener('SIGNED_IN',{user})};
  }
  const settled = ()=>new Promise(resolve=>setTimeout(resolve,10));
  const existing = signIn('2026-11-22T23:59:59Z').app;
  await settled();
  assert.equal(existing.dialogs.length,0);
  const fresh = signIn('2026-11-23T00:00:00Z',false);
  await settled();
  fresh.signIn();
  await settled();
  assert.equal(fresh.app.dialogs.length,1);
  await click(fresh.app,'tutorial-next');
  await click(fresh.app,'tutorial-next');
  await click(fresh.app,'tutorial-sample');
  assert.equal(writes,0);
  await click(fresh.app,'tutorial-done');
  assert.equal(writes,1);
  assert.equal(stored.data.webTutorialVersion,1);
  assert.equal(stored.data.habits.length,0);
  const returning = signIn('2026-11-23T00:00:00Z').app;
  await settled();
  assert.equal(returning.dialogs.length,0);
  await click(returning,'tutorial-open');
  await click(returning,'tutorial-done');
  assert.equal(writes,1);
});

test('the final tutorial action opens the real habit form', async () => {
  const a = app();
  await click(a,'nav',{view:'profile'});
  await click(a,'tutorial-open');
  for (let step=0;step<5;step++) await click(a,'tutorial-next');
  assert.match(a.dialogs[0].innerHTML,/Find help again/);
  assert.match(a.dialogs[0].innerHTML,/href="https:\/\/katheko\.co\.uk\/personal-support\/#intro"[^>]*>Arrange a free introduction/);
  await click(a,'tutorial-add');
  assert.equal(a.dialogs.length,0);
  assert.equal(a.editor.open,true);
  assert.match(a.editor.innerHTML,/data-form="habit"/);
  assert.match(a.root.innerHTML,/Make today count/);
});

test('Profile owns the consolidated help document', async () => {
  const a=app();
  await click(a,'nav',{view:'social'});
  assert.doesNotMatch(a.root.innerHTML,/Points and accountability/);
  await click(a,'nav',{view:'analytics'});
  assert.doesNotMatch(a.root.innerHTML,/About these numbers/);
  await click(a,'nav',{view:'profile'});
  assert.match(a.root.innerHTML,/How Katheko works/);
  assert.match(a.root.innerHTML,/href="https:\/\/katheko\.co\.uk\/personal-support\/#intro"[^>]*>Arrange a free introduction/);
  assert.doesNotMatch(a.root.innerHTML,/buy\.stripe\.com/);
  assert.doesNotMatch(a.root.innerHTML,/A clear points system/);
  await click(a,'help-open');
  assert.equal(a.editor.open,true);
  assert.match(a.editor.innerHTML,/Friends and privacy/);
  assert.match(a.editor.innerHTML,/Archived habits/);
  assert.match(a.editor.innerHTML,/\+10/);
});

test('archived habits can be restored or permanently deleted', async () => {
  const a=app();
  await click(a,'archive',{id:'habit-0'});
  await click(a,'archive-view');
  assert.match(a.root.innerHTML,/Restore/);
  assert.match(a.root.innerHTML,/Delete forever/);
  await click(a,'delete-habit',{id:'habit-0'});
  assert.doesNotMatch(a.root.innerHTML,/Read 20 minutes/);
});

test('Social groups shares and suggestions under the right friend with a collapsed edit history', async () => {
  const a = app();
  await click(a, 'nav', {view:'social'});
  assert.match(a.root.innerHTML, /class="social-card friend-card"/);
  assert.match(a.root.innerHTML, /<dt>Your lead<\/dt>/);
  assert.match(a.root.innerHTML, /<dt>Together<\/dt>/);
  assert.match(a.root.innerHTML, /<details class="panel collapsible-panel" data-panel="edit-history"><summary><h2>Edit history<\/h2>/);
  await click(a, 'track-together', {id:'shared-reading',owner:'friend-1'});
  assert.match(a.root.innerHTML, /class="social-card sharing-card"/);
  const alex = a.root.innerHTML.match(/<article class="social-card friend-card" aria-label="Alex Morgan">([\s\S]*?)<\/article>/)[1];
  const priya = a.root.innerHTML.match(/<article class="social-card friend-card" aria-label="Priya Shah">([\s\S]*?)<\/article>/)[1];
  assert.match(alex, /Stop sharing Move your body with Alex Morgan/);
  assert.match(alex, /data-do="suggest".*?data-owner="friend-1"/);
  assert.doesNotMatch(alex, /Morning pages/);
  assert.match(priya, /Morning pages/);
  assert.doesNotMatch(priya, /Move your body|shared-reading/);
  assert.match(a.root.innerHTML, /aria-label="Stop sharing Read 20 minutes with Alex Morgan"/);
});

test('Social and Analytics start with independently collapsed sections', async () => {
  const a = app();
  for (const [view, keys] of [
    ['social', ['edit-history']],
    ['analytics', ['targets', 'daily-activity']]
  ]) {
    await click(a, 'nav', {view});
    for (const key of keys) {
      assert.ok(a.root.innerHTML.includes('data-panel="' + key + '"><summary>'), key);
    }
  }
  a.root.querySelectorAll = () => [{dataset:{panel:'targets'},open:true}];
  await click(a, 'mode', {mode:'month'});
  assert.match(a.root.innerHTML, /<section class="panel analytics-progress"><h2>Monthly progress/);
  assert.match(a.root.innerHTML, /data-panel="targets" open><summary>/);
});

test('inactive Analytics shows no premium tiles or calls to purchase', async () => {
  const a = app();
  await click(a, 'nav', {view:'analytics'});
  assert.doesNotMatch(a.root.innerHTML, /support-card|Premium · Locked|Explore personal support|Meeting notes &amp; reflections/);
});

test('active support membership shows private preview content in both sections', async () => {
  const a = app(true, null, { hash: '', search: '?support=member' });
  await click(a, 'nav', {view:'analytics'});
  assert.equal((a.root.innerHTML.match(/Premium · Private/g) || []).length, 2);
  assert.match(a.root.innerHTML, /Make the first step smaller/);
  assert.match(a.root.innerHTML, /A cue you already have/);
  assert.doesNotMatch(a.root.innerHTML, /Premium · Locked/);
});

test('signup begins directly from the website and verifies back to the nested app', async () => {
  let signup;
  const db = {auth: {
    getSession: async () => ({data: {session: null}}),
    onAuthStateChange() {},
    async signUp(details) { signup = details; return {data: {session: null}}; }
  }};
  const a = app(false, db, new URL('https://katheko.co.uk/app/?signup=1'));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(a.root.innerHTML, /Create account/);
  const form = {
    dataset: {form: 'auth'},
    fields: {email: 'new@example.com', name: 'New user', password: 'example-password'},
    querySelector: () => ({})
  };
  await a.events.submit({target: {closest: () => form}, preventDefault() {}});
  assert.equal(signup.options.emailRedirectTo, 'https://katheko.co.uk/app/?verify=signup');
});

test('tutorial uses separate in-app videos and retains the practice tick', async () => {
  const a = app();
  await click(a, 'tutorial-open');
  assert.match(a.dialogs[0].innerHTML, /tutorial\/choose-habit\.mp4/);
  await click(a, 'tutorial-next');
  await click(a, 'tutorial-next');
  assert.match(a.dialogs[0].innerHTML, /tutorial\/log-a-day\.mp4/);
  await click(a, 'tutorial-sample');
  assert.match(a.dialogs[0].innerHTML, /aria-pressed="true"/);
});

test('habit icons default to the diamond and persist through edit', async () => {
  const a = app();
  await click(a, 'new');
  assert.equal((a.editor.innerHTML.match(/name="symbol"/g) || []).length, 18);
  assert.match(a.editor.innerHTML, /value="diamond" checked/);
  const form = {
    dataset: {form:'habit'}, fields: {title:'Take a walk', type:'build', target:'3', symbol:'path'},
    querySelector: () => ({})
  };
  await a.events.submit({target: {closest: () => form}, preventDefault() {}});
  const added = a.root.innerHTML.match(/<article class="habit">([\s\S]*?Take a walk[\s\S]*?)<\/article>/g);
  assert.match(added.at(-1), /M 3 19 L 8 11/);
  const id = a.root.innerHTML.match(/data-do="edit" data-id="([^"]+)"(?=[^>]*aria-label="Edit Take a walk")/)?.[1];
  assert.ok(id);
  await click(a, 'edit', {id});
  assert.match(a.editor.innerHTML, /value="path" checked/);
  assert.equal(require('./v2-core').habitIcon('☾').id, 'moon');
  assert.equal(require('./v2-core').habitIcon('unused').id, 'diamond');
});

test('sample owner workspace lists clients and separates unsent drafts from published notes', async () => {
  const a = app(true, undefined, new URL('http://localhost/app/?owner=1'));
  await click(a, 'nav', {view:'clients'});
  assert.match(a.root.innerHTML, /Owner workspace/);
  assert.match(a.root.innerHTML, /Email verification pending/);
  await click(a, 'owner-client', {id:'sample-2'});
  assert.match(a.root.innerHTML, /This person hasn’t shared a habit/);
  assert.match(a.root.innerHTML, /Personal Support must be active to publish/);
  await click(a, 'owner-client', {id:'sample-1'});
  assert.match(a.root.innerHTML, /Read 20 minutes/);
  assert.match(a.root.innerHTML, /week streak/);
  await click(a, 'owner-new-draft');
  assert.match(a.root.innerHTML, /Save private draft/);
  const form = {
    dataset: {form:'owner-draft'},
    fields: {kind:'reflection',title:'Weekly review',body:'Try an easier cue.',resource_url:''},
    closest() { return this; },
    querySelector() { return {}; }
  };
  await a.events.submit({ target: form, preventDefault() {} });
  assert.match(a.root.innerHTML, /Weekly review/);
  const draft = a.root.innerHTML.match(/data-do="owner-publish" data-id="([^"]+)"/);
  assert.ok(draft);
  await click(a, 'owner-publish', {id:draft[1]});
  assert.match(a.root.innerHTML, /Published to client/);
  assert.doesNotMatch(a.root.innerHTML, /data-do="owner-publish"/);
});

test('members can opt in and stop sharing an individual habit with Malav', async () => {
  const a = app();
  await click(a, 'nav', {view:'profile'});
  assert.doesNotMatch(a.root.innerHTML, /data-view="clients"/);
  await click(a, 'owner-share');
  assert.match(a.editor.innerHTML, /Read 20 minutes · Share with Malav/);
  await click(a, 'owner-share-toggle', {id:'habit-0'});
  assert.match(a.editor.innerHTML, /Read 20 minutes · Stop sharing/);
  assert.match(a.editor.innerHTML, /Move your body · Share with Malav/);
  await click(a, 'owner-share-toggle', {id:'habit-0'});
  assert.match(a.editor.innerHTML, /Read 20 minutes · Share with Malav/);
});
