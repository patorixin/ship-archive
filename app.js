'use strict';
const $=id=>document.getElementById(id), el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;}, uid=()=>crypto.randomUUID?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join(''), norm=x=>String(x??'').normalize('NFKC').trim().toLowerCase(), cmp=(a,b)=>String(a??'').localeCompare(String(b??''),'ja',{numeric:true}), today=()=>{const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');}, btn=(text,fn,cls='secondary')=>{const b=el('button',text,cls);b.type='button';b.onclick=()=>Promise.resolve().then(fn).catch(fail);return b;};
const defaults=['海上自衛隊','海上保安庁','外国海軍','官公庁船','民間船舶','その他・不明'];
const SF=[['name','艦船名','text',true],['number','艦番号・船番号'],['shipClass','艦級・船型'],['category','分類','category',true],['organization','所属'],['country','国籍・船籍'],['type','船種'],['port','母港・定係港'],['builder','建造所'],['commission','就役日','date'],['imo','IMO番号'],['mmsi','MMSI'],['subjectNotes','艦船備考','textarea']];
const RF=[['date','撮影日','date',true],['time','撮影時刻','time'],['location','撮影場所','text',true],['tags','タグ'],['notes','撮影備考','textarea']];
const DBNAME='ShipArchivePro', stores=['subjects','records','photos','originals','settings'];let db, subjects=[], records=[], categories=[...defaults], customFields=[], bySubject=new Map(), recordGroups=new Map(), page='gallery', galleryPage=0,vesselPage=0, entrySubject=null, editingRecord=null, editingVessel=null, pending=[], kept=[], exifDate=null,scan=0, busy=false, urls={gallery:[],vessels:[],entry:[],detail:[]}, renderToken={gallery:0,vessels:0,entry:0,detail:0};
const req=r=>new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
function transact(names,mode,fn){return new Promise((ok,no)=>{const t=db.transaction(names,mode);let result;t.oncomplete=()=>ok(result);t.onabort=()=>no(t.error||new Error('処理が中断されました'));t.onerror=()=>{};try{result=fn(t);}catch(e){t.abort();no(e);}});}
const get=(s,k)=>req(db.transaction(s).objectStore(s).get(k)), all=s=>req(db.transaction(s).objectStore(s).getAll());
const put=(s,v)=>transact([s],'readwrite',t=>t.objectStore(s).put(v));
// 4.1: アプリ内確認ダイアログと画面単位の通知
function clearStatus(){const n=$('status');n.textContent='';n.classList.remove('error');n.hidden=true;}
function say(s,error=false){const n=$('status');n.textContent=s;n.classList.toggle('error',error);n.hidden=!s;}
function appDialog(message,{kind='confirm',value='',okText='OK',cancelText='キャンセル',danger=false}={}){
    return new Promise((resolve,reject)=>{
        const d=el('dialog');d.style.width='min(92vw, 440px)';d.setAttribute('aria-labelledby','appDialogTitle');
        const heading=el('h2',kind==='notice'?'お知らせ':kind==='input'?'名称の変更':'確認');heading.id='appDialogTitle';
        const text=el('p',String(message));text.style.whiteSpace='pre-wrap';text.style.overflowWrap='anywhere';
        d.append(heading,text);
        let input=null;
        if(kind==='input'){input=el('input');input.value=value;input.setAttribute('aria-label',String(message));d.append(input);}
        const actions=el('div',null,'actions');actions.style.justifyContent='flex-end';actions.style.marginTop='18px';
        let result=null;
        const accept=el('button',kind==='notice'?'閉じる':okText,danger?'danger':'');accept.type='button';
        accept.onclick=()=>{result=kind==='input'?input.value:true;d.close();};
        if(kind!=='notice'){const cancel=el('button',cancelText,'secondary');cancel.type='button';cancel.autofocus=true;cancel.onclick=()=>{result=kind==='input'?null:false;d.close();};actions.append(cancel);}
        else accept.autofocus=true;
        actions.append(accept);d.append(actions);
        if(input)input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();accept.click();}});
        d.addEventListener('close',()=>{d.remove();resolve(result);},{once:true});
        document.body.append(d);
        try{d.showModal();if(input){input.focus();input.select();}}catch(e){d.remove();reject(e);}
    });
}
const ask=(message,options={})=>appDialog(message,{...options,kind:'confirm'});
const notice=message=>appDialog(message,{kind:'notice'});
const inputName=(message,value)=>appDialog(message,{kind:'input',value,okText:'保存'});
async function fail(e){console.error(e);const message='エラー：'+(e?.name==='QuotaExceededError'?'保存容量が不足しています。画質を下げるか、バックアップ後に空き容量を確保してください。':(e?.message||e));say(message,true);try{await notice(message);}finally{if(db&&$('status').textContent===message)clearStatus();}}
async function task(fn){if(busy)return;busy=true;document.querySelectorAll('button').forEach(b=>{if(!b.disabled){b.dataset.locked='1';b.disabled=true;}});try{await fn();}catch(e){await fail(e);}finally{busy=false;document.querySelectorAll('[data-locked]').forEach(b=>{b.disabled=false;delete b.dataset.locked;});}}
function openDB(){return new Promise((ok,no)=>{const r=indexedDB.open(DBNAME,1);r.onupgradeneeded=()=>{for(const n of stores)r.result.createObjectStore(n,{keyPath:n==='settings'?'key':'id'});};r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);r.onblocked=()=>no(new Error('別のタブを閉じてください'));});}
async function load(){[subjects,records]=await Promise.all([all('subjects'),all('records')]);const config=await get('settings','config');defaultQuality=validQuality((await get('settings','photoQuality'))?.value);categories=config?.categories||[...defaults];customFields=config?.customFields||[];categories=[...new Set([...categories,...subjects.map(s=>s.category).filter(Boolean)])];bySubject=new Map(subjects.map(s=>[s.id,s]));recordGroups=new Map();for(const r of records){if(!recordGroups.has(r.subjectId))recordGroups.set(r.subjectId,[]);recordGroups.get(r.subjectId).push(r);}refreshControls();render();}
function configSave(){return put('settings',{key:'config',categories,customFields});}
const title=s=>[s?.number,s?.name].filter(Boolean).join(' ')||'未特定艦船';
const custom=(scope,includeHidden=false)=>customFields.filter(f=>f.scope===scope&&(includeHidden||!f.hidden));
function fieldRows(obj,defs,scope){return [...defs.map(([k,l])=>[l,obj?.[k]]),...custom(scope).map(f=>[f.label,obj?.custom?.[f.id]])].filter(x=>x[1]!=null&&x[1]!=='');}
// 4.6: 船体記号は入力表記の揺れに対応。データは書き換えず検索時にのみ判定。
const hullCodes=new Set('dd ddg ddh dde ddk dds ddm de deg ff ffg ffm ffl fs fsf lcs cg cgn ca cl cv cvn cva cvl ss tss ssn ssbn ssg ssgn ssk ssa sst ssv tv ase arc as asr ars asr ms mso msc msf msi mst mss mcl mcm mhc am ams ats ao aoe aor aos aot ag ags agi agm agor agos agb agf agp agc aco at ats atf atg atv ats ats ad ar arl ahr ah lha lhd lph lpd lst lsd lsm lsu lcu lcm lcac lcat lcc lka ak aka akr t-ak t-ao t-ake t-aoe t-agos t-ags t-ah t-epf epf esb epd lp lpv pgg pg pcf pc pt pce pb pp pl plh pm ps cl fl hl hs lm gm yt ytl ytb yn yrd yr yrbm apl ds pu'.split(' '));
const searchNorm=x=>norm(x).replace(/[‐‑‒–—―−－]/g,'-');
const searchCompact=x=>searchNorm(x).replace(/[\s-]+/g,'');
function searchValues(o,defs){return [...defs.map(([k])=>o?.[k]),...Object.values(o?.custom||{})].filter(v=>typeof v==='string'||typeof v==='number').map(searchNorm);}
// A numbered code is authoritative, even if it is preceded by JS/USS or Japanese text.
// Keep the Japanese prolonged sound mark intact except in a hull-number separator.
function hullTokens(value){
    const v=searchNorm(value).replace(/([a-z])ー(?=\s*\d)/g,'$1-');
    const found=[];
    const pattern=/(?:^|[^a-z0-9])([a-z]+(?:-[a-z]+)*)(?:[\s\-:/#_(\[]*(\d+))?(?=$|[^a-z0-9])/g;
    for(const m of v.matchAll(pattern)){
        if(hullCodes.has(m[1]))found.push({code:m[1],digits:m[2]||''});
    }
    return found;
}
const submarineClasses=/(?:たいげい|そうりゅう|おやしお|はるしお|ゆうしお|うずしお|あさしお|なつしお|はやしお|おおしお|taigei|soryu|souryuu|oyashio|harushio|yushio|uzushio)(?:\s*(?:型|級|class))/i;
function submarineDescription(value){
    const v=searchNorm(value);
    // 潜水艦救難艦、潜水母艦、対潜艦等は潜水艦扱いしない。
    if(/救難|救助|支援|母艦|対潜|補給|tender|rescue|support|anti[\s-]*submarine/.test(v))return false;
    return /潜水艦|(?:^|[^a-z])submarines?(?:$|[^a-z])/.test(v)||submarineClasses.test(v);
}
function hullInfo(s){
    const number=searchNorm(s?.number),bare=number.match(/^\d+$/)?.[0]||'';
    const primary=hullTokens(number);
    const numbered=primary.find(t=>t.digits);
    if(numbered)return numbered;
    if(primary.length)return {...primary[0],digits:bare||number.match(/\d+/)?.[0]||''};
    // Structured fields first. A code in the name/class may supply the missing number.
    const secondary=[s?.type,s?.name,s?.shipClass].flatMap(hullTokens);
    const explicit=secondary.find(t=>t.digits)||secondary[0];
    if(explicit)return {...explicit,digits:bare||explicit.digits};
    const type=searchNorm(s?.type),category=searchNorm(s?.category);
    if(submarineDescription(s?.type)&&/練習潜水艦|訓練用潜水艦|training[\s-]+submarine/.test(type))return {code:'tss',digits:bare};
    if([s?.type,s?.shipClass,s?.name].some(submarineDescription))return {code:'ss',digits:bare};
    if(category==='海上自衛隊'){
        const aliases={'汎用護衛艦':'dd','ミサイル護衛艦':'ddg','ヘリコプター搭載護衛艦':'ddh','掃海艦':'mso','掃海艇':'msc'};
        if(aliases[type])return {code:aliases[type],digits:bare};
        // 501～516 の数字だけで登録された現代の海自潜水艦。
        // 明示的な船種・艦級が別の艦種である場合は番号から推定しない。
        if(bare && Number(bare)>=501 && Number(bare)<=516 && ['', '不明', '未分類', 'unknown'].includes(type) && ['', '不明', '未分類', 'unknown'].includes(searchNorm(s?.shipClass)))return {code:'ss',digits:bare};
    }
    return {code:'',digits:bare};
}
function hullCodeOf(s){return hullInfo(s).code;}
function matchesSearch(q,s,r){
    q=searchNorm(q);if(!q)return true;
    const sv=searchValues(s,SF),rv=r?searchValues(r,RF):[],values=[...sv,...rv];
    const {code,digits}=hullInfo(s),number=searchCompact(s?.number);
    function match(term){
        // 4.8: SS と TSS は記号だけのキーワード検索では同じグループとして扱う。
        if(term==='ss'||term==='tss')return code==='ss'||code==='tss';
        if(hullCodes.has(term))return code===term;
        if(term.endsWith('*')&&hullCodes.has(term.slice(0,-1)))return code.startsWith(term.slice(0,-1));
        const full=term.match(/^([a-z]+(?:-[a-z]+)*)[\s\-ー]*(\d+)$/);
        if(full&&hullCodes.has(full[1]))return code===full[1]&&(digits===full[2]||number===searchCompact(term)||number===full[2]);
        return values.some(v=>v.includes(term));
    }
    if(hullCodes.has(q)||q.endsWith('*')||/^[a-z]+(?:-[a-z]+)*[\s\-ー]*\d+$/.test(q))return match(q);
    return match(q)||q.split(/\s+/).every(match);
}
// 4.7: 船種は検索・所属分類とは独立して絞り込む。保存済みデータは変更しない。
const shipTypeGroups=[
    {id:'submarine',label:'潜水艦（SS・TSSなど）',codes:'ss tss ssn ssbn ssg ssgn ssk ssa sst ssv',test:submarineDescription},
    {id:'escort',label:'護衛艦・駆逐艦・フリゲート',codes:'dd ddg ddh dde ddk dds ddm de deg ff ffg ffm ffl',test:v=>/護衛艦|駆逐艦|フリゲート|destroyer|frigate/.test(v)},
    {id:'carrier',label:'空母',codes:'cv cvn cva cvl',test:v=>/航空母艦|空母|aircraft carrier/.test(v)},
    {id:'cruiser',label:'巡洋艦',codes:'cg cgn ca cl',test:v=>/巡洋艦|cruiser/.test(v)},
    {id:'mine',label:'掃海艦・掃海艇',codes:'ms mso msc msf msi mst mss mcl mcm mhc am',test:v=>/掃海|mine ?sweep|mine ?hunter/.test(v)},
    {id:'landing',label:'輸送艦・揚陸艦・揚陸艇',codes:'lha lhd lph lpd lst lsd lsm lsu lcu lcm lcac lcat lcc lka aka epf t-epf',test:v=>/輸送艦|輸送艇|揚陸|landing (ship|craft)/.test(v)},
    {id:'patrol',label:'巡視船・巡視艇・哨戒艇',codes:'pgg pg pcf pc pt pce pb pp pl plh pm ps',test:v=>/巡視船|巡視艇|哨戒艦|哨戒艇|patrol (ship|boat|craft)/.test(v)},
    {id:'training',label:'練習艦（潜水艦以外）',codes:'tv',test:v=>!submarineDescription(v)&&/練習艦|練習船|訓練艦|training (ship|vessel)/.test(v)},
    {id:'support',label:'補助艦艇・支援船',codes:'as asr ars ams ao aoe aor aos aot ag ags agi agm agor agos agb agf agp agc aco at ats atf atg atv ad ar arl ahr ah ase arc t-ak t-ao t-ake t-aoe t-agos t-ags t-ah yt ytl ytb yn yrd yr yrbm apl ds pu',test:v=>/補助艦|支援艦|支援船|補給艦|救難艦|救助船|潜水母艦|測量船|音響測定艦|タグボート|tugboat|tender|rescue (ship|vessel)/.test(v)}
].map(g=>({...g,codes:new Set(g.codes.split(' '))}));
function shipTypeGroupMatches(g,s,code=hullCodeOf(s)){
    if(code==='cl'&&norm(s?.category)==='海上保安庁')return g.id==='patrol';
    if(code)return g.codes.has(code);
    // 明示的な艦種記号がない場合だけ入力済みの船種から補完する。
    return g.test(searchNorm(s?.type));
}
function matchesShipType(filter,s){
    if(!filter)return true;
    const code=hullCodeOf(s),type=norm(s?.type);
    if(filter.startsWith('group:')){
        const g=shipTypeGroups.find(g=>'group:'+g.id===filter);
        return !!g&&shipTypeGroupMatches(g,s,code);
    }
    if(filter.startsWith('code:'))return code===filter.slice(5);
    if(filter.startsWith('type:'))return type===filter.slice(5);
    if(filter==='unclassified')return !code&&(!type||['不明','未分類','unknown'].includes(type));
    return false;
}
function shipTypeChoices(ss){
    const codes=new Set(),typed=new Map();
    for(const s of ss){
        const code=hullCodeOf(s),type=norm(s?.type);
        if(code)codes.add(code);
        if(type&&!hullCodes.has(type)&&!typed.has(type))typed.set(type,String(s.type).trim());
    }
    return [
        ['船種グループ',shipTypeGroups.map(g=>['group:'+g.id,g.label])],
        ['艦種記号', [...codes].sort(cmp).map(code=>['code:'+code,code.toUpperCase()])],
        ['登録された船種', [...typed].sort((a,b)=>cmp(a[1],b[1])).map(([v,l])=>['type:'+v,l])],
        ['その他',[['unclassified','船種・記号が未設定']]]
    ];
}
function setShipTypeOptions(id,choices){
    const select=$(id),previous=select.value;select.replaceChildren();
    const first=el('option','すべて');first.value='';select.append(first);
    for(const [label,items] of choices){
        if(!items.length)continue;
        const group=el('optgroup');group.label=label;
        for(const [value,text] of items){const o=el('option',text);o.value=value;group.append(o);}
        select.append(group);
    }
    if([...select.options].some(o=>o.value===previous))select.value=previous;
}
function setOptions(id,options,first=null){const s=$(id),v=s.value;s.replaceChildren();if(first!==null){const o=el('option',first);o.value='';s.append(o);}for(const item of options){const [value,label]=Array.isArray(item)?item:[item,item];const o=el('option',label);o.value=value;s.append(o);}if([...s.options].some(o=>o.value===v))s.value=v;}
function refreshControls(){const typeChoices=shipTypeChoices(subjects);setShipTypeOptions('filterShipType',typeChoices);setShipTypeOptions('vesselShipType',typeChoices);setOptions('filterCategory',categories,'すべて');setOptions('vesselCategory',categories,'すべて');setOptions('filterLocation',[...new Set(records.map(r=>r.location).filter(Boolean))].sort(cmp),'すべて');setOptions('backupScope',[['all','すべてのデータ'],...Array.from(new Set(records.map(r=>r.date?.slice(0,4)).filter(Boolean))).sort().reverse().map(y=>[y,y+'年の撮影記録']),...Array.from(new Set(records.map(r=>r.date?.slice(0,7)).filter(Boolean))).sort().reverse().map(m=>[m,m+' の撮影記録'])]);setOptions('sort',[['date-desc','撮影日：新しい順'],['date-asc','撮影日：古い順'],...SF.map(([k,l])=>['s:'+k,l+'順']),...RF.filter(([k])=>k!=='date').map(([k,l])=>['r:'+k,l+'順']),...customFields.filter(f=>!f.hidden).map(f=>['c:'+f.scope+':'+f.id,f.label+'順'])]);setOptions('vesselSort',[['name','艦船名順'],['number','艦番号順'],['count','撮影件数：多い順'],...SF.filter(([k])=>!['name','number'].includes(k)).map(([k,l])=>[k,l+'順']),...custom('subject').map(f=>['c:'+f.id,f.label+'順'])]);const dl=$('subjectOptions');dl.replaceChildren(...subjects.map(s=>{const o=el('option');o.value=title(s)+' ｜ '+s.category+' ｜ '+s.id.slice(0,8);return o;}));$('locations').replaceChildren(...[...new Set(records.map(r=>r.location).filter(Boolean))].sort(cmp).map(x=>{const o=el('option');o.value=x;return o;}));}
function revoke(which){renderToken[which]++;for(const u of urls[which])URL.revokeObjectURL(u);urls[which]=[];}
function objectURL(blob,which){const u=URL.createObjectURL(blob);urls[which].push(u);return u;}
async function show(p){if(page==='entry'&&p!=='entry'){if((pending.length||editingRecord)&&!await ask('編集中の内容を破棄して移動しますか？'))return;pending=[];editingRecord=null;scan++;clearEntryPreview();}if(page!==p)releaseList(page);clearStatus();for(const x of document.querySelectorAll('.page'))x.hidden=x.id!==p;for(const b of document.querySelectorAll('nav button'))b.classList.toggle('active',b.dataset.page===p);page=p;if(p==='entry')startEntry();render();window.scrollTo(0,0);}
function render(){if(page==='gallery')renderGallery();if(page==='vessels')renderVessels();if(page==='stats')renderStats();if(page==='settings')renderSettings();}
function photoCover(parent,id,which,click){const b=btn('',click,'coverButton');const im=el('img',null,'cover');im.alt='登録写真';im.loading='lazy';b.append(im);parent.append(b);if(!id){im.remove();b.textContent='写真なし';b.style.aspectRatio='3/2';return;}const token=renderToken[which];get('photos',id).then(p=>{if(renderToken[which]!==token||!im.isConnected)return;if(p?.thumb)im.src=objectURL(p.thumb,which);else{im.remove();b.textContent='プレビューなし（詳細から保存写真）';b.style.aspectRatio='3/2';}}).catch(console.error);}
function pager(id,total,index,cb){const n=$(id);n.replaceChildren();const pages=Math.max(1,Math.ceil(total/24));const prev=btn('前へ',()=>cb(index-1)),next=btn('次へ',()=>cb(index+1));prev.disabled=index<=0;next.disabled=index>=pages-1;n.append(prev,el('span',`${index+1} / ${pages}`),next);}
function sortValue(r,key){const s=bySubject.get(r.subjectId)||{};if(key.startsWith('s:'))return s[key.slice(2)];if(key.startsWith('r:'))return r[key.slice(2)];const [,scope,id]=key.split(':');return (scope==='subject'?s:r).custom?.[id];}
// 4.2: 個艦別ギャラリー。撮影記録・写真のIDは変更しない。
let galleryMode='ship';
try{if(localStorage.getItem('ship-gallery-mode')==='record')galleryMode='record';}catch{}
function coverFor(s,rs){const ids=rs.flatMap(r=>r.photoIds);return ids.includes(s?.coverPhotoId)?s.coverPhotoId:[...rs].sort((a,b)=>cmp(b.date,a.date)||cmp(b.time,a.time)).find(r=>r.photoIds.length)?.photoIds[0];}
function groupGallery(list){const groups=new Map();for(const r of list){if(!groups.has(r.subjectId))groups.set(r.subjectId,[]);groups.get(r.subjectId).push(r);}return [...groups].map(([id,rs])=>({id,rs}));}
function renderGallery(){
    revoke('gallery');const q=norm($('search').value),cat=$('filterCategory').value,shipType=$('filterShipType').value,loc=$('filterLocation').value,from=$('filterFrom').value,to=$('filterTo').value,key=$('sort').value;
    let list=records.filter(r=>{const s=bySubject.get(r.subjectId)||{};return matchesShipType(shipType,s)&&matchesSearch(q,s,r)&&(!cat||s.category===cat)&&(!loc||r.location===loc)&&(!from||r.date>=from)&&(!to||r.date<=to);});
    list.sort((a,b)=>key==='date-asc'?cmp(a.date,b.date):key==='date-desc'?cmp(b.date,a.date):cmp(sortValue(a,key),sortValue(b,key)));
    const grouped=galleryMode==='ship', items=grouped?groupGallery(list):list;
    $('galleryMode').value=galleryMode;
    $('galleryHeading').textContent=grouped?'個艦別写真一覧':'撮影記録';
    galleryPage=Math.max(0,Math.min(galleryPage,Math.ceil(items.length/24)-1));
    $('galleryCount').textContent=grouped?items.length+' 隻 / 全 '+recordGroups.size+' 隻（'+list.length+' 件）':list.length+' 件 / 全 '+records.length+' 件';
    const grid=$('cards');grid.replaceChildren();
    for(const item of items.slice(galleryPage*24,galleryPage*24+24)){
        const rs=grouped?item.rs:[item],r=rs[0],s=bySubject.get(r.subjectId)||{},c=el('article',null,'card');
        const open=()=>grouped?showVessel(r.subjectId):showRecord(r.id);
        photoCover(c,grouped?coverFor(s,rs):r.photoIds[0],'gallery',open);
        const body=el('div',null,'content');body.append(el('h3',title(s)),el('span',s.category||'不明','tag'));
        if(grouped){const latest=[...rs].sort((a,b)=>cmp(b.date,a.date)||cmp(b.time,a.time))[0];body.append(el('p',s.shipClass||''),el('p','撮影 '+rs.length+' 回・写真 '+rs.reduce((n,x)=>n+x.photoIds.length,0)+' 枚'),el('small','最新：'+latest.date+' '+latest.location));}
        else body.append(el('p',r.date+'　'+r.location),el('small',r.photoIds.length+' 枚'));
        const acts=el('div',null,'actions');acts.append(btn(grouped?'写真・撮影履歴':'詳細',open),btn(grouped?'撮影追加':'編集',()=>grouped?openEntry(null,r.subjectId):openEntry(r.id)));body.append(acts);c.append(body);grid.append(c);
    }
    if(!items.length)grid.append(el('p','該当する記録はありません。'));
    pager('galleryPager',items.length,galleryPage,i=>{galleryPage=i;renderGallery();});
}
function renderVessels(){revoke('vessels');const q=norm($('vesselSearch').value),cat=$('vesselCategory').value,shipType=$('vesselShipType').value,key=$('vesselSort').value;let list=subjects.filter(s=>matchesShipType(shipType,s)&&matchesSearch(q,s)&&(!cat||s.category===cat));const val=s=>key.startsWith('c:')?s.custom?.[key.slice(2)]:s[key];list.sort((a,b)=>key==='count'?(recordGroups.get(b.id)?.length||0)-(recordGroups.get(a.id)?.length||0):cmp(val(a),val(b)));vesselPage=Math.max(0,Math.min(vesselPage,Math.ceil(list.length/24)-1));const grid=$('vesselCards');grid.replaceChildren();for(const s of list.slice(vesselPage*24,vesselPage*24+24)){const rs=recordGroups.get(s.id)||[],r=[...rs].sort((a,b)=>cmp(b.date,a.date)).find(x=>x.photoIds.length);const c=el('article',null,'card');photoCover(c,coverFor(s,rs),'vessels',()=>showVessel(s.id));const body=el('div',null,'content');body.append(el('h3',title(s)),el('span',s.category||'不明','tag'),el('p',s.shipClass||''),el('small',rs.length?rs.length+' 回撮影':'未撮影'));const a=el('div',null,'actions');a.append(btn('撮影履歴',()=>showVessel(s.id)),btn('撮影追加',()=>openEntry(null,s.id)));body.append(a);c.append(body);grid.append(c);}if(!list.length)grid.append(el('p',subjects.length?'該当する艦船はありません。':'艦船が登録されていません。'));pager('vesselPager',list.length,vesselPage,i=>{vesselPage=i;renderVessels();});}
function formFields(container,defs,scope,obj={},disabled=false){container.replaceChildren();for(const [k,l,type='text',required] of [...defs,...custom(scope).map(f=>['custom:'+f.id,f.label,f.type,false])]){const label=el('label',l),input=el(type==='category'?'select':type==='textarea'?'textarea':'input');input.dataset.key=k;input.required=!!required;input.disabled=disabled;if(type==='category'){for(const x of categories){const o=el('option',x);o.value=x;input.append(o);}}else if(type!=='textarea'){input.type=type;if(type==='number')input.step='any';}input.value=(k.startsWith('custom:')?obj.custom?.[k.slice(7)]:obj[k])??(type==='category'?categories[0]:'');if(k==='location')input.setAttribute('list','locations');label.append(input);container.append(label);}}
function readFields(container,old={}){const out={...old,custom:{...old.custom}};for(const input of container.querySelectorAll('[data-key]')){const k=input.dataset.key;if(k.startsWith('custom:'))out.custom[k.slice(7)]=input.value.trim();else out[k]=input.value.trim();}return out;}
function startEntry(r=null,s=null){editingRecord=r;entrySubject=s||bySubject.get(r?.subjectId)||null;pending=[];kept=[...(r?.photoIds||[])];editPhotoPage=0;scan++;exifDate=null;$('entryForm').reset();photoChoices=new WeakMap();$('entryQuality').value=defaultQuality;$('entryTitle').textContent=r?'撮影記録を編集':'新規撮影記録';$('subjectLookup').value=entrySubject?title(entrySubject)+' ｜ '+entrySubject.category+' ｜ '+entrySubject.id.slice(0,8):'';formFields($('entrySubjectFields'),SF,'subject',entrySubject||{},!!entrySubject);formFields($('recordFields'),RF,'record',r||{});$('allowNoPhoto').checked=!!r&&!kept.length;$('subjectStatus').textContent=entrySubject?'既存艦船：'+title(entrySubject)+'（基本情報は個艦一覧から編集）':'新規艦船として登録します。';$('exifStatus').textContent='';$('applyDate').hidden=true;renderEditPhotos();}
async function openEntry(id,sid){if($('detail').open)$('detail').close();if(page==='entry'&&(pending.length||editingRecord)&&!await ask('編集中の内容を破棄しますか？'))return;releaseList(page);clearStatus();for(const x of document.querySelectorAll('.page'))x.hidden=x.id!=='entry';for(const b of document.querySelectorAll('nav button'))b.classList.toggle('active',b.dataset.page==='entry');page='entry';startEntry(records.find(r=>r.id===id)||null,bySubject.get(sid)||null);window.scrollTo(0,0);}
function chooseSubject(s){entrySubject=s;formFields($('entrySubjectFields'),SF,'subject',s||{},!!s);$('subjectStatus').textContent=s?'既存艦船：'+title(s):'新規艦船として登録します。';}
function groupKey(s){return JSON.stringify([norm(s.category),norm(s.number),norm(s.name)]);}
function isUnknown(s){return !norm(s.name)||/不明|未特定|unknown/.test(norm(s.name));}
// 4.3: decode one image at a time, release the full-size image immediately.
const nextTurn=()=>new Promise(resolve=>setTimeout(resolve,0));
let thumbQueue=Promise.resolve();
// 4.5: JPEG resizing is local, and each stored file remains independently downloadable.
const QUALITY=Object.freeze({original:{label:'原画',limit:0,rank:0},high:{label:'高画質',limit:3840,jpeg:.90,rank:1},standard:{label:'標準',limit:1920,jpeg:.84,rank:2},light:{label:'軽量',limit:1280,jpeg:.78,rank:3}});
const validQuality=q=>Object.prototype.hasOwnProperty.call(QUALITY,q)?q:'original';
let defaultQuality='original', photoChoices=new WeakMap(), storageCheck=0, compressStop=false;
const byteText=n=>{n=Math.max(0,Number(n)||0);return n>=1073741824?(n/1073741824).toFixed(2)+' GB':n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?(n/1024).toFixed(1)+' KB':n+' B';};
const photoLabel=p=>p?.compressed?QUALITY[validQuality(p.savedQuality)].label+'・JPEG圧縮済み':p?.protectOriginal?'原画・圧縮保護':'原画';
function chooseQuality(f){return validQuality(photoChoices.get(f)||$('entryQuality').value);}
async function jpegSource(blob){if(blob.size<3)return false;const a=new Uint8Array(await blob.slice(0,3).arrayBuffer());return a[0]===255&&a[1]===216&&a[2]===255;}
async function resizeJPEG(blob,q){
    const mode=QUALITY[validQuality(q)];if(!mode.limit)return {blob,reason:'original'};
    if(!await jpegSource(blob))return {blob,reason:'unsupported'};
    let bitmap=null,img=null,url=null,canvas=null;
    try{
        if(typeof createImageBitmap==='function'){try{bitmap=await createImageBitmap(blob,{imageOrientation:'from-image'});}catch{}}
        if(!bitmap){url=URL.createObjectURL(blob);img=new Image();await new Promise((ok,no)=>{img.onload=ok;img.onerror=no;img.src=url;});}
        const src=bitmap||img,w=bitmap?bitmap.width:img.naturalWidth,h=bitmap?bitmap.height:img.naturalHeight;
        if(!w||!h)throw new Error('画像サイズ不明');
        const scale=Math.min(1,mode.limit/Math.max(w,h));canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
        const ctx=canvas.getContext('2d',{alpha:false});if(!ctx)throw new Error('画像処理不可');ctx.drawImage(src,0,0,canvas.width,canvas.height);
        if(bitmap){bitmap.close();bitmap=null;}if(img){img.removeAttribute('src');img=null;}if(url){URL.revokeObjectURL(url);url=null;}
        const result=await new Promise(ok=>canvas.toBlob(ok,'image/jpeg',mode.jpeg));
        if(!result||result.type!=='image/jpeg'||!result.size)throw new Error('JPEG変換不可');
        if(result.size>=blob.size)return {blob,reason:'not-smaller'};
        return {blob:result,reason:'compressed',width:canvas.width,height:canvas.height};
    }catch{return {blob,reason:'failed'};}
    finally{if(bitmap)bitmap.close();if(img)img.removeAttribute('src');if(url)URL.revokeObjectURL(url);if(canvas){canvas.width=1;canvas.height=1;}}
}
function preparePhoto(blob,q){const job=thumbQueue.then(nextTurn).then(()=>resizeJPEG(blob,q));thumbQueue=job.catch(()=>null);return job;}
function compressedMeta(p,result,q){
    const name=String(p.name||'photo').replace(/\.[^.]+$/,'')+'.jpg';
    return {...p,name,type:'image/jpeg',size:result.blob.size,originalName:p.originalName||p.name,originalSize:p.originalSize??p.size,compressed:true,savedQuality:q,width:result.width,height:result.height,protectOriginal:false};
}
async function estimateSpace(){try{const x=await navigator.storage?.estimate?.();if(!Number.isFinite(x?.usage)||!Number.isFinite(x?.quota)||x.quota<=0)return null;return {...x,remaining:Math.max(0,x.quota-x.usage)};}catch{return null;}}
function lowSpace(x){return x&& (x.remaining<100*1024*1024||x.usage/x.quota>=.9);}
async function entrySpace(){
    const token=++storageCheck,x=await estimateSpace();if(token!==storageCheck||page!=='entry')return;
    const size=pending.reduce((n,f)=>n+f.size,0);
    $('entryStorage').textContent=(size?'選択した元ファイル：'+byteText(size)+'。 ':'')+(x?'ブラウザ保存可能容量の目安：'+byteText(x.remaining)+(lowSpace(x)||size>x.remaining?'。⚠ 容量が少ない可能性があります。画質を下げるか空きを確保してください。':'。'):'保存可能容量は取得できません。');
}


const pendingThumbs=new WeakMap(), exifCache=new WeakMap();
let editPhotoPage=0;
const EDIT_PAGE_SIZE=12;
async function decodeThumb(file){
    let bitmap=null,img=null,url=null,canvas=null;
    try{
        if(typeof createImageBitmap==='function'){
            try{bitmap=await createImageBitmap(file);}catch{}
        }
        if(!bitmap){
            url=URL.createObjectURL(file);img=new Image();
            await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=reject;img.src=url;});
        }
        const source=bitmap||img,w=bitmap?bitmap.width:img.naturalWidth,h=bitmap?bitmap.height:img.naturalHeight;
        if(!w||!h)return null;
        const scale=Math.min(1,640/Math.max(w,h));canvas=document.createElement('canvas');
        canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
        const ctx=canvas.getContext('2d');if(!ctx)return null;ctx.drawImage(source,0,0,canvas.width,canvas.height);
        if(bitmap){bitmap.close();bitmap=null;}
        if(img){img.removeAttribute('src');img=null;}if(url){URL.revokeObjectURL(url);url=null;}
        return await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.78));
    }catch{return null;}
    finally{if(bitmap)bitmap.close();if(img)img.removeAttribute('src');if(url)URL.revokeObjectURL(url);if(canvas){canvas.width=1;canvas.height=1;}}
}
function makeThumb(file){
    const job=thumbQueue.then(nextTurn).then(()=>decodeThumb(file));
    thumbQueue=job.catch(()=>null);return job;
}
function selectedThumb(file){
    if(!pendingThumbs.has(file))pendingThumbs.set(file,makeThumb(file));
    return pendingThumbs.get(file);
}
function cachedExif(file){
    if(!exifCache.has(file))exifCache.set(file,readExif(file));
    return exifCache.get(file);
}
function clearEntryPreview(){revoke('entry');$('editPhotos').replaceChildren();}
function releaseList(p){if(p==='gallery'){revoke('gallery');$('cards').replaceChildren();}if(p==='vessels'){revoke('vessels');$('vesselCards').replaceChildren();}}
async function renderEditPhotos(){
    clearEntryPreview();entrySpace();const token=renderToken.entry,n=$('editPhotos');
    const items=[...kept.map(id=>({id})),...pending.map(file=>({file}))];
    const pages=Math.max(1,Math.ceil(items.length/EDIT_PAGE_SIZE));editPhotoPage=Math.max(0,Math.min(editPhotoPage,pages-1));
    const jobs=[];
    if(items.length){const label=el('small',`写真 ${items.length} 枚（追加 ${pending.length} 枚）`);label.style.gridColumn='1 / -1';n.append(label);}
    for(const item of items.slice(editPhotoPage*EDIT_PAGE_SIZE,(editPhotoPage+1)*EDIT_PAGE_SIZE)){
        const c=el('div',null,'thumb'),im=el('img');im.alt=item.file?.name||'登録写真';im.decoding='async';im.loading='lazy';
        const status=el('small',item.file?.name||'写真');c.append(im,status);
        if(item.file){const file=item.file;const select=el('select');select.style.maxWidth='100%';select.style.minWidth='0';select.setAttribute('aria-label',file.name+' の保存画質');for(const [v,l] of [['','今回の設定に従う'],['original','原画（保護）'],['high','高画質'],['standard','標準'],['light','軽量']]){const o=el('option',l);o.value=v;select.append(o);}select.value=photoChoices.get(file)||'';select.onchange=()=>{if(busy)return;if(select.value)photoChoices.set(file,select.value);else photoChoices.delete(file);};c.append(el('small',byteText(file.size)),select);c.append(btn('取り消し' ,()=>{if(busy)return;pending=pending.filter(x=>x!==file);renderEditPhotos();refreshExif();}));}
        else{const id=item.id;c.append(btn('削除',async()=>{if(busy||!await ask('この写真を削除しますか？変更を保存すると削除が確定します。',{okText:'削除する',danger:true}))return;kept=kept.filter(x=>x!==id);renderEditPhotos();},'danger'));}
        n.append(c);
        jobs.push(async()=>{let thumb;if(item.file){thumb=await selectedThumb(item.file);}else{const p=await get('photos',item.id);thumb=p?.thumb;status.textContent=p?.name||'写真';}
            if(token!==renderToken.entry||page!=='entry'||!im.isConnected)return;
            if(thumb)im.src=objectURL(thumb,'entry');else{im.remove();c.prepend(el('small','プレビューなし（保存写真は保持）'));}
        });
    }
    if(pages>1){const row=el('div',null,'actions');row.style.gridColumn='1 / -1';const prev=btn('前へ',()=>{if(!busy){editPhotoPage--;renderEditPhotos();}}),next=btn('次へ',()=>{if(!busy){editPhotoPage++;renderEditPhotos();}});prev.disabled=editPhotoPage===0;next.disabled=editPhotoPage===pages-1;row.append(prev,el('span',`${editPhotoPage+1} / ${pages}`),next);n.append(row);}
    for(const job of jobs){if(token!==renderToken.entry||page!=='entry'||busy)break;try{await job();}catch(e){console.error(e);}await nextTurn();}
}
async function saveEntry(e){e.preventDefault();if(busy)return;$('photoInput').disabled=true;$('entryQuality').disabled=true;for(const x of $('editPhotos').querySelectorAll('select'))x.disabled=true;try{await task(async()=>{let s=entrySubject||readFields($('entrySubjectFields'));const r=readFields($('recordFields'),editingRecord||{});if(!s.name?.trim()||!r.date||!r.location?.trim())throw new Error('艦名・日付・場所を入力してください');if(!pending.length&&!kept.length&&!$('allowNoPhoto').checked)throw new Error('写真を選択してください');if(!entrySubject){const matches=subjects.filter(x=>!isUnknown(s)&&groupKey(x)===groupKey(s));if(matches.length===1&&await ask('同じ艦名・番号の艦船があります。既存の個艦を使用しますか？'))s=matches[0];else s={...s,id:uid()};}r.id=editingRecord?.id||uid();r.subjectId=s.id;r.photoIds=[...kept];const photos=[],originals=[];let savedBytes=0,originalBytes=0,unchanged=0;const choices=pending.map(f=>chooseQuality(f));for(let i=0;i<pending.length;i++){const f=pending[i],id=uid(),q=choices[i];say(`写真を準備中 ${i+1}/${pending.length}`);const result=await preparePhoto(f,q);let meta={id,recordId:r.id,name:f.name,type:f.type,size:f.size,lastModified:f.lastModified,thumb:await selectedThumb(f),savedQuality:'original',protectOriginal:q==='original'};if(result.reason==='compressed')meta=compressedMeta(meta,result,q);else if(q!=='original')unchanged++;photos.push(meta);originals.push({id,blob:result.blob});savedBytes+=result.blob.size;originalBytes+=f.size;r.photoIds.push(id);await nextTurn();}const space=await estimateSpace(),need=savedBytes+photos.reduce((sum,p)=>sum+(p.thumb?.size||0),0);if(photos.length&&space&&need>space.remaining){if(!await ask('保存容量が不足している可能性があります。必要容量：約 '+byteText(need)+'、空き目安：'+byteText(space.remaining)+'。保存を試しますか？失敗時は入力内容を保持します。'))return;}else if(photos.length&&lowSpace(space)&&!await ask('ブラウザの保存容量が少なくなっています。保存を続けますか？'))return;const removed=(editingRecord?.photoIds||[]).filter(id=>!kept.includes(id));await transact(['subjects','records','photos','originals'],'readwrite',t=>{t.objectStore('subjects').put(s);t.objectStore('records').put(r);for(const p of photos)t.objectStore('photos').put(p);for(const p of originals)t.objectStore('originals').put(p);for(const id of removed){t.objectStore('photos').delete(id);t.objectStore('originals').delete(id);}});pending=[];editingRecord=null;clearEntryPreview();await load();await show('gallery');say('撮影記録を保存しました。'+(photos.length?' 追加写真：'+byteText(savedBytes)+(originalBytes>savedBytes?'（'+byteText(originalBytes-savedBytes)+' 削減）':'')+(unchanged?'。圧縮できない・小さくならない '+unchanged+' 枚は原画のまま保存。':'') :''));});}finally{$('photoInput').disabled=false;$('entryQuality').disabled=false;if(page==='entry')renderEditPhotos();}}
function dlRows(rows){const d=el('dl');for(const [k,v] of rows)d.append(el('dt',k),el('dd',v));return d;}
function detailOpen(name){clearStatus();revoke('detail');$('detailTitle').textContent=name;$('detailBody').replaceChildren();if(!$('detail').open)$('detail').showModal();return $('detailBody');}
function showRecord(id){
    const r=records.find(x=>x.id===id);if(!r)return;const s=bySubject.get(r.subjectId)||{},n=detailOpen(title(s));
    n.append(dlRows([...fieldRows(s,SF,'subject'),...fieldRows(r,RF,'record')]));const photos=el('div',null,'thumbs'),controls=el('div',null,'actions');n.append(photos,controls);
    let p=0,serial=0,local=[];const pages=Math.max(1,Math.ceil(r.photoIds.length/EDIT_PAGE_SIZE));
    function draw(){for(const u of local){URL.revokeObjectURL(u);const i=urls.detail.indexOf(u);if(i>=0)urls.detail.splice(i,1);}local=[];const seq=++serial,token=renderToken.detail;photos.replaceChildren();controls.replaceChildren();
        for(const id of r.photoIds.slice(p*EDIT_PAGE_SIZE,(p+1)*EDIT_PAGE_SIZE)){const c=el('div',null,'thumb'),im=el('img');im.alt='撮影写真';im.decoding='async';im.loading='lazy';c.append(im,btn('保存写真を表示',()=>showPhoto(id,r.id)),btn('保存写真を保存',()=>downloadPhoto(id)));photos.append(c);get('photos',id).then(x=>{if(seq!==serial||token!==renderToken.detail||!im.isConnected)return;if(x?.thumb){const u=objectURL(x.thumb,'detail');local.push(u);im.src=u;}else{im.remove();}c.prepend(el('small',(x?.name||'写真')+(x?' ｜ '+photoLabel(x)+' ｜ '+byteText(x.size):'')));}).catch(console.error);}
        if(pages>1){const prev=btn('前へ',()=>{p--;draw();}),next=btn('次へ',()=>{p++;draw();});prev.disabled=p===0;next.disabled=p===pages-1;controls.append(prev,el('span',`${p+1} / ${pages}`),next);}
    }draw();const a=el('div',null,'actions');a.append(btn('個艦履歴',()=>showVessel(s.id)),btn('編集',()=>openEntry(r.id)),btn('撮影記録を削除',()=>deleteRecord(r),'danger'));n.append(a);
}
async function showPhoto(id,rid){const [p,o]=await Promise.all([get('photos',id),get('originals',id)]);if(!o?.blob)throw new Error('保存写真がありません');const n=detailOpen(p.name);const im=el('img',null,'fullPhoto');im.alt=p.name;im.src=objectURL(o.blob,'detail');n.append(el('p',photoLabel(p)+' ｜ '+byteText(p.size)+(p.compressed?'（元ファイル '+byteText(p.originalSize)+'）':'')),im,btn('保存写真を保存',()=>downloadPhoto(id)),btn('記録に戻る',()=>showRecord(rid)));if(!p.compressed)n.append(btn(p.protectOriginal?'原画保護を解除':'原画を圧縮から保護',async()=>{await task(async()=>{await transact(['photos'],'readwrite',t=>{const store=t.objectStore('photos'),r=store.get(id);r.onsuccess=()=>{const current=r.result;if(current&&!current.compressed)store.put({...current,protectOriginal:!current.protectOriginal});};});await showPhoto(id,rid);});}));}
function download(blob,name){const u=URL.createObjectURL(blob),a=el('a');a.href=u;a.download=name||'photo';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),60000);}
async function downloadPhoto(id){const [p,o]=await Promise.all([get('photos',id),get('originals',id)]);if(!o?.blob)throw new Error('写真がありません');download(o.blob,p?.name||id);}
function showVessel(id,historyPage=0){
    const s=bySubject.get(id);if(!s)return;const n=detailOpen(title(s)),rs=[...(recordGroups.get(id)||[])].sort((a,b)=>cmp(b.date,a.date)||cmp(b.time,a.time));
    n.append(dlRows(fieldRows(s,SF,'subject')));
    const a=el('div',null,'actions');a.append(btn('撮影記録を追加',()=>openEntry(null,id)),btn('個艦情報を編集',()=>editVessel(id)),btn('別の登録をこの個艦に統合',()=>mergePanel(id)),btn('個艦を削除',()=>deleteVessel(s),'danger'));
    n.append(a,el('h3','全撮影履歴：'+rs.length+' 件・写真 '+rs.reduce((v,r)=>v+r.photoIds.length,0)+' 枚'));
    if(!rs.length)n.append(el('p','未撮影'));
    const pages=Math.max(1,Math.ceil(rs.length/12));historyPage=Math.max(0,Math.min(historyPage,pages-1));
    for(const r of rs.slice(historyPage*12,historyPage*12+12)){
        const h=el('details',null,'history shipHistory');h.append(el('summary',r.date+'　'+r.location+'　（'+r.photoIds.length+' 枚）'));
        const content=el('div');h.append(content);let loaded=false;
        h.addEventListener('toggle',()=>{if(!h.open||loaded)return;loaded=true;
            if(r.notes)content.append(el('p',r.notes));
            const thumbs=el('div',null,'thumbs');content.append(thumbs);let photoPage=0;let localURLs=[];let serial=0;
            function draw(){for(const u of localURLs){URL.revokeObjectURL(u);const ix=urls.detail.indexOf(u);if(ix>=0)urls.detail.splice(ix,1);}localURLs=[];const seq=++serial;thumbs.replaceChildren();const token=renderToken.detail;
                for(const pid of r.photoIds.slice(photoPage*24,photoPage*24+24)){
                    const c=el('div',null,'thumb'),im=el('img');im.alt='撮影写真';im.loading='lazy';const imageButton=btn('',()=>showPhoto(pid,r.id),'photoTile');imageButton.append(im);c.append(imageButton,btn(s.coverPhotoId===pid?'代表写真に設定済み':'代表写真に設定',()=>setCover(id,pid,historyPage)));thumbs.append(c);
                    get('photos',pid).then(p=>{if(token!==renderToken.detail||seq!==serial||!im.isConnected)return;if(p?.thumb){const u=objectURL(p.thumb,'detail');localURLs.push(u);im.src=u;}else{im.remove();imageButton.textContent='保存写真を開く';}c.append(el('small',p?.name||'写真'));}).catch(console.error);
                }
                const pp=Math.max(1,Math.ceil(r.photoIds.length/24));photoPager.replaceChildren();if(pp>1){const prev=btn('前へ',()=>{photoPage--;draw();}),next=btn('次へ',()=>{photoPage++;draw();});prev.disabled=photoPage===0;next.disabled=photoPage===pp-1;photoPager.append(prev,el('span',(photoPage+1)+' / '+pp),next);}
            }
            const photoPager=el('div',null,'pager');content.append(photoPager);draw();const acts=el('div',null,'actions');acts.append(btn('記録詳細',()=>showRecord(r.id)),btn('編集',()=>openEntry(r.id)));content.append(acts);
        });n.append(h);
    }
    if(pages>1){const nav=el('div',null,'pager'),prev=btn('前へ',()=>showVessel(id,historyPage-1)),next=btn('次へ',()=>showVessel(id,historyPage+1));prev.disabled=historyPage===0;next.disabled=historyPage===pages-1;nav.append(prev,el('span',(historyPage+1)+' / '+pages),next);n.append(nav);}
    if(rs.length===1)n.querySelector('.shipHistory').open=true;
}
async function setCover(id,pid,historyPage){const s=await get('subjects',id);if(!s||!(recordGroups.get(id)||[]).some(r=>r.photoIds.includes(pid)))throw new Error('写真が見つかりません');await put('subjects',{...s,coverPhotoId:pid});await load();showVessel(id,historyPage);say('代表写真を設定しました。');}
function mergePanel(id){const target=bySubject.get(id);if(!target)return;const n=detailOpen('個艦の統合');n.append(el('p','統合先：'+title(target)+'（'+target.category+'）'),el('p','同じ実在の艦船であることを確認し、統合元を選択してください。撮影記録・保存写真は残ります。'));
    const select=el('select');select.setAttribute('aria-label','統合元の個艦');const empty=el('option','統合元を選択');empty.value='';select.append(empty);
    const candidates=subjects.filter(x=>x.id!==id).sort((a,b)=>Number(groupKey(b)===groupKey(target))-Number(groupKey(a)===groupKey(target))||cmp(title(a),title(b)));
    for(const x of candidates){const o=el('option',title(x)+' ｜ '+x.category+' ｜ '+(recordGroups.get(x.id)?.length||0)+'件 ｜ '+x.id.slice(0,8));o.value=x.id;select.append(o);}n.append(select);
    const info=el('div');n.append(info);select.onchange=()=>{info.replaceChildren();const source=bySubject.get(select.value);if(source)info.append(dlRows(fieldRows(source,SF,'subject')));};
    const acts=el('div',null,'actions');acts.append(btn('戻る',()=>showVessel(id)),btn('この個艦に統合する',async()=>{if(!select.value){await notice('統合元を選んでください。');return;}await mergeSubjects(id,select.value);},'danger'));n.append(acts);
}
function mergedSubject(target,source){const result={...target,custom:{...target.custom}},conflicts=[];const nonempty=v=>v!=null&&String(v).trim()!=='';
    for(const [k,label] of SF){if(k==='subjectNotes')continue;if(!nonempty(result[k]))result[k]=source[k]??'';else if(nonempty(source[k])&&result[k]!==source[k])conflicts.push(label+'：'+source[k]);}
    for(const [k,v] of Object.entries(source.custom||{})){if(!nonempty(result.custom[k]))result.custom[k]=v;else if(nonempty(v)&&v!==result.custom[k])conflicts.push((customFields.find(f=>f.id===k)?.label||k)+'：'+v);}
    if(!result.coverPhotoId&&source.coverPhotoId)result.coverPhotoId=source.coverPhotoId;
    const note=[source.subjectNotes,...conflicts].filter(nonempty);if(note.length)result.subjectNotes=[result.subjectNotes,'【統合元：'+title(source)+'】\n'+note.join('\n')].filter(nonempty).join('\n');return result;
}
async function mergeSubjects(targetId,sourceId){if(targetId===sourceId)return;const target=bySubject.get(targetId),source=bySubject.get(sourceId);if(!target||!source)return;if(!await ask(title(source)+' を '+title(target)+' に統合しますか？\n撮影記録と写真は保持されます。統合先の基本情報を優先し、相違点は艦船備考に残します。統合元の個艦カードはなくなります。事前バックアップを推奨します。',{okText:'統合する',danger:true}))return;
    await task(async()=>{await new Promise((resolve,reject)=>{const tx=db.transaction(['subjects','records'],'readwrite'),ss=tx.objectStore('subjects'),rr=tx.objectStore('records'),a=ss.get(targetId),b=ss.get(sourceId),c=rr.getAll();let error=null;tx.oncomplete=resolve;tx.onabort=()=>reject(error||tx.error||new Error('統合が中断されました'));c.onsuccess=()=>{try{if(!a.result||!b.result)throw new Error('統合対象が見つかりません');ss.put(mergedSubject(a.result,b.result));for(const r of c.result)if(r.subjectId===sourceId)rr.put({...r,subjectId:targetId});ss.delete(sourceId);}catch(e){error=e;tx.abort();}};});await load();showVessel(targetId);say('個艦を統合しました。写真と撮影記録は保持されています。');});
}
async function deleteRecord(r){if(!await ask('撮影記録と添付写真を削除しますか？（個艦情報は残ります）',{okText:'削除する',danger:true}))return;await task(async()=>{await transact(['records','photos','originals'],'readwrite',t=>{t.objectStore('records').delete(r.id);for(const id of r.photoIds){t.objectStore('photos').delete(id);t.objectStore('originals').delete(id);}});$('detail').close();await load();say('撮影記録を削除しました。');});}
async function deleteVessel(s){if(recordGroups.get(s.id)?.length){await notice('撮影記録がある個艦は削除できません。先に撮影記録を削除してください。');return;}if(!await ask(title(s)+' を削除しますか？',{okText:'削除する',danger:true}))return;await task(async()=>{await transact(['subjects'],'readwrite',t=>t.objectStore('subjects').delete(s.id));$('detail').close();await load();say('個艦を削除しました。');});}
function editVessel(id){editingVessel=bySubject.get(id)||null;if($('detail').open)$('detail').close();formFields($('vesselFields'),SF,'subject',editingVessel||{});$('vesselDialog').showModal();}
$('vesselForm').onsubmit=e=>{e.preventDefault();task(async()=>{const s=readFields($('vesselFields'),editingVessel||{});if(!s.name)throw new Error('艦名を入力してください');s.id=editingVessel?.id||uid();if(!editingVessel&&subjects.some(x=>!isUnknown(s)&&groupKey(x)===groupKey(s))&&!await ask('同じ艦名・番号の個艦があります。別個体として登録しますか？'))return;await put('subjects',s);$('vesselDialog').close();await load();say('個艦情報を保存しました。');});};
function statsList(id,list){const counts=new Map();for(const x of list){const k=x||'不明';counts.set(k,(counts.get(k)||0)+1);}const rows=[...counts].sort((a,b)=>b[1]-a[1]),max=rows[0]?.[1]||1,n=$(id);n.replaceChildren();for(const [k,v] of rows){const line=el('div',null,'statline'),bar=el('div',null,'bar'),i=el('i');i.style.width=v/max*100+'%';bar.append(i);line.append(el('span',k),bar,el('span',v));n.append(line);}if(!rows.length)n.append(el('p','データなし'));}
function renderStats(){const n=$('metrics');n.replaceChildren();for(const [k,v] of [['登録個艦',subjects.length],['撮影済み個艦',subjects.filter(s=>recordGroups.get(s.id)?.some(r=>r.photoIds.length)).length],['撮影記録',records.length],['写真',records.reduce((a,r)=>a+r.photoIds.length,0)]]){const c=el('div',null,'metric');c.append(el('strong',v),el('span',k));n.append(c);}statsList('categoryStats',subjects.map(s=>s.category));statsList('yearStats',records.map(r=>r.date?.slice(0,4)));statsList('locationStats',records.map(r=>r.location));}
function renderSettings(){$('defaultQuality').value=defaultQuality;$('qualitySaved').textContent='新規登録の初期画質：'+QUALITY[defaultQuality].label+'（この端末に保存）';const c=$('categoryList');c.replaceChildren();for(const cat of categories){const row=el('div',null,'dataRow');row.append(el('span',cat),btn('名称変更',()=>renameCategory(cat)),btn('削除',()=>removeCategory(cat),'danger'));c.append(row);}const f=$('fieldList');f.replaceChildren();for(const d of customFields){const row=el('div',null,'dataRow');row.append(el('span',d.label+' / '+(d.scope==='subject'?'艦船':'撮影記録')+(d.hidden?' / 非表示':'')),btn('名称変更',()=>changeField(d,'rename')),btn(d.hidden?'再表示':'非表示',()=>changeField(d,'toggle')));f.append(row);}storageInfo();}
async function renameCategory(cat){const next=(await inputName('新しい分類名',cat))?.trim();if(!next||next===cat)return;if(categories.includes(next))throw new Error('同じ分類が存在します');await task(async()=>{const updated=categories.map(x=>x===cat?next:x);await transact(['settings','subjects'],'readwrite',t=>{t.objectStore('settings').put({key:'config',categories:updated,customFields});for(const s of subjects.filter(s=>s.category===cat))t.objectStore('subjects').put({...s,category:next});});await load();});}
async function removeCategory(cat){if(categories.length<=1||subjects.some(s=>s.category===cat)){await notice('使用中の分類または最後の分類は削除できません。');return;}if(!await ask(cat+' を削除しますか？',{okText:'削除する',danger:true}))return;categories=categories.filter(x=>x!==cat);await configSave();await load();}
async function changeField(d,action){if(action==='rename'){const name=(await inputName('新しい項目名',d.label))?.trim();if(!name)return;d.label=name;}else d.hidden=!d.hidden;await configSave();await load();}
$('categoryForm').onsubmit=e=>{e.preventDefault();task(async()=>{const v=$('newCategory').value.trim();if(!v||categories.includes(v))throw new Error('空欄または重複です');categories.push(v);await configSave();$('categoryForm').reset();await load();});};
$('fieldForm').onsubmit=e=>{e.preventDefault();task(async()=>{const label=$('fieldLabel').value.trim();if(!label)throw new Error('項目名を入力してください');customFields.push({id:uid(),label,scope:$('fieldScope').value,type:$('fieldType').value,hidden:false});await configSave();$('fieldForm').reset();await load();});};
async function photoUsage(){
    return new Promise((ok,no)=>{let count=0,bytes=0,thumbs=0,protectedCount=0,compressed=0;const t=db.transaction('photos'),r=t.objectStore('photos').openCursor();r.onsuccess=()=>{const c=r.result;if(!c)return;const p=c.value;count++;bytes+=Number(p.size)||0;thumbs+=p.thumb?.size||0;if(p.protectOriginal)protectedCount++;if(p.compressed)compressed++;c.continue();};t.oncomplete=()=>ok({count,bytes,thumbs,protectedCount,compressed});t.onabort=()=>no(t.error);});
}
let storageVersion=0;
async function storageInfo(){
    const v=++storageVersion;
    try{const [u,x,p]=await Promise.all([photoUsage(),estimateSpace(),navigator.storage?.persisted?.().catch(()=>false)]);if(v!==storageVersion)return;
        $('photoStorage').textContent='写真 '+u.count+' 枚：'+byteText(u.bytes)+' ／ サムネイル：'+byteText(u.thumbs)+' ／ 合計：'+byteText(u.bytes+u.thumbs)+'（圧縮済み '+u.compressed+' 枚・原画保護 '+u.protectedCount+' 枚）';
        $('storageStatus').textContent=x?'ブラウザ領域の使用量（サイト全体の推定）：'+byteText(x.usage)+' / 上限目安 '+byteText(x.quota)+'。空き目安 '+byteText(x.remaining)+'。永続化：'+(p?'許可済み':'未確認・未許可'):'ブラウザ領域の使用量は取得できません。';
        $('storageWarning').hidden=!lowSpace(x);$('storageWarning').textContent=lowSpace(x)?'⚠ ブラウザの保存容量が少なくなっています。バックアップや容量の確保を推奨します。':'';
    }catch{if(v===storageVersion)$('photoStorage').textContent='使用容量を取得できませんでした。';}
}
$('defaultQuality').onchange=()=>{const q=validQuality($('defaultQuality').value);if(busy){$('defaultQuality').value=defaultQuality;return;}task(async()=>{try{await put('settings',{key:'photoQuality',value:q});defaultQuality=q;$('qualitySaved').textContent='新規登録の初期画質：'+QUALITY[q].label+'（保存済み）';}finally{$('defaultQuality').value=defaultQuality;}});};
$('entryQuality').onchange=()=>{if(!busy)entrySpace();};
$('refreshStorage').onclick=()=>storageInfo();
$('stopCompression').onclick=()=>{compressStop=true;$('stopCompression').disabled=true;$('compressionResult').textContent='現在の写真の処理後に中止します。';};
$('compressExisting').onclick=()=>task(async()=>{
    const q=validQuality($('batchQuality').value);if(q==='original')return;
    const ids=[...new Set(records.flatMap(r=>r.photoIds))];if(!ids.length){await notice('登録済み写真はありません。');return;}
    if(!await ask('最大 '+ids.length+' 枚を '+QUALITY[q].label+' に圧縮します。\n圧縮前の画質には戻せません。写真のEXIF等も失われます。原画保護された写真は対象外です。\n別の場所にZIPバックアップを保存しましたか？',{okText:'バックアップ済み・圧縮開始',danger:true}))return;
    compressStop=false;$('stopCompression').disabled=false;$('batchQuality').disabled=true;let done=0,changed=0,skipped=0,failed=0,saved=0,interrupted=false;
    try{
        for(const id of ids){if(compressStop)break;
            const msg='圧縮中 '+(done+1)+' / '+ids.length+' 枚';say(msg);$('compressionResult').textContent=msg;
            const p=await get('photos',id);
            if(!p){failed++;}else if(p.protectOriginal||(p.compressed&&QUALITY[validQuality(p.savedQuality)].rank>=QUALITY[q].rank)){skipped++;}
            else{const o=await get('originals',id);if(!o?.blob){failed++;}else{const result=await preparePhoto(o.blob,q);
                if(result.reason==='compressed'){const updated=compressedMeta(p,result,q);
                    // Both payload and metadata are replaced atomically, with a fresh metadata check.
                    let applied=false;
                    await transact(['photos','originals'],'readwrite',t=>{const ps=t.objectStore('photos'),os=t.objectStore('originals'),r=ps.get(id);r.onsuccess=()=>{const current=r.result;if(!current||current.protectOriginal||current.size!==p.size||current.name!==p.name||current.lastModified!==p.lastModified||current.savedQuality!==p.savedQuality||current.compressed!==p.compressed)return;ps.put({...updated,thumb:current.thumb});os.put({id,blob:result.blob});applied=true;};});
                    if(applied){changed++;saved+=o.blob.size-result.blob.size;}else skipped++;
                }else if(result.reason==='failed')failed++;else skipped++;
            }}
            done++;await nextTurn();
        }
    }catch(e){interrupted=true;throw e;}finally{$('stopCompression').disabled=true;$('batchQuality').disabled=false;const msg=(interrupted?'エラーで圧縮が中断されました。':compressStop?'圧縮を中止しました。':'圧縮処理終了。')+' 処理 '+done+'/'+ids.length+' 枚、変更 '+changed+' 枚、維持 '+skipped+' 枚、失敗 '+failed+' 枚、削減 '+byteText(saved)+'。';$('compressionResult').textContent=msg;say(msg);await storageInfo();}
});
$('persist').onclick=async()=>{try{const yes=await navigator.storage?.persist?.();await notice(yes?'永続化が許可されました。バックアップは引き続き必要です。':'永続化は許可されませんでした。バックアップを続けてください。');storageInfo();}catch(e){fail(e);}};
// JPEG EXIF DateTimeOriginal
async function readExif(file){try{const v=new DataView(await file.slice(0,4*1024*1024).arrayBuffer());if(v.byteLength<4||v.getUint16(0)!==0xffd8)return null;let p=2;while(p+4<=v.byteLength){if(v.getUint8(p++)!==255)return null;while(p<v.byteLength&&v.getUint8(p)===255)p++;const marker=v.getUint8(p++);if(marker===0xda||marker===0xd9)break;if(marker===1||(marker>=0xd0&&marker<=0xd7))continue;const len=v.getUint16(p),start=p+2,end=p+len;if(len<2||end>v.byteLength)break;if(marker===0xe1&&start+14<=end&&v.getUint32(start)===0x45786966&&v.getUint16(start+4)===0){const b=start+6,order=v.getUint16(b),le=order===0x4949,valid=(x,n)=>x>=b&&x+n<=end,u16=x=>v.getUint16(x,le),u32=x=>v.getUint32(x,le);if((!le&&order!==0x4d4d)||u16(b+2)!==42){p=end;continue;}const tag=(a,t)=>{if(!valid(a,2))return -1;const n=u16(a);if(!valid(a+2,n*12))return -1;for(let j=0;j<n;j++){const x=a+2+j*12;if(u16(x)===t)return x;}return -1;};const pointer=tag(b+u32(b+4),0x8769);if(pointer>=0&&u16(pointer+2)===4&&u32(pointer+4)===1){const x=tag(b+u32(pointer+8),0x9003);if(x>=0&&u16(x+2)===2){const n=u32(x+4),a=b+u32(x+8);if(n>=19&&n<=100&&valid(a,n)){let str='';for(let j=0;j<n;j++)str+=String.fromCharCode(v.getUint8(a+j));const m=str.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);if(m){const date=m.slice(1,4).join('-'),time=m.slice(4,7).join(':'),d=el('input');d.type='date';d.value=date;if(d.value===date)return {date,time};}}}}}p=end;}}catch{}return null;}
async function refreshExif(){
    const n=++scan, files=[...pending];exifDate=null;$('applyDate').hidden=true;
    if(!files.length){$('exifStatus').textContent='';return;}
    $('exifStatus').textContent='EXIF読み取り中…';const ds=[];
    for(const f of files){if(n!==scan||page!=='entry')return;ds.push(await cachedExif(f));await nextTurn();}
    if(n!==scan||page!=='entry')return;
    const dates=[...new Set(ds.filter(Boolean).map(x=>x.date))];
    if(dates.length!==1){$('exifStatus').textContent=dates.length?'異なる撮影日が混在しています。日付ごとの登録を推奨します。':'EXIF撮影日を取得できません。手入力してください。';return;}
    exifDate=dates[0];$('exifStatus').textContent='EXIF：'+exifDate+'（'+ds.filter(Boolean).length+'/'+ds.length+'枚）';
    const d=$('recordFields').querySelector('[data-key=date]');if(!d.value&&ds.every(Boolean))d.value=exifDate;else if(d.value!==exifDate)$('applyDate').hidden=false;
}
$('photoInput').onchange=()=>{const files=[...$('photoInput').files];$('photoInput').value='';if(busy||!files.length)return;pending.push(...files);editPhotoPage=Math.floor((kept.length+pending.length-1)/EDIT_PAGE_SIZE);renderEditPhotos();refreshExif();};
$('applyDate').onclick=()=>{if(exifDate)$('recordFields').querySelector('[data-key=date]').value=exifDate;$('applyDate').hidden=true;};
$('useSubject').onclick=async()=>{const q=norm($('subjectLookup').value);if(!q)return;const matches=subjects.filter(s=>norm(title(s)+' ｜ '+s.category+' ｜ '+s.id.slice(0,8))===q||norm(s.name)===q||norm(s.number)===q||norm(title(s))===q);if(matches.length===1)chooseSubject(matches[0]);else await notice(matches.length?'複数候補があります。候補リストから選択してください。':'一致する艦船がありません。');};$('clearSubject').onclick=()=>{$('subjectLookup').value='';chooseSubject(null);};
// Old version import: keep original database untouched and use deterministic IDs.
function legacyDB(){return new Promise((ok,no)=>{const r=indexedDB.open('ShipArchive');r.onupgradeneeded=()=>r.transaction.abort();r.onerror=()=>r.error?.name==='AbortError'?ok(null):no(r.error);r.onsuccess=()=>ok(r.result);});}
function legacySubject(s,id){return {id,name:String(s.name||'不明'),number:String(s.number||''),shipClass:String(s.shipClass||''),category:String(s.category||'その他・不明'),custom:{}};}
function hashKey(s){return encodeURIComponent(s);}
async function importLegacyRows(rows,source='legacy'){const existing=await all('subjects'),keys=new Map(existing.filter(s=>!isUnknown(s)).map(s=>[groupKey(s),s.id]));const rs=new Set((await all('records')).map(r=>r.id));let n=0;for await(const raw of rows){const rid=source+'-r-'+raw.id;if(rs.has(rid))continue;let s=legacySubject(raw,source+'-s-'+raw.id);if(!isUnknown(s)){const key=groupKey(s);if(keys.has(key))s.id=keys.get(key);else keys.set(key,s.id);}const existingS=existing.find(x=>x.id===s.id);if(existingS)s=existingS;const r={id:rid,subjectId:s.id,date:String(raw.date||''),location:String(raw.location||''),notes:String(raw.notes||''),photoIds:[],custom:{}};const ps=[],os=[];for(let i=0;i<(raw.photos||[]).length;i++){let f=raw.photos[i];if(!(f instanceof Blob)){if(typeof f?.data!=='string'||!/^data:[^,]*;base64,/i.test(f.data))throw new Error('旧写真データが不正です');const bin=atob(f.data.split(',')[1]),b=new Uint8Array(bin.length);for(let j=0;j<bin.length;j++)b[j]=bin.charCodeAt(j);f=new File([b],f.name||'photo',{type:f.type||'',lastModified:f.lastModified||0});}const id=rid+'-p-'+i;r.photoIds.push(id);ps.push({id,recordId:rid,name:f.name||'photo',type:f.type,size:f.size,lastModified:f.lastModified||0,thumb:await makeThumb(f)});os.push({id,blob:f});}await transact(['subjects','records','photos','originals'],'readwrite',t=>{t.objectStore('subjects').put(s);t.objectStore('records').put(r);for(const p of ps)t.objectStore('photos').put(p);for(const o of os)t.objectStore('originals').put(o);});if(!existingS)existing.push(s);rs.add(rid);n++;say('旧版データを移行中：'+n+' 件');}return n;}
async function migrate(){if(await get('settings','legacyImported'))return;const old=await legacyDB();if(old){try{if(old.objectStoreNames.contains('ships')){const keys=await req(old.transaction('ships').objectStore('ships').getAllKeys());async function* iter(){for(const k of keys)yield await req(old.transaction('ships').objectStore('ships').get(k));}await importLegacyRows(iter());}}finally{old.close();}}await put('settings',{key:'legacyImported',value:true});}
// CSV (UTF-8 BOM; full photo backup is ZIP)
const csvEscape=v=>'"'+String(v??'').replace(/^[\s]*[=+\-@]|^[\t\r\n]/,m=>"'"+m).replace(/"/g,'""')+'"';
const csvText=rows=>'\uFEFF'+rows.map(r=>r.map(csvEscape).join(',')).join('\r\n');
function recordCSV(rs=records,ss=subjects){const map=new Map(ss.map(s=>[s.id,s]));return csvText([['記録ID','個艦ID',...SF.map(x=>x[1]),...RF.map(x=>x[1]),'写真枚数',...custom('subject',true).map(f=>'艦船:'+f.label),...custom('record',true).map(f=>'撮影:'+f.label)],...rs.map(r=>{const s=map.get(r.subjectId)||{};return [r.id,r.subjectId,...SF.map(x=>s[x[0]]),...RF.map(x=>r[x[0]]),r.photoIds.length,...custom('subject',true).map(f=>s.custom?.[f.id]),...custom('record',true).map(f=>r.custom?.[f.id])];})]);}
function subjectCSV(ss=subjects){return csvText([['個艦ID',...SF.map(x=>x[1]),...custom('subject',true).map(f=>f.label)],...ss.map(s=>[s.id,...SF.map(x=>s[x[0]]),...custom('subject',true).map(f=>s.custom?.[f.id])])]);}
function parseCSV(str){str=str.replace(/^\uFEFF/,'');const rows=[];let row=[],v='',quoted=false;for(let i=0;i<str.length;i++){const c=str[i];if(quoted){if(c==='"'){if(str[i+1]==='"'){v+='"';i++;}else quoted=false;}else v+=c;}else if(c==='"'&&!v)quoted=true;else if(c===','){row.push(v);v='';}else if(c==='\n'){row.push(v);rows.push(row);row=[];v='';}else if(c!=='\r')v+=c;}if(quoted)throw new Error('CSVの引用符が閉じていません');if(row.length||v){row.push(v);rows.push(row);}return rows;}
async function importCSV(file){const [head,...rows]=parseCSV(await file.text());if(!head||!head.includes('艦船名')||!head.includes('撮影日')||!head.includes('撮影場所'))throw new Error('艦船名・撮影日・撮影場所の列が必要です');const ss=new Map(subjects.map(s=>[s.id,s])),keys=new Map(subjects.filter(s=>!isUnknown(s)).map(s=>[groupKey(s),s.id])),rs=new Set(records.map(r=>r.id)),newS=[],newR=[];const cats=new Set(categories);for(const row of rows){if(row.every(x=>!x))continue;const val=(...names)=>{const i=names.map(n=>head.indexOf(n)).find(i=>i>=0);return i===undefined?'':(row[i]||'').replace(/^'(?=[\s]*[=+\-@]|[\t\r\n])/,'');};let s={custom:{}};for(const [k,l] of SF)s[k]=val(l,k==='number'?'艦番号':l);s.category=s.category||'その他・不明';cats.add(s.category);const r={custom:{},photoIds:[]};for(const [k,l] of RF)r[k]=val(l,k==='notes'?'備考':l);if(!s.name||!r.date||!r.location)throw new Error('必須項目が空の行があります');const check=el('input');check.type='date';check.value=r.date;if(check.value!==r.date)throw new Error('撮影日は YYYY-MM-DD で入力してください');for(const f of customFields)(f.scope==='subject'?s:r).custom[f.id]=val((f.scope==='subject'?'艦船:':'撮影:')+f.label);r.id=val('記録ID')||uid();if(rs.has(r.id))continue;rs.add(r.id);const sid=val('個艦ID')||(!isUnknown(s)?keys.get(groupKey(s)):null)||uid();if(!ss.has(sid)){s.id=sid;ss.set(sid,s);newS.push(s);if(!isUnknown(s))keys.set(groupKey(s),sid);}r.subjectId=sid;newR.push(r);}if(!await ask(`${newR.length} 件を写真なしで追加します。既存の記録IDはスキップします。`))return;await transact(['subjects','records','settings'],'readwrite',t=>{for(const s of newS)t.objectStore('subjects').put(s);for(const r of newR)t.objectStore('records').put(r);t.objectStore('settings').put({key:'config',categories:[...cats],customFields});});await load();say('CSVから '+newR.length+' 件を追加しました。');}
// Portable ZIP32, stored (no compression). CRC32, no external dependencies.
const encoder=new TextEncoder(),decoder=new TextDecoder(),crcTable=Uint32Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
async function crc32(blob){let c=0xffffffff;const reader=blob.stream().getReader();for(;;){const {done,value}=await reader.read();if(done)break;for(const b of value)c=crcTable[(c^b)&255]^(c>>>8);}return (c^0xffffffff)>>>0;}
function header(size){const b=new Uint8Array(size);return [b,new DataView(b.buffer)];}
const zipLimit=0xffffffff;
async function writeZip(entries,writer){let offset=0;const central=[];for await(const {name,blob} of entries){const n=encoder.encode(name),size=blob.size;if(n.length>65535||size>=zipLimit||offset+30+n.length+size>=zipLimit||central.length/2>=65534)throw new Error('ZIP32の上限です。年別・月別バックアップに分割してください');const crc=await crc32(blob),start=offset;const [h,v]=header(30);v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);v.setUint32(14,crc,true);v.setUint32(18,size,true);v.setUint32(22,size,true);v.setUint16(26,n.length,true);await writer(h);await writer(n);await writer(blob);offset+=30+n.length+size;const [c,d]=header(46);d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);d.setUint16(6,20,true);d.setUint16(8,0x800,true);d.setUint32(16,crc,true);d.setUint32(20,size,true);d.setUint32(24,size,true);d.setUint16(28,n.length,true);d.setUint32(42,start,true);central.push(c,n);}const length=central.reduce((a,b)=>a+b.length,0);if(offset+length+22>=zipLimit)throw new Error('ZIP32の上限です。年別・月別に分割してください');for(const x of central)await writer(x);const [e,v]=header(22);v.setUint32(0,0x06054b50,true);v.setUint16(8,central.length/2,true);v.setUint16(10,central.length/2,true);v.setUint32(12,length,true);v.setUint32(16,offset,true);await writer(e);}
function safeFilename(s){return String(s||'photo').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,160)||'photo';}
async function backup(){const scope=$('backupScope').value,rs=scope==='all'?records:records.filter(r=>r.date?.startsWith(scope+'-')),ids=new Set(rs.map(r=>r.subjectId)),ss=scope==='all'?subjects:subjects.filter(s=>ids.has(s.id));const filename='ShipArchive_'+(scope==='all'?'all':scope)+'_'+today()+'.zip';let handle=null;if(window.showSaveFilePicker){try{handle=await showSaveFilePicker({suggestedName:filename,types:[{description:'ZIP archive',accept:{'application/zip':['.zip']}}]});}catch(e){if(e.name==='AbortError')return;}}await task(async()=>{const metas=[];for(const r of rs)for(const id of r.photoIds){const p=await get('photos',id);if(!p)throw new Error('写真情報が見つかりません：'+id);const {thumb,...m}=p;m.path='photos/'+encodeURIComponent(id)+'_'+safeFilename(m.name);metas.push(m);}if(metas.length+3>=65535||metas.reduce((a,p)=>a+(p.size||0),0)>=zipLimit-1024*1024)throw new Error('ZIP32の容量または件数上限です。年別・月別に分割してください');const manifest={app:'ShipArchivePro',version:1,createdAt:new Date().toISOString(),scope,categories,customFields,subjects:ss,records:rs,photos:metas};async function* entries(){yield {name:'database.json',blob:new Blob([JSON.stringify(manifest)],{type:'application/json'})};yield {name:'records.csv',blob:new Blob([recordCSV(rs,ss)])};yield {name:'subjects.csv',blob:new Blob([subjectCSV(ss)])};for(let i=0;i<metas.length;i++){const p=metas[i],o=await get('originals',p.id);if(!o?.blob)throw new Error('保存写真がありません：'+p.name);say('ZIP出力中 '+(i+1)+' / '+metas.length+' 枚');yield {name:p.path,blob:o.blob};}}let writable=null;try{if(handle){writable=await handle.createWritable();await writeZip(entries(),b=>writable.write(b));await writable.close();}else{if(metas.reduce((a,p)=>a+(p.size||0),0)>512*1024*1024&&!await ask('この端末では一時メモリを使います。大容量のため失敗する場合があります。続けますか？'))return;const parts=[];await writeZip(entries(),b=>{parts.push(b);});download(new Blob(parts,{type:'application/zip'}),filename);}say('ZIPを出力しました。保存先を確認してください。');}catch(e){if(writable)try{await writable.abort();}catch{}throw e;}});}
async function readZip(file){const map=new Map();let p=0;while(p+4<=file.size){const sig=new DataView(await file.slice(p,p+4).arrayBuffer()).getUint32(0,true);if(sig===0x02014b50||sig===0x06054b50)return map;if(sig!==0x04034b50||p+30>file.size)throw new Error('ZIPが破損しています');const v=new DataView(await file.slice(p,p+30).arrayBuffer()),flags=v.getUint16(6,true),method=v.getUint16(8,true),crc=v.getUint32(14,true),size=v.getUint32(18,true),plain=v.getUint32(22,true),nl=v.getUint16(26,true),xl=v.getUint16(28,true);if(method!==0||(flags&9)||size!==plain)throw new Error('このアプリで出力した未圧縮ZIPのみ復元できます');const name=decoder.decode(await file.slice(p+30,p+30+nl).arrayBuffer()),start=p+30+nl+xl,end=start+size;if(end>file.size||map.has(name))throw new Error('ZIPが破損しています');map.set(name,{blob:file.slice(start,end),crc});p=end;}throw new Error('ZIPの終端がありません');}
function validateManifest(m){if(m?.app!=='ShipArchivePro'||m.version!==1||!Array.isArray(m.subjects)||!Array.isArray(m.records)||!Array.isArray(m.photos)||!Array.isArray(m.categories)||!Array.isArray(m.customFields))throw new Error('対応するバックアップ形式ではありません');const unique=xs=>{const ids=new Set();for(const x of xs){if(typeof x?.id!=='string'||!x.id||ids.has(x.id))throw new Error('IDが不正です');ids.add(x.id);}return ids;};const ss=unique(m.subjects),rs=unique(m.records),ps=unique(m.photos);if(!m.categories.every(x=>typeof x==='string'&&x)||!m.customFields.every(f=>f&&typeof f.id==='string'&&typeof f.label==='string'&&['subject','record'].includes(f.scope)&&['text','number','date'].includes(f.type)))throw new Error('設定が不正です');const pmap=new Map(m.photos.map(p=>[p.id,p]));const linked=new Set();for(const s of m.subjects)if(typeof s.name!=='string'||typeof s.category!=='string')throw new Error('艦船情報が不正です');for(const r of m.records){if(!ss.has(r.subjectId)||!Array.isArray(r.photoIds)||typeof r.date!=='string'||typeof r.location!=='string')throw new Error('撮影記録が不正です');for(const id of r.photoIds){if(!ps.has(id)||pmap.get(id).recordId!==r.id||linked.has(id))throw new Error('写真の関連付けが不正です');linked.add(id);}}if(linked.size!==ps.size||m.photos.some(p=>!rs.has(p.recordId)||typeof p.path!=='string'||typeof p.name!=='string'))throw new Error('写真情報が不正です');}
async function restoreZip(file){const zip=await readZip(file),dbFile=zip.get('database.json');if(!dbFile||await crc32(dbFile.blob)!==dbFile.crc)throw new Error('データベースが破損しています');const m=JSON.parse(await dbFile.blob.text());validateManifest(m);if(!await ask(`${m.records.length} 件、写真 ${m.photos.length} 枚を復元します。`))return;const replace=m.scope==='all'&&await ask('復元方法を選択してください。追加の場合、同じ記録IDはスキップします。',{okText:'完全に置き換える',cancelText:'追加する',danger:true});if(replace===null)return;if(replace&&!await ask('現在のデータは削除されます。事前バックアップ済みですか？',{okText:'置き換える',danger:true}))return;const existingS=new Set(subjects.map(s=>s.id)),existingR=new Set(records.map(r=>r.id)),existingP=new Set(records.flatMap(r=>r.photoIds));const rs=m.records.filter(r=>replace||!existingR.has(r.id)),rids=new Set(rs.map(r=>r.id)),ss=m.subjects.filter(s=>replace||!existingS.has(s.id)),ps=[],os=[];for(const p of m.photos.filter(x=>rids.has(x.recordId))){if(!replace&&existingP.has(p.id))throw new Error('写真IDが既存データと衝突しています');const f=zip.get(p.path);if(!f||f.blob.size!==p.size||await crc32(f.blob)!==f.crc)throw new Error('写真が破損しています：'+p.name);const blob=f.blob.slice(0,f.blob.size,p.type||'');ps.push({...p,thumb:await makeThumb(blob)});os.push({id:p.id,blob});say('復元を検証中 '+ps.length+' / '+m.photos.length+' 枚');}const cats=[...new Set([...(replace?[]:categories),...m.categories,...m.subjects.map(s=>s.category)])];const fields=replace?m.customFields:[...new Map([...m.customFields,...customFields].map(f=>[f.id,f])).values()];await transact(stores,'readwrite',t=>{if(replace)for(const name of ['subjects','records','photos','originals'])t.objectStore(name).clear();for(const s of ss)t.objectStore('subjects').put(s);for(const r of rs)t.objectStore('records').put(r);for(const p of ps)t.objectStore('photos').put(p);for(const o of os)t.objectStore('originals').put(o);t.objectStore('settings').put({key:'config',categories:cats.length?cats:defaults,customFields:fields});});await load();say('復元完了：'+rs.length+' 件を取り込みました。');}
async function restoreFile(file){if(file.name.toLowerCase().endsWith('.zip'))return restoreZip(file);const m=JSON.parse(await file.text());if(m?.app!=='ShipArchive'||m.version!==1||!Array.isArray(m.records)||!m.records.every(r=>r&&Number.isSafeInteger(r.id)&&Array.isArray(r.photos)))throw new Error('旧版JSONの形式が不正です');if(!await ask('旧版のJSONを追加します。同じ旧記録IDはスキップされます。'))return;const n=await importLegacyRows(m.records);await load();say('旧JSONを '+n+' 件取り込みました。');}
$('backup').onclick=()=>backup().catch(fail);$('restore').onclick=()=>$('restoreFile').click();$('restoreFile').onchange=e=>{const f=e.target.files[0];e.target.value='';if(f)task(()=>restoreFile(f));};$('csv').onclick=()=>download(new Blob([recordCSV()],{type:'text/csv;charset=utf-8'}),'ShipArchive_records_'+today()+'.csv');$('subjectCsv').onclick=()=>download(new Blob([subjectCSV()],{type:'text/csv;charset=utf-8'}),'ShipArchive_vessels_'+today()+'.csv');$('importCsv').onclick=()=>$('csvFile').click();$('csvFile').onchange=e=>{const f=e.target.files[0];e.target.value='';if(f)task(()=>importCSV(f));};
for(const b of document.querySelectorAll('nav button'))b.onclick=()=>{if(b.dataset.page!==page)show(b.dataset.page).catch(fail);else clearStatus();};for(const id of ['search','filterCategory','filterShipType','filterLocation','filterFrom','filterTo','sort'])$(id).addEventListener(id==='search'?'input':'change',()=>{galleryPage=0;renderGallery();});for(const id of ['vesselSearch','vesselCategory','vesselShipType','vesselSort'])$(id).addEventListener(id==='vesselSearch'?'input':'change',()=>{vesselPage=0;renderVessels();});$('entryForm').onsubmit=saveEntry;$('cancelEntry').onclick=async()=>{if(await ask('入力を破棄しますか？')){pending=[];editingRecord=null;clearEntryPreview();await show('gallery');}};$('newVessel').onclick=()=>editVessel(null);$('closeDetail').onclick=()=>$('detail').close();$('detail').addEventListener('close',()=>{revoke('detail');$('detailBody').replaceChildren();if($('status').classList.contains('error'))clearStatus();});$('closeVessel').onclick=()=>$('vesselDialog').close();
$('theme').onclick=()=>{const theme=document.documentElement.dataset.theme==='dark'?'light':'dark';document.documentElement.dataset.theme=theme;try{localStorage.setItem('ship-theme',theme);}catch{}};try{document.documentElement.dataset.theme=localStorage.getItem('ship-theme')||(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light');}catch{}
async function init(){document.querySelectorAll('nav button').forEach(b=>b.disabled=true);db=await openDB();await migrate();await load();document.querySelectorAll('nav button').forEach(b=>b.disabled=false);say('準備完了。写真とデータはこの端末内に保存されます。');if('serviceWorker'in navigator){try{await navigator.serviceWorker.register('./sw.js');$('pwaStatus').textContent='オフライン用サービスワーカーを登録しました。初回読み込み後にオフラインで動作確認してください。';}catch(e){$('pwaStatus').textContent='オフライン設定に失敗：'+e.message;}}else $('pwaStatus').textContent='HTTPSまたはlocalhostで開いてください。';}
$('galleryMode').addEventListener('change',()=>{galleryMode=$('galleryMode').value;try{localStorage.setItem('ship-gallery-mode',galleryMode);}catch{}galleryPage=0;renderGallery();});
init().catch(fail);
