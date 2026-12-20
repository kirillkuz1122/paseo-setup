// The whole web file manager is one page: no build step, no external requests.
// Keep this script free of backticks and dollar-brace sequences: it lives inside a template literal.
export const PAGE = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>Файлы</title>
<style>
:root{--bg:#fff;--fg:#1a1a1a;--mut:#6b7280;--line:#e5e7eb;--acc:#2563eb;--row:#f3f4f6;--bad:#dc2626}
@media(prefers-color-scheme:dark){:root{--bg:#111315;--fg:#e8e8e8;--mut:#9aa0a6;--line:#2a2d31;--acc:#6ea8ff;--row:#1b1e21;--bad:#ff6b6b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.4 system-ui,sans-serif;-webkit-text-size-adjust:100%}
header{position:sticky;top:0;background:var(--bg);border-bottom:1px solid var(--line);padding:8px 12px;z-index:5}
.crumbs{display:flex;flex-wrap:wrap;gap:2px 6px;font-size:14px;color:var(--mut);margin-bottom:8px;word-break:break-all}
.crumbs a{color:var(--acc);text-decoration:none;cursor:pointer}
.bar{display:flex;gap:8px;flex-wrap:wrap}
button,.btn{font:inherit;padding:9px 14px;border:1px solid var(--line);border-radius:10px;background:var(--row);color:var(--fg);cursor:pointer}
button.p{background:var(--acc);border-color:var(--acc);color:#fff}button.d{color:var(--bad)}
button:disabled{opacity:.5}
ul{list-style:none;margin:0;padding:0}li{display:flex;align-items:center;gap:10px;padding:12px;border-bottom:1px solid var(--line);cursor:pointer}
li .n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}li .m{font-size:12px;color:var(--mut);white-space:nowrap}
.ic{width:22px;text-align:center}
#sheet{position:fixed;inset:0;background:#0008;display:none;align-items:flex-end;z-index:20}
#sheet .in{background:var(--bg);width:100%;border-radius:16px 16px 0 0;padding:14px;display:grid;gap:8px;max-width:560px;margin:0 auto}
#sheet .t{font-weight:600;word-break:break-all;margin-bottom:4px}
#edit{display:none;position:fixed;inset:0;background:var(--bg);z-index:10;flex-direction:column}
#edit .top{display:flex;gap:8px;align-items:center;padding:8px 12px;border-bottom:1px solid var(--line)}
#edit .top .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
textarea{flex:1;width:100%;border:0;outline:0;resize:none;padding:12px;background:var(--bg);color:var(--fg);font:14px/1.5 ui-monospace,Menlo,Consolas,monospace;white-space:pre;overflow:auto;tab-size:2}
#toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#222;color:#fff;padding:10px 16px;border-radius:10px;display:none;z-index:40;max-width:90vw}
#toast.err{background:var(--bad)}
.empty{padding:32px;text-align:center;color:var(--mut)}
progress{width:100%;height:8px}
</style></head><body>
<header><div class="crumbs" id="crumbs"></div>
<div class="bar">
<button class="p" id="up">⬆ Загрузить</button><button id="nf">＋ Файл</button><button id="nd">＋ Папка</button><button id="rf">⟳</button>
<input type="file" id="pick" multiple hidden></div>
<progress id="prog" max="100" value="0" hidden></progress></header>
<ul id="list"></ul><div class="empty" id="empty" hidden>Пусто</div>
<div id="sheet"><div class="in"><div class="t" id="st"></div><div id="sb" style="display:grid;gap:8px"></div><button id="sc">Отмена</button></div></div>
<div id="edit"><div class="top"><button id="eb">←</button><div class="t" id="et"></div><button id="edl">Скачать</button><button class="p" id="es">Сохранить</button></div><textarea id="ta" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off"></textarea></div>
<div id="toast"></div>
<script>
var $=function(i){return document.getElementById(i)};
var cur="",roots=[],editing=null,H={"x-pf":"1"};
function toast(m,e){var t=$("toast");t.textContent=m;t.className=e?"err":"";t.style.display="block";clearTimeout(toast.t);toast.t=setTimeout(function(){t.style.display="none"},e?5000:2200)}
function api(p,o){o=o||{};o.headers=Object.assign({},H,o.headers||{});return fetch(p,o).then(function(r){return r.json().catch(function(){return{}}).then(function(j){if(!r.ok){var e=new Error(j.error||("HTTP "+r.status));e.status=r.status;throw e}return j})})}
function q(o){return Object.keys(o).map(function(k){return k+"="+encodeURIComponent(o[k])}).join("&")}
function size(n){if(n<1024)return n+" Б";if(n<1048576)return (n/1024).toFixed(1)+" КБ";if(n<1073741824)return (n/1048576).toFixed(1)+" МБ";return (n/1073741824).toFixed(2)+" ГБ"}
function join(a,b){return a.replace(/\\/$/,"")+"/"+b}
function parent(p){var i=p.lastIndexOf("/");return i<=0?"/":p.slice(0,i)}
function root(p){for(var i=0;i<roots.length;i++){if(p===roots[i]||p.indexOf(roots[i]+"/")===0)return roots[i]}return null}
function crumbs(){var c=$("crumbs");c.innerHTML="";var r=root(cur);if(!r){var s=document.createElement("span");s.textContent="Выберите папку";c.appendChild(s);return}
 var parts=cur.slice(r.length).split("/").filter(Boolean),acc=r;
 function add(label,p){var a=document.createElement("a");a.textContent=label;a.onclick=function(){go(p)};c.appendChild(a)}
 add(r.split("/").pop()||"/",r);parts.forEach(function(x){acc=join(acc,x);c.appendChild(document.createTextNode("/"));add(x,acc)})}
function go(p){cur=p;history.replaceState(null,"","#"+encodeURIComponent(p));load()}
function load(){
 if(!cur){showRoots();return}
 api("api/ls?"+q({path:cur})).then(function(d){cur=d.path;crumbs();var l=$("list");l.innerHTML="";
  var es=d.entries.sort(function(a,b){return (b.dir-a.dir)||a.name.localeCompare(b.name)});
  $("empty").hidden=es.length>0;
  var r=root(cur);if(r&&cur!==r){row({name:"..",dir:true,up:true},l)}
  es.forEach(function(e){row(e,l)})}).catch(function(e){toast(e.message,1)})}
function showRoots(){var l=$("list");l.innerHTML="";crumbs();$("empty").hidden=true;
 roots.forEach(function(r){row({name:r,dir:true,full:r},l)})}
function row(e,l){var li=document.createElement("li"),full=e.full||(e.up?parent(cur):join(cur,e.name));
 li.innerHTML='<span class="ic">'+(e.dir?"📁":"📄")+'</span><span class="n"></span><span class="m"></span>';
 li.children[1].textContent=e.name;li.children[2].textContent=e.dir?"":size(e.size);
 li.onclick=function(){if(e.dir)go(full);else sheet(e,full)};l.appendChild(li)}
function sheet(e,full){$("st").textContent=e.name;var b=$("sb");b.innerHTML="";
 function btn(t,f,c){var x=document.createElement("button");x.textContent=t;if(c)x.className=c;x.onclick=function(){hide();f()};b.appendChild(x)}
 btn("⬇ Скачать",function(){dl(full)},"p");btn("✎ Открыть и править",function(){edit(full)});
 btn("Переименовать",function(){var n=prompt("Новое имя",e.name);if(n&&n!==e.name)api("api/rename?"+q({from:full,to:join(parent(full),n)}),{method:"POST"}).then(function(){toast("Готово");load()}).catch(function(x){toast(x.message,1)})});
 btn("Удалить",function(){if(confirm("Удалить "+e.name+"? Файл уйдёт в корзину ~/.paseo/files-trash"))api("api/delete?"+q({path:full}),{method:"POST"}).then(function(){toast("Удалено");load()}).catch(function(x){toast(x.message,1)})},"d");
 $("sheet").style.display="flex"}
function hide(){$("sheet").style.display="none"}
$("sc").onclick=hide;$("sheet").onclick=function(e){if(e.target===this)hide()};
function dl(p){var a=document.createElement("a");a.href="api/dl?"+q({path:p});a.download="";document.body.appendChild(a);a.click();a.remove()}
function edit(p){api("api/read?"+q({path:p})).then(function(d){editing={path:p,mtime:d.mtime};$("et").textContent=p.split("/").pop();$("ta").value=d.text;$("edit").style.display="flex";$("ta").focus()}).catch(function(e){toast(e.message,1)})}
$("eb").onclick=function(){$("edit").style.display="none";editing=null;load()};
$("edl").onclick=function(){if(editing)dl(editing.path)};
function save(force){if(!editing)return;var b=$("es");b.disabled=true;
 api("api/save?"+q({path:editing.path,mtime:editing.mtime,force:force?1:0}),{method:"PUT",body:$("ta").value}).then(function(d){editing.mtime=d.mtime;toast("Сохранено")}).catch(function(e){if(e.status===409&&confirm(e.message+" Перезаписать?"))save(true);else if(e.status!==409)toast(e.message,1)}).then(function(){b.disabled=false})}
$("es").onclick=function(){save(false)};
document.addEventListener("keydown",function(e){if((e.ctrlKey||e.metaKey)&&e.key==="s"&&editing){e.preventDefault();save(false)}});
$("ta").addEventListener("keydown",function(e){if(e.key==="Tab"){e.preventDefault();var t=this,s=t.selectionStart;t.value=t.value.slice(0,s)+"  "+t.value.slice(t.selectionEnd);t.selectionStart=t.selectionEnd=s+2}});
$("rf").onclick=load;
$("nf").onclick=function(){if(!root(cur))return;var n=prompt("Имя файла");if(n)api("api/newfile?"+q({path:join(cur,n)}),{method:"POST"}).then(function(){load();edit(join(cur,n))}).catch(function(e){toast(e.message,1)})};
$("nd").onclick=function(){if(!root(cur))return;var n=prompt("Имя папки");if(n)api("api/mkdir?"+q({path:join(cur,n)}),{method:"POST"}).then(load).catch(function(e){toast(e.message,1)})};
$("up").onclick=function(){if(!root(cur))return toast("Сначала откройте папку",1);$("pick").click()};
function upload(files,i,over){if(i>=files.length){$("prog").hidden=true;toast("Загружено: "+files.length);load();return}
 var f=files[i],x=new XMLHttpRequest();$("prog").hidden=false;$("prog").value=0;
 x.open("POST","api/upload?"+q({dir:cur,name:f.name,overwrite:over?1:0}));x.setRequestHeader("x-pf","1");
 x.upload.onprogress=function(e){if(e.lengthComputable)$("prog").value=e.loaded/e.total*100};
 x.onload=function(){if(x.status===409&&confirm(f.name+" уже есть. Заменить?"))return upload(files,i,true);
  if(x.status>=300){var m="Ошибка";try{m=JSON.parse(x.responseText).error}catch(e){}toast(f.name+": "+m,1);$("prog").hidden=true;return}upload(files,i+1,false)};
 x.onerror=function(){toast("Нет связи",1);$("prog").hidden=true};x.send(f)}
$("pick").onchange=function(){var fs=Array.prototype.slice.call(this.files);this.value="";if(fs.length)upload(fs,0,false)};
api("api/roots").then(function(d){roots=d.roots;var sp=new URLSearchParams(location.search),p=sp.get("path")||decodeURIComponent(location.hash.slice(1));
 if(p&&sp.get("mode")){var dir=parent(p);cur=dir;history.replaceState(null,"","./#"+encodeURIComponent(dir));load();if(sp.get("mode")==="edit")edit(p);else if(sp.get("mode")==="download")dl(p);return}
 cur=p||(roots.length===1?roots[0]:"");load()}).catch(function(e){toast(e.message,1)});
</script></body></html>`;
