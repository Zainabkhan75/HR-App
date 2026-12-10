'use client'
import SearchableSelect from '../searchable-select'
import {useTableSort} from '../sortable-table'
import {useRef,useState} from 'react'
import {EMAIL_FROM,LOGIN_URL,MAX_ATTACHMENT_BYTES,emailPayload} from '../../lib/employee-emails'
import type {Recipient} from '../../lib/employee-emails'

const newEmployeeSubject = 'Welcome to Bandana | Your HR App login'
const newEmployeeMessage = `Dear {{name}},

Welcome to Bandana. Your HR App login is ready.

Employee ID: {{employee_id}}
Sign-in email: {{signin_email}}

To set your password, open https://hr-app-five-psi.vercel.app/forgot-password and enter your sign-in email. Follow the link sent to your inbox. Once signed in, please complete your employee profile.

Regards,
HR Team
Bandana`
type Campaign={id:string;subject:string;body:string;reply_to:string;recipients:Recipient[];status:string;error_message:string|null}
type History={id:string;subject:string;status:string;recipient_count:number;created_at:string;error_message:string|null}
const statusName=(s:string)=>({accepted:'Accepted by Resend',uncertain:'Unconfirmed',failed:'Failed',draft:'Draft',sending:'Sending'}[s]??s)
export default function Emails({recipients,counts,adminEmail,configured,history,invitation,invitationUnavailable}:{recipients:Recipient[];counts:{active:number;withoutLogin:number;withoutEmail:number};adminEmail:string;configured:boolean;history:History[];invitation?:{id:string;employeeNo:string;loginEmail:string};invitationUnavailable?:boolean}){
 const [search,setSearch]=useState(invitation?.employeeNo??''),[sourceFilters,setSourceFilters]=useState<string[]>([])
 const [selected,setSelected]=useState<string[]>(invitation?[invitation.id]:[]),[messageType,setMessageType]=useState(''),[subject,setSubject]=useState(''),[body,setBody]=useState(''),[campaign,setCampaign]=useState<Campaign|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[previewIndex,setPreviewIndex]=useState(0)

 const [attachment,setAttachment]=useState<File|null>(null)
 const attachmentInput=useRef<HTMLInputElement>(null)
 const locked=busy||!!campaign&&['sending','uncertain'].includes(campaign.status)
 const sourceOptions=[...new Set(recipients.map(r=>r.source||r.reason).filter(Boolean))].sort()
 const query=search.trim().toLowerCase(),visibleRecipients=recipients.filter(r=>(!sourceFilters.length||sourceFilters.includes(r.source||r.reason))&&[r.employee_no,r.name,r.department,r.email??''].some(value=>value.toLowerCase().includes(query)))
 const eligibleShown=visibleRecipients.filter(r=>r.email)
 async function prepare(test:boolean){
  setBusy(true);setError('')
  try{
   let file
   if(attachment){
    if(!test&&selected.length!==1)throw Error('Select one recipient when attaching a file')
    const encoded=await new Promise<string>((resolve,reject)=>{
     const reader=new FileReader()
     reader.onload=()=>resolve(String(reader.result).split(',')[1])
     reader.onerror=()=>reject(Error('Could not read the attachment'))
     reader.readAsDataURL(attachment)
    })
    file={filename:attachment.name,content:encoded}
   }
   const response=await fetch('/api/admin/emails',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:test?'test':'preview',employee_ids:selected,subject,body,attachment:file})}),result=await response.json();if(!response.ok)throw Error(result.error??'Preview failed');setCampaign(result.campaign);setPreviewIndex(0)}
  catch(e){setError(e instanceof Error?e.message:'Preview failed')}finally{setBusy(false)}
 }
 async function resume(id:string){setBusy(true);setError('');try{const response=await fetch('/api/admin/emails',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'resume',campaign_id:id})}),result=await response.json();if(!response.ok)throw Error(result.error??'Could not reload preview');setCampaign(result.campaign);setPreviewIndex(0)}catch(e){setError(e instanceof Error?e.message:'Could not reload preview')}finally{setBusy(false)}}
 async function send(){
  if(!campaign)return
  setBusy(true);setError('')
  try{const response=await fetch('/api/admin/emails',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'send',campaign_id:campaign.id})}),result=await response.json();if(!response.ok)throw Error(result.error??'Send could not be confirmed');setCampaign(result.campaign)}
  catch(e){setCampaign(c=>c?{...c,status:'uncertain'}:c);setError(e instanceof Error?e.message:'Send could not be confirmed. Retry this same preview.')}finally{setBusy(false)}
 }
 function change(){setCampaign(null);setError('')}
 function selectMessageType(next:string){
  if(next===messageType)return
  if((subject.trim()||body.trim())&&!window.confirm('Changing the message type will replace the current subject and message. Continue?'))return
  setMessageType(next)
  if(next==='new_employee'){setSubject(newEmployeeSubject);setBody(newEmployeeMessage)}
  else{setSubject('');setBody('')}
 }
 const sample=campaign?emailPayload(campaign)[Math.min(previewIndex,campaign.recipients.length-1)]:null
 const recipientsSort=useTableSort(),historySort=useTableSort()
 if(invitationUnavailable)return <main className="shell"><h1>Invitation unavailable</h1><p>Check the employee’s active login and unique email address.</p><a href="/emails">Back to Send Msg</a></main>
 return <main className="shell"><header><div><div className="eyebrow">SEIDOHR / BANDANA · HR ADMINISTRATION</div><h1>Send Msg</h1><p>Send one message to each employee’s email and My Msgs.</p></div><nav className="head-actions"><a href="/employees">Employee directory</a><a href="/reports">Reports</a><a href="/activity">Activity</a></nav></header>
 <section className="panel"><h2>Sending connection</h2><p>From: <strong>{EMAIL_FROM}</strong><br/>Replies go to: {adminEmail}</p>{configured?<p className="notice">API key configured. Send a test to your own address before emailing employees.</p>:<p className="notice">Sending is waiting for the Resend API key. In Vercel → hr-app → Settings → Environment Variables, add RESEND_API_KEY for Production, then redeploy. Do not paste the key into chat. You can prepare previews now.</p>}<p className="muted">“Accepted by Resend” confirms submission to the email service. It does not confirm delivery to an inbox.</p></section>
 <section className="panel"><h2>1. Choose recipients</h2><p>{counts.active} active employees · {counts.withoutLogin} with email but no login · {counts.withoutEmail} without a usable email</p><p className="muted">Uses a unique work email, or a unique personal email when needed. An active portal account and a unique email address are required.</p>
 <div className="bar"><input type="search" aria-label="Search employees" placeholder="Search by name, employee ID, department or email…" value={search} onChange={e=>setSearch(e.target.value)}/>{search&&<button className="secondary" onClick={()=>setSearch('')}>Clear search</button>}</div>
 <p className="muted" role="status">Showing {visibleRecipients.length} of {recipients.length} employees. {selected.length} selected. Up to 100 per send. Selections stay checked when you search or filter.</p>
 <div className="bar recipient-toolbar"><button className="secondary" disabled={locked||!eligibleShown.length} onClick={()=>{change();setSelected(eligibleShown.slice(0,100).map(r=>r.id))}}>Select all eligible shown</button><details><summary>Source / Reason{sourceFilters.length?' ('+sourceFilters.length+')':''}</summary><fieldset><legend>Show any selected source or reason</legend>{sourceOptions.map(value=><label key={value} style={{flexDirection:'row',alignItems:'center'}}><input type="checkbox" style={{width:'auto',minWidth:0,flex:'none'}} checked={sourceFilters.includes(value)} onChange={event=>{const checked=event.target.checked;setSourceFilters(values=>checked?[...values,value]:values.filter(item=>item!==value))}}/>{value}</label>)}<button type="button" className="secondary" disabled={!sourceFilters.length} onClick={()=>setSourceFilters([])}>Clear filter</button></fieldset></details><button className="secondary" disabled={locked} onClick={()=>{change();setSelected([])}}>Clear selection</button></div>
 <div className="tablewrap" style={{maxHeight:400,overflow:'auto'}}><table><thead><tr><th>Select</th>{recipientsSort.heading('employee_no', 'Employee ID')}{recipientsSort.heading('name', 'Name')}{recipientsSort.heading('department', 'Department')}{recipientsSort.heading('email', 'Email')}{recipientsSort.heading('source', 'Source / reason')}</tr></thead><tbody>{recipientsSort.sortRows(visibleRecipients,(row,column)=>column==='source'?row.source||row.reason:row[column as 'employee_no'|'name'|'department'|'email']).map(r=><tr key={r.id}><td><input type="checkbox" aria-label={'Select '+r.name} disabled={locked||!r.email||!selected.includes(r.id)&&selected.length>=100} checked={selected.includes(r.id)} onChange={e=>{change();setSelected(ids=>e.target.checked?[...ids,r.id]:ids.filter(id=>id!==r.id))}}/></td><td>{r.employee_no}</td><td>{r.name}</td><td>{r.department}</td><td>{r.email??'Excluded'}</td><td>{r.source||r.reason}</td></tr>)}</tbody></table></div>{!visibleRecipients.length&&<p>No employees match your filters.</p>}</section>
 <section className="panel"><h2>2. Write the message</h2><label>Message type<select value={messageType} disabled={locked} onChange={e=>selectMessageType(e.target.value)}><option value="" disabled>Choose a message type</option><option value="new_employee">New employee email</option><option value="custom">Custom</option></select></label><label>Subject<input maxLength={200} value={subject} disabled={locked} onChange={e=>{change();setSubject(e.target.value)}}/></label><label>Message<textarea rows={10} maxLength={20000} value={body} disabled={locked} onChange={e=>{change();setBody(e.target.value)}} style={{width:'100%',font:'inherit',padding:12}}/></label><label>Attachment (optional)<input ref={attachmentInput} type="file" disabled={locked} onChange={event=>{
  change()
  const file=event.target.files?.[0]??null
  if(file&&(file.size===0||file.size>MAX_ATTACHMENT_BYTES)){
   event.target.value=''
   setAttachment(null)
   setError('Choose a non-empty attachment up to 2 MiB')
   return
  }
  setAttachment(file)
 }}/></label>{attachment&&<button type="button" className="secondary" disabled={locked} onClick={()=>{change();setAttachment(null);if(attachmentInput.current)attachmentInput.current.value=""}}>Remove attachment</button>}<p className="muted">One file up to 2 MiB for one recipient. The attachment is included in the email.</p><p className="muted">Optional placeholders: {'{{name}}'}, {'{{employee_id}}'}, {'{{signin_email}}'}, {'{{login_url}}'}. Login URL: {LOGIN_URL}. Keep passwords and reset codes out of the message text.</p><div className="bar"><button disabled={locked||!selected.length} onClick={()=>void prepare(false)}>Preview selected employees</button><button className="secondary" disabled={locked||!adminEmail} onClick={()=>void prepare(true)}>Prepare test to me</button></div></section>
 {error&&<p className="error" role="alert">{error}</p>}
 {campaign&&<section className="panel"><h2>3. Review and send</h2><p role="status"><strong>{statusName(campaign.status)}</strong> · {campaign.recipients.length} recipient{campaign.recipients.length!==1?'s':''}</p>{campaign.error_message&&<p className="error">{campaign.error_message}</p>}<p>Subject: <strong>{campaign.subject}</strong><br/>From: {EMAIL_FROM}<br/>Reply to: {campaign.reply_to}</p>
 <label>Preview recipient<SearchableSelect value={previewIndex} onChange={e=>setPreviewIndex(Number(e.target.value))}>{campaign.recipients.map((r,i)=><option key={r.id} value={i}>{r.employee_no} · {r.name} · {r.email}</option>)}</SearchableSelect></label>
 {campaign.recipients[previewIndex]?.attachmentName&&<p>Attachment: {campaign.recipients[previewIndex].attachmentName}</p>}
 <pre style={{whiteSpace:'pre-wrap',font:'inherit',background:'#f5f7fa',padding:20}}>{sample?.text}</pre>
 {campaign.status==='uncertain'&&<p className="notice">The outcome is unconfirmed. Retry this same preview so Resend can prevent duplicate sending. After 23 hours, check Resend before taking further action.</p>}
 {campaign.status==='accepted'?<p className="notice">{campaign.recipients[0]?.msgbox_message_id?'Email submitted to Resend and copies saved to My Msgs.':'Email submitted to Resend.'}</p>:<button disabled={busy||!configured} onClick={()=>void send()}>{busy?'Sending…':campaign.status==='uncertain'?'Retry this same preview':campaign.recipients[0]?.test?'Send test to '+adminEmail:'Send Msg to '+campaign.recipients.length+' employees'}</button>}
 <p className="muted">Each person receives a separate email. Other employees’ email addresses are not included.</p></section>}
 <section className="panel"><h2>Recent email activity</h2><p className="muted">Latest 20 previews from your admin account. Refresh to update activity.</p><button className="secondary" disabled={locked} onClick={()=>window.location.reload()}>Refresh activity</button><div className="tablewrap"><table><thead><tr>{historySort.heading('subject', 'Subject')}{historySort.heading('recipient_count', 'Recipients')}{historySort.heading('status', 'Status')}{historySort.heading('created_at', 'Created')}{historySort.heading('error_message', 'Message')}</tr></thead><tbody>{historySort.sortRows(history,(row,column)=>column==='status'?statusName(row.status):column==='created_at'?Date.parse(row.created_at):row[column as 'subject'|'recipient_count'|'error_message']).map(h=><tr key={h.id}><td><button className="link" disabled={locked} onClick={()=>void resume(h.id)}>{h.subject}</button></td><td>{h.recipient_count}</td><td>{statusName(h.status)}</td><td>{new Date(h.created_at).toLocaleString()}</td><td>{h.error_message}</td></tr>)}</tbody></table></div></section></main>
}
