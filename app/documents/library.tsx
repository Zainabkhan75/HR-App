'use client'
import {useCallback,useEffect,useState} from 'react'

type DocumentRow={id:string;title:string;category:string;revision:string;filename:string;updated_at:string;archived:boolean}
export default function DocumentsLibrary({manage=false}:{manage?:boolean}){
 const [rows,setRows]=useState<DocumentRow[]|null>(null)
 const [formVersion,setFormVersion]=useState(0)
 const [editing,setEditing]=useState<DocumentRow|null>(null)
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('')
 const [notice,setNotice]=useState('')
 const [query,setQuery]=useState('')
 const endpoint='/api/documents'+(manage?'?manage=1':'?manage=0')
 const refresh=useCallback(async()=>{
  setError('')
  try{
   const response=await fetch(endpoint,{cache:'no-store'})
   if(!response.ok)throw Error()
   setRows(await response.json())
  }catch{setRows(null);setError('Could not load the library. Refresh or sign in again.')}
 },[endpoint])
 useEffect(()=>{void refresh()},[refresh])
 async function save(form:FormData,previous:DocumentRow|null){
  if(busy)return
  if(previous){
   form.set('id',previous.id)
   form.set('revision',previous.revision)
  }
  setBusy(true)
  setError('')
  setNotice('')
  try{
   const response=await fetch('/api/documents',{method:'POST',body:form})
   if(!response.ok){
    const result=await response.json()
    setError(result.error)
    return
   }
   setNotice(form.has('action')?'Document archived.':'Document published to all active employees.')
   setFormVersion(value=>value+1)
   setEditing(null)
   await refresh()
  }catch{setError('Could not confirm the change. Refresh before retrying.')}
  finally{setBusy(false)}
 }
 const filtered=rows?.filter(row=>[row.title,row.category,row.filename].join(' ').toLowerCase().includes(query.trim().toLowerCase()))??[]
 const current=filtered.filter(row=>!row.archived)
 return <section className="panel">
  {!manage&&<h2>Documents Library</h2>}
  {manage&&rows&&<form key={(editing?.id??'new')+formVersion} onSubmit={event=>{
   event.preventDefault()
   if(window.confirm('Publish this file to all active employees?'))void save(new FormData(event.currentTarget),editing)
  }}>
   <h2>{editing?'Replace '+editing.title:'Publish a document'}</h2>
   <div className="bar">
    <label>Title<input name="title" required maxLength={120} defaultValue={editing?.title}/></label>
    <label>Category<input name="category" list="categories" required maxLength={60} defaultValue={editing?.category}/></label>
    <datalist id="categories">{[...new Set(['Forms','Handbooks','Circulars','Policies',...rows.map(r=>r.category)])].map(c=><option key={c} value={c}/>)}</datalist>
    <label>File (up to 3 MB)<input type="file" name="file" required accept=".pdf,.docx,.xlsx,.pptx,.jpg,.jpeg,.png,.txt,.csv"/></label>
    <button disabled={busy}>{editing?'Publish replacement':'Publish'}</button>
    {editing&&<button className="secondary" type="button" disabled={busy} onClick={()=>setEditing(null)}>Cancel</button>}
   </div>
   <p className="muted">PDF, Word, Excel, PowerPoint, JPG, PNG, TXT or CSV. Only upload files suitable for all active employees.</p>
  </form>}
  {notice&&<p role="status">{notice}</p>}
  {error&&<p role="alert" className="error">{error}</p>}
  {!rows&&!error&&<p>Loading documents…</p>}
  {rows&&<>
   <div className="bar"><label>Search documents<input type="search" placeholder="Title, category or file name" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <button className="secondary" disabled={busy} onClick={refresh}>Refresh</button>
   </div>
   {!current.length&&<p>{query?'No matching documents.':'No documents have been published yet.'}</p>}
   {[...new Set(current.map(d=>d.category))].map(category=><section key={category}>
    <h3>{category}</h3>
    {current.filter(d=>d.category===category).map(d=>{
     const url=endpoint+'&id='+d.id+'&revision='+d.revision
     return <div className="bar" key={d.id} style={{borderTop:'1px solid #dbe3ec',padding:'12px 0',flexWrap:'wrap'}}>
      <div style={{flex:'1 1 240px',overflowWrap:'anywhere'}}><strong>{d.title}</strong>
       <div className="muted">{d.filename} · Updated {new Date(d.updated_at).toLocaleDateString('en-GB',{timeZone:'Asia/Karachi'})}</div>
      </div>
      {/\.pdf$/i.test(d.filename)&&<a target="_blank" rel="noopener" href={url}>View PDF</a>}
      <a href={url+'&download=1'}>Download</a>
      {manage&&<>
       <button className="secondary" disabled={busy||!!editing} onClick={()=>{setEditing(d);setNotice('');window.scrollTo(0,0)}}>Replace</button>
       <button className="secondary" disabled={busy||!!editing} onClick={()=>{
        if(!window.confirm('Archive '+d.title+' and remove employee access?'))return
        const form=new FormData()
        form.set('action','archive')
        void save(form,d)
       }}>Archive</button>
      </>}
     </div>
    })}
   </section>)}
   {manage&&<details><summary>Archived documents</summary>{filtered.filter(d=>d.archived).map(d=><p key={d.id}>{d.category} · {d.title} · {d.filename}</p>)}</details>}
  </>}
 </section>
}
