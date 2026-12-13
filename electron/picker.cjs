// Isolated-world DOM. Only this window can send actions to its private picker.
const { ipcRenderer } = require('electron')
const send = (action, name) => ipcRenderer.send('picker:action', {action, name})
let mode, selected, rows = [], creating = false
let list, query, filename, notice, accept, locationText, create, cancel, overwrite, confirmReplace
function element(parent, tag, text = '') {
  const el = document.createElement(tag)
  el.textContent = text
  parent.append(el)
  return el
}
function button(parent, text, click) {
  const b = element(parent, 'button', text)
  b.type = 'button'
  b.onclick = click
  return b
}
function setAction() {
  accept.disabled = mode === 'open' && !selected || mode === 'save' && !filename.value.trim()
  overwrite.hidden = true
  notice.textContent = ''
}
function submit() {
  if (accept.disabled) return
  send(mode === 'folder' ? 'folder' : 'accept', mode === 'save' ? filename.value.trim() : selected)
}
function render() {
  selected = ''
  list.replaceChildren()
  const visible = rows.filter(row => (!row.name.startsWith('.') || query.value.startsWith('.')) &&
    row.name.toLowerCase().includes(query.value.toLowerCase()))
  for (const row of visible) {
    const b = button(list, '', () => {
      if (row.folder) return send('enter',row.name)
      selected = row.name
      if (mode === 'save') filename.value = selected
      list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed','false')
      b.setAttribute('aria-pressed','true')
      setAction()
    })
    const shape = element(b,'span')
    shape.className = row.folder ? 'folder' : 'file'
    element(b,'span',row.name)
    if (!row.folder) {
      b.setAttribute('aria-pressed','false')
      b.ondblclick = submit
    }
  }
  if (!visible.length) element(list,'p','没有匹配的项目')
  setAction()
}
function setup(data) {
  mode = data.mode
  const root = document.body
  root.className = String(data.theme)
  element(root,'style',`
    *{box-sizing:border-box}body{--bg:#f8f8f6;--panel:white;--ink:#202624;--muted:#56655e;--accent:#24574c;--on:white;--soft:#e4eee8;--line:#d2d9d5;
      margin:0;padding:24px;display:flex;flex-direction:column;height:100vh;gap:14px;background:var(--bg);color:var(--ink);font:14px/1.55 system-ui}
    .theme-night{--bg:#15191a;--panel:#21272a;--ink:#e8ede9;--muted:#bbc6c0;--accent:#a5cfba;--on:#13221a;--soft:#263c34;--line:#414b48}
    .theme-paper,.theme-warm{--bg:#f8f1e6;--accent:#884228;--soft:#f2e2d4}.theme-plain{--accent:#234561;--soft:#e8f0f6}
    button,input{appearance:none;border-radius:8px;border:1px solid transparent;padding:8px 12px;color:inherit;font:inherit;background:transparent;-webkit-app-region:no-drag}
    button{cursor:pointer}button:hover,button[aria-pressed=true]{background:var(--soft);color:var(--accent)}
    button:disabled{opacity:.45;cursor:not-allowed}input{background:var(--panel);border-color:var(--line);min-width:0}
    :focus-visible{outline:2px solid var(--accent);outline-offset:-2px}header,footer,nav,section{display:flex;align-items:center;gap:8px}
    header{-webkit-app-region:drag}h1{font:600 23px Georgia,'Songti SC',serif;margin:0;flex:1}
    main,article{flex:1;min-height:0;overflow:auto;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:6px;scrollbar-width:thin;scrollbar-color:var(--muted) transparent}
    main button{width:100%;display:flex;gap:12px;align-items:center;text-align:left;overflow-wrap:anywhere}
    .folder,.file{display:inline-block;flex-shrink:0;width:16px;height:13px;border:1.5px solid currentColor;border-radius:3px;color:var(--accent)}
    .folder:before{content:"";display:block;width:8px;height:3px;background:currentColor;transform:translateY(-3px);border-radius:2px}
    .file{width:13px;height:16px;margin-inline:1.5px;color:var(--muted)}
    footer{justify-content:flex-end}footer input,small{flex:1}small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--muted)}
    footer button:last-child,aside button:last-child{background:var(--accent);color:var(--on)}article{white-space:pre-wrap;padding:18px;line-height:1.8}
    aside{background:var(--soft);padding:10px;border-radius:10px}p{margin:0;padding:10px;color:var(--muted)}
    [role=status]{font-size:12px;overflow-wrap:anywhere;max-height:54px;overflow:auto} [role=status]:empty{display:none}
    [hidden]{display:none} @media(prefers-reduced-motion:no-preference){button{transition:background .15s,color .15s}main{animation:enter .18s ease-out}@keyframes enter{from{opacity:.5;transform:translateY(4px)}}}
  `)
  const head = element(root,'header')
  element(head,'h1',data.title || '页边')
  if (mode === 'confirm') {
    element(root,'article',[data.message,data.detail].filter(Boolean).join('\n\n'))
  } else {
    query = element(head,'input')
    query.placeholder = '筛选文件'
    query.setAttribute('aria-label',query.placeholder)
    query.oninput = render
    const nav = element(root,'nav')
    const labels = {home:'个人目录',desktop:'桌面',documents:'文稿',downloads:'下载',volumes:'磁盘'}
    for (const key of data.shortcuts) button(nav,labels[key],() => send('shortcut',key))
    button(nav,'新建文件夹',() => {creating=true;create.hidden=false;create.firstChild.focus()})
    create = element(root,'section')
    create.hidden = true
    const folder = element(create,'input')
    folder.placeholder='文件夹名称'
    folder.setAttribute('aria-label',folder.placeholder)
    const make = () => { if(folder.value.trim()) send('mkdir',folder.value.trim()) }
    folder.onkeydown = e => {if(e.key==='Enter'&&!e.isComposing)make()}
    button(create,'创建',make)
    button(create,'取消',() => {creating=false;create.hidden=true;query.focus()})
    const bar = element(root,'section')
    button(bar,'上一级',() => send('parent'))
    locationText = element(bar,'small')
    list = element(root,'main')
    list.onkeydown = e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const next=e.key==='ArrowDown'?e.target.nextElementSibling:e.target.previousElementSibling
        next?.focus()
      } else if(e.key==='Enter' && e.target.getAttribute('aria-pressed')==='true') { e.preventDefault();submit() }
    }
    query.onkeydown=e=> {if(e.key==='ArrowDown')list.querySelector('button')?.focus()}
    overwrite = element(root,'aside')
    overwrite.hidden = true
    element(overwrite,'span')
    button(overwrite,'保留原文件',()=>{overwrite.hidden=true;filename.focus()})
    confirmReplace=button(overwrite,'确认覆盖',() => send('replace',filename.value.trim()))
  }
  notice = element(root,'div')
  notice.setAttribute('role','status')
  const foot = element(root,'footer')
  if(mode==='save') {
    filename = element(foot,'input')
    filename.setAttribute('aria-label','文件名')
    filename.value=data.filename
    filename.oninput=setAction
    filename.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&overwrite.hidden)submit()}
  } else if(mode==='open') element(foot,'small',data.extensions.join(' · ').toUpperCase())
  if (data.buttons?.length!==1) cancel = button(foot,data.buttons?.[1] || '取消',()=>send('cancel'))
  accept = button(foot,data.buttons?.[0] || ({folder:'选择此文件夹',save:'保存',open:'打开'})[mode],submit)
  accept.disabled=mode!=='confirm'
  ;(filename || query || cancel || accept).focus()
  document.addEventListener('keydown',e=>{
    if(e.isComposing)return
    if(e.key==='Escape') {
      if(creating){creating=false;create.hidden=true;query.focus()}
      else if(overwrite && !overwrite.hidden){overwrite.hidden=true;filename.focus()}
      else send('cancel')
    }
    if(e.key==='Tab') {
      const controls=[...root.querySelectorAll('input,button:not(:disabled)')].filter(el=>el.getClientRects().length)
      if(document.activeElement===controls.at(e.shiftKey?0:-1)){e.preventDefault();controls.at(e.shiftKey?-1:0)?.focus()}
    }
  })
}
ipcRenderer.on('picker:view',(_,data)=>{
  if(data.mode) setup(data)
  if(data.error) notice.textContent=data.error
  if(data.overwrite){
    overwrite.hidden=false
    overwrite.firstChild.textContent=data.overwrite+' 已存在。'
    confirmReplace.focus()
  }
  if(data.rows){
    rows=data.rows
    locationText.textContent=data.directory
    query.value=''
    create.hidden=true
    creating=false
    create.firstChild.value=''
    render()
    if(document.activeElement===document.body)query.focus()
  }
})
