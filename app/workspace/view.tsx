'use client'
import {messageParts} from '../../lib/employee-emails'
import SearchableSelect from '../searchable-select'
import {readLeaveDocuments} from '../../lib/leave-attachments'
import DateInput from '../date-input'
import {displayShortDate,isIsoDate} from '../../lib/date-input'
import {useEffect,useRef,useState} from 'react'
import type {FormEvent} from 'react'
import type {EmployeeProfile} from '../../lib/ess-profile'
import {browserDb} from '../../lib/supabase'
import {availableDays,countLeaveDays,employeeLeaveData,leaveTypes,titleCase} from '../../lib/leave'
import {fyLabel,leaveYear,previewHeadOfficeLeave} from '../../lib/head-office-leave'
import type {WorkspaceData,LeaveRequest,LeaveType,ApplicationLeaveType} from '../../lib/leave'
type Section='leave'|'inbox'|'approvals'|'settings'
type Payload=Record<string,unknown>
export default function Workspace({initialData,initialSection,focusedRequest,focusedMessage,onUnreadChange,embedded=false,employee}:{employee?:EmployeeProfile['employee'];embedded?:boolean;initialData:WorkspaceData;initialSection:string;focusedRequest?:string;focusedMessage?:string;onUnreadChange?:(unread:number)=>void}){
 const [data,setData]=useState(initialData),[section,setSection]=useState<Section>(initialSection==='settings'&&!initialData.is_hr?'leave':initialSection as Section)
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[uncertain,setUncertain]=useState(false)
 const lock=useRef(false)
 const [year,setYear]=useState(String(initialData.year))
 useEffect(()=>{
  const target=section==='inbox'&&focusedMessage?'message-'+focusedMessage:
   focusedRequest&&(section==='approvals'||section==='leave')?section+'-request-'+focusedRequest:null
  if(!target)return
  const card=document.getElementById(target)
  card?.focus({preventScroll:true})
  card?.scrollIntoView({block:'center'})
 },[focusedRequest,focusedMessage,section])
 const [form,setForm]=useState({leave_type:'annual' as ApplicationLeaveType,start_date:'',end_date:'',reason:'',hours:undefined as 2|4|undefined})
 const [notes,setNotes]=useState<Record<string,string>>({})
 const [cancellation,setCancellation]=useState<{id:string;reason:string}|null>(null)
 const [policy,setPolicy]=useState(()=>({annual:String(initialData.policy?.annual??10),sick:String(initialData.policy?.sick??10),casual:String(initialData.policy?.casual??10),weekdays_only:initialData.policy?.weekdays_only??true,holidays:initialData.policy?.holidays.map(displayShortDate).join('\n')??''}))
 const [opening,setOpening]=useState({employee_id:'',leave_type:'annual' as LeaveType,entitlement:'10',taken:''})
 const [assignment,setAssignment]=useState({employee_id:''})
 const [holiday,setHoliday]=useState({name:'',from:'',to:'',expected:false})
 const holidays=data.holiday_list??[]
 const unread=data.unread_count??data.inbox.filter(i=>!i.read_at).length
 const embeddedMsgBox=embedded&&initialSection==='inbox'
 useEffect(()=>{onUnreadChange?.(unread)},[onUnreadChange,unread])
 const pending=data.approvals.filter(r=>r.status==='pending').length
 const balance=data.balances.find(b=>b.type===form.leave_type)
 const probationAtLeaveStart=isIsoDate(form.start_date)&&data.confirmation_date
  ?form.start_date<data.confirmation_date:null
 // July–June rules now apply to every applicant; pilot_applicant only decides who sees the application form.
 const pilot=true
 const minDate=data.year+(pilot?'-07-01':'-01-01')
 const maxDate=pilot?(data.year+1)+'-06-30':data.year+'-12-31'
 const partial=pilot&&form.leave_type==='casual'&&form.hours!==undefined
 const lastDate=partial?form.start_date:form.end_date
 const startFiscalYear=isIsoDate(form.start_date)?leaveYear(form.start_date):null
 const endFiscalYear=isIsoDate(lastDate)?leaveYear(lastDate):null
 const crossesFiscalYear=startFiscalYear!==null&&endFiscalYear!==null&&startFiscalYear!==endFiscalYear
 const needsBalance=leaveTypes.some(type=>type===form.leave_type)
 const estimate=data.policy && startFiscalYear===data.year && endFiscalYear===data.year
  ? pilot ? previewHeadOfficeLeave(form.start_date,lastDate,form.leave_type,form.hours??'full-day',data.policy)
   : countLeaveDays(form.start_date,lastDate,data.policy)
  : null
 const employees=data.employees??[]
 const currentOpening=data.openings?.find(o=>o.employee_id===opening.employee_id&&o.leave_type===opening.leave_type)
 const currentManager=data.links?.find(l=>l.member_employee_id===assignment.employee_id)
 function selectOpeningEmployee(employeeId:string){
  openingEmployee(employeeId)
  setAssignment({employee_id:employeeId})
 }
 const canSubmit=!!data.employee_id&&!!data.policy&&!!data.confirmation_date&&!!data.manager?.ready&&(!needsBalance||!!balance?.verified)&&!busy&&!uncertain
 async function refresh(selectedYear=data.year){
  const {data:loaded,error:failure}=await browserDb().rpc(data.msgbox_only?'msgbox_workspace':'leave_workspace',{p_year:selectedYear})
  if(failure||!loaded)throw Error('Could not reload leave and inbox details. Please try Refresh again.')
  const result=embedded&&!embeddedMsgBox?employeeLeaveData(loaded as WorkspaceData):loaded as WorkspaceData
  setData(result);setYear(String(result.year));setUncertain(false)
  return result
 }
 async function run(rpc:'leave_action'|'leave_admin'|'leave_cancel_approved'|'hr_reject_pending_leave',action:string,payload:Payload,success:string,clear?:()=>void){
  if(lock.current||uncertain)return
  lock.current=true;setBusy(true);setError('');setNotice('')
  try{
   const args=(rpc==='leave_cancel_approved'||rpc==='hr_reject_pending_leave')?payload:{p_action:action,p_payload:payload}
   const {data:result,error:failure}=await browserDb().rpc(rpc,args)
   if(failure){
    const expected=['22023','40001','42501','23514','23503','22P02','22007','22008'].includes(failure.code)
    if(!expected)setUncertain(true)
    setError(expected?failure.code==='23503'?'Configure the leave year and employee account first.':failure.code==='23514'?'Check that numbers are whole, non-negative days and opening usage does not exceed entitlement.':failure.code.startsWith('22')&&failure.code!=='22023'?'Check the dates and numeric fields.':failure.message:'Could not confirm the result. Refresh before trying again.')
    return
   }
   if(!result){setUncertain(true);setError('Could not confirm the result. Refresh before trying again.');return}
   clear?.();setNotice(success)
   try{await refresh()}catch(e){setUncertain(true);setError(e instanceof Error?e.message:'Refresh failed.')}
  }catch{setUncertain(true);setError('Connection interrupted. Refresh to check whether your action was saved before trying again.')}
  finally{lock.current=false;setBusy(false)}
 }
 async function reload(selectedYear=data.year,preserveForm=false){
  if(lock.current)return
  lock.current=true;setBusy(true);setError('')
  try{const loaded=await refresh(selectedYear);if(selectedYear!==data.year&&!preserveForm){setForm({leave_type:'annual',start_date:'',end_date:'',reason:'',hours:undefined});setOpening(old=>({...old,taken:''}));setPolicy({annual:String(loaded.policy?.annual??10),sick:String(loaded.policy?.sick??10),casual:String(loaded.policy?.casual??10),weekdays_only:loaded.policy?.weekdays_only??true,holidays:loaded.policy?.holidays.map(displayShortDate).join('\n')??''})}}
  catch(e){setError(e instanceof Error?e.message:'Could not reload.')}
  finally{lock.current=false;setBusy(false)}
 }
 async function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault()
  if(!canSubmit)return
  if(!form.reason.trim()){setError('Enter a reason for your leave request.');return}
  if(estimate===null||estimate===0){setError('Choose dates with at least one chargeable day, within the selected year.');return}
  if(needsBalance&&(!balance||(availableDays(balance)??0)<estimate)){setError('This request exceeds your available balance.');return}
  const element=e.currentTarget
  const fields=new FormData(element)
  let documents
  try { documents=await readLeaveDocuments(fields) } catch (error) {
   setError(error instanceof Error?error.message:'Could not read supporting documents.')
   return
  }
  fields.delete('supporting_documents')
  const application={...Object.fromEntries(fields),declaration:fields.has('declaration'),medical_certificate:fields.has('medical_certificate')}
  await run('leave_action','submit',{...form,end_date:lastDate,application,supporting_documents:documents},'Leave request submitted to your line manager.',()=>{
   element.reset()
   setForm(old=>({...old,start_date:'',end_date:'',reason:'',hours:undefined}))
  })
 }
 function openingEmployee(value:string,type:LeaveType=opening.leave_type){const row=data.openings?.find(o=>o.employee_id===value&&o.leave_type===type);setOpening({employee_id:value,leave_type:type,entitlement:String(row?.entitlement??data.policy?.[type]??10),taken:row?String(row.taken):''})}
 function requests(rows:LeaveRequest[],approvals=false){return rows.length===0?<p>No {approvals?'team requests':'leave applications'} for {fyLabel(data.year)}.</p>:<div className="request-list">{rows.map(r=><article className={'request-card'+(focusedRequest===r.id?' request-focus':'')} key={r.id} id={(approvals?'approvals':'leave')+'-request-'+r.id} tabIndex={-1}>
  <div className="ess-section-heading"><h3>{approvals?r.employee_name:titleCase(r.leave_type)+' leave'}{approvals?<span className="muted"> · {r.employee_no}</span>:null}</h3><span className={'status '+r.status}>{titleCase(r.status)}</span></div>
  <p>{displayShortDate(r.start_date)} to {displayShortDate(r.end_date)} · <strong>{r.days} day{r.days===1?'':'s'}</strong>{approvals?' · '+titleCase(r.leave_type):''}</p>
  <p className="request-text">{r.reason}</p>{r.manager_name?<p className="muted">Line manager: {r.manager_name}</p>:null}
  {approvals&&data.is_leave_partner&&r.status==='pending'&&r.employee_id!==data.employee_id&&<div>
    <label>HR reason<textarea value={notes[r.id]??''} onChange={e=>setNotes(old=>({...old,[r.id]:e.target.value}))}/></label>
    <button type="button" disabled={busy||!notes[r.id]?.trim()} onClick={()=>void run('hr_reject_pending_leave','',{p_request_id:r.id,p_reason:notes[r.id]},'Leave rejected and reason recorded.')}>Reject as HR Partner</button>
  </div>}
  {r.decision_note?<p className="request-text"><strong>Decision note:</strong> {r.decision_note}</p>:null}
  <button type="button" className="secondary" onClick={async()=>{
   const {data:files,error}=await browserDb().rpc('read_leave_documents',{p_request:r.id})
   if(error){setError('Could not load supporting documents.');return}
   if(!files?.length){setNotice('No supporting documents available.');return}
   for(const file of files as {filename:string;media_type:string;content:string}[]){
    const bytes=Uint8Array.from(atob(file.content),c=>c.charCodeAt(0))
    const url=URL.createObjectURL(new Blob([bytes],{type:file.media_type}))
    const link=document.createElement('a')
    link.href=url;link.download=file.filename;link.click()
    setTimeout(()=>URL.revokeObjectURL(url),60000)
   }
  }}>Download supporting documents</button>
  {r.status==='pending'&&approvals&&(r.can_decide??r.manager_employee_id===data.employee_id)?<div>
   <label>Decision note (required to reject)<textarea maxLength={2000} rows={2} value={notes[r.id]??''} disabled={busy} onChange={e=>setNotes(old=>({...old,[r.id]:e.target.value}))}/></label>
   <div className="ess-form-actions"><button disabled={busy||uncertain} onClick={()=>void run('leave_action','decide',{id:r.id,decision:'approved',note:notes[r.id]??''},'Approval recorded.')}>Approve</button><button className="secondary" disabled={busy||uncertain||!notes[r.id]?.trim()} onClick={()=>void run('leave_action','decide',{id:r.id,decision:'rejected',note:notes[r.id]},'Leave request rejected.')}>Reject</button></div>
  </div>:r.status==='pending'&&!approvals?<button className="secondary" disabled={busy||uncertain} onClick={()=>{if(window.confirm('Withdraw this pending leave request?'))void run('leave_action','cancel',{id:r.id},'Leave request withdrawn. Reserved days released.')}}>Withdraw request</button>:null}
  {approvals&&(data.is_hr||data.is_leave_partner)&&r.status==='approved'&&(
   cancellation?.id===r.id?<form onSubmit={e=>{
    e.preventDefault()
    if(!cancellation.reason.trim())return
    void run('leave_cancel_approved','',{p_request_id:r.id,p_reason:cancellation.reason},
     'Approved leave cancelled.',()=>setCancellation(null))
   }}>
    <label>Reason for cancellation<textarea required maxLength={1800} rows={2} value={cancellation.reason} disabled={busy||uncertain}
     onChange={e=>setCancellation({id:r.id,reason:e.target.value})}/></label>
    <p className="muted">This releases the charged days, where applicable, and records the reason for the employee’s My Msgs.</p>
    <div className="ess-form-actions">
     <button type="submit" disabled={busy||uncertain||!cancellation.reason.trim()}>Confirm cancellation</button>
     <button type="button" className="secondary" disabled={busy} onClick={()=>setCancellation(null)}>Keep approved</button>
    </div>
   </form>:<button type="button" className="secondary" disabled={busy||uncertain}
    onClick={()=>setCancellation({id:r.id,reason:''})}>Cancel approved leave</button>
  )}
 </article>)}</div>}
 const content=<div className={embedded&&!embeddedMsgBox?undefined:"work-content"}>

   {(!embedded||section==='leave')&&<div className="workspace-toolbar">{section!=='inbox'&&data.is_hr&&<form onSubmit={e=>{e.preventDefault();const selected=Number(year);if(selected<2020||selected>2100)return;if((form.reason||form.start_date||form.end_date)&&!window.confirm('Change year and clear your unsaved leave application?'))return;void reload(selected)}}><label>Fiscal year starting (July)<input type="number" min={2020} max={2100} required value={year} disabled={busy} onChange={e=>setYear(e.target.value)}/></label><button className="secondary" disabled={busy}>Load year</button></form>}<button className="secondary" disabled={busy} onClick={()=>void reload()}>{busy?'Please wait...':'Refresh'}</button></div>}
   {error?<p role="alert" className="error">{error}</p>:null}{notice?<p role="status" className="notice">{notice}</p>:null}
   {embeddedMsgBox&&<div className="workspace-toolbar"><button type="button" className="secondary" disabled={busy} onClick={()=>void reload()}>{busy?'Please wait...':'Refresh messages'}</button></div>}
   <section hidden={section!=='leave'}><div className="ess-section-heading">
     <h2>My leave · {fyLabel(data.year)}</h2>
    </div>
    {!data.employee_id?<p className="panel">This HR account is not linked to an employee record. Use HR setup to configure leave and Leave overview to monitor requests.</p>:<>
    <p className="muted">The year is selected automatically from your leave start date. Requests must stay within one financial year; for dates spanning 30 June, submit a request for each financial year.</p>
    {!data.policy?<p className="error">HR has not configured this leave year yet.</p>:<p className="muted">{pilot?'July–June':'January–December'} · {data.policy.weekdays_only?'Monday–Friday; weekends excluded':'Calendar days'} · {data.policy.holidays.length} company holiday(s) excluded.</p>}
    {holidays.length>0&&<details className="panel"><summary>Company holidays · {fyLabel(data.year)}</summary><ul>{holidays.map(h=><li key={h.date}>{displayShortDate(h.date)} · {h.name}{h.needs_review?' (expected; date to be confirmed)':''}</li>)}</ul></details>}
    <div className="leave-balances">{data.balances.map(b=><article className="panel" key={b.type}><h3>{titleCase(b.type)}</h3><strong className="balance-number">{b.entitlement??'—'} <small>days entitled</small></strong><dl><div><dt>Taken to date</dt><dd>{b.verified?b.taken:'HR verification needed'}</dd></div><div><dt>Approved, upcoming</dt><dd>{b.approved-Math.max(0,b.taken-(b.opening_taken??0))}</dd></div><div><dt>Pending approval</dt><dd>{b.pending}</dd></div><div><dt>Available leave</dt><dd>{availableDays(b)??'HR verification needed'}</dd></div></dl>{!b.verified?<p className="muted">No historical usage has been assumed. Ask HR to confirm your opening balance.</p>:null}</article>)}</div>
    {data.pilot_applicant!==false&&<div className="panel"><h3>Leave Application Form</h3><p className="muted">Form BND-HR-LVF-001 · Issued under the Head Office Leave Policy (BND-HR-LVP-001) · Rev 0</p><p>Line manager: {data.manager?data.manager.name+(data.manager.designation?' · '+data.manager.designation:''):'Not yet verified by HR'}</p>{!data.manager?.ready?<p className="muted">Set the Line Manager Name in the employee profile and make sure that manager has an active sign-in account.</p>:null}
     <form onSubmit={submit}>
      <h4>A &nbsp; EMPLOYEE DETAILS</h4>
      <div className="family-fields">
       {employee&&<>
        <label>Employee Name<input readOnly value={employee.full_name}/></label>
        <label>Employee ID<input readOnly value={employee.employee_no}/></label>
        <label>Sub-department<input readOnly value={employee.department??''}/></label>
        <label>Designation<input readOnly value={employee.designation??''}/></label>
       </>}
       <label>On Probation?<input readOnly value={probationAtLeaveStart===null?(data.confirmation_date?'Select a valid leave start date':'HR needs to complete probation details'):probationAtLeaveStart?'Yes':'No'}/></label>{data.confirmation_date&&<p className="muted">Based on Date of Confirmation {displayShortDate(data.confirmation_date)} and the leave start date.</p>}{!data.confirmation_date&&<p className="error">HR must record your joining date and probation months before you can submit leave.</p>}
      </div>
      <h4>B &nbsp; LEAVE DETAILS</h4>
      <div className="family-fields"><label>Leave type<select value={form.leave_type} disabled={busy} onChange={e=>setForm(old=>({...old,leave_type:e.target.value as ApplicationLeaveType,hours:undefined}))}>{(pilot?[...leaveTypes,'maternity','unpaid','paternity','marriage','hajj','compensatory']:leaveTypes).map(t=><option key={t} value={t}>{titleCase(t)}</option>)}</select></label><label>Available to request<input readOnly value={balance?availableDays(balance)??'Awaiting HR verification':needsBalance?'Not configured':'No paid balance applies'}/></label>{pilot&&form.leave_type==='casual'&&<label>Duration<select value={form.hours??''} disabled={busy} onChange={e=>setForm(old=>({...old,hours:e.target.value==='2'?2:e.target.value==='4'?4:undefined}))}><option value="">Full day</option><option value="2">Short leave · 2 hours (0.25 day)</option><option value="4">Half day · 4 hours (0.5 day)</option></select></label>}<label>From<DateInput required referenceYear={data.year} min={data.is_hr?minDate:undefined} max={data.is_hr?maxDate:undefined} value={form.start_date} disabled={busy} onChange={value=>{const selectedYear=isIsoDate(value)?leaveYear(value):data.year;setForm(old=>({...old,start_date:value,end_date:''}));if(!data.is_hr&&selectedYear!==data.year){setYear(String(selectedYear));void reload(selectedYear,true)}}}/></label>{!partial&&<label>To<DateInput required referenceYear={data.year} min={/^\d{4}-\d{2}-\d{2}$/.test(form.start_date)?form.start_date:minDate} max={data.is_hr?maxDate:undefined} value={form.end_date} disabled={busy} onChange={value=>setForm(old=>({...old,end_date:value}))}/></label>}{partial&&<label>Short Leave Time<input name="short_leave_time" required maxLength={80} placeholder="e.g. 10:00 – 12:00" disabled={busy}/></label>}
      {form.leave_type==='maternity'&&<label>Date of Childbirth<input type="date" name="childbirth" required disabled={busy}/></label>}
      <label>Contact During Leave<input name="contact" type="tel" required maxLength={80} disabled={busy} placeholder="Phone number"/></label>
      <label>Work Handed Over To<input name="handover" maxLength={150} disabled={busy} placeholder="Name of colleague"/></label>
      </div><label>Reason for Leave<textarea required maxLength={2000} rows={3} value={form.reason} disabled={busy} onChange={e=>setForm(old=>({...old,reason:e.target.value}))}/></label><p aria-live="polite">{estimate===null
      ? crossesFiscalYear?'This request crosses 30 June. Submit one request for each financial year.':form.leave_type==='maternity'?'Select 84 consecutive calendar days.':'Choose dates to preview the leave charge.'
      : estimate===0?'No working days fall within these dates.':(form.leave_type==='maternity'||form.leave_type==='unpaid'?'No. of Calendar Days: ':'No. of Working Days: ')+estimate}</p>
     {needsBalance&&balance&&!balance.verified&&<p className="muted">HR must confirm your opening balance before you can submit this leave type.</p>}<fieldset disabled={busy}>
      <legend>Supporting documents (optional)</legend>
      <label>Attach relevant documents<input type="file" name="supporting_documents" multiple accept=".pdf,.jpg,.jpeg,.png"/></label>
      <p className="muted">Attach up to three PDFs or images, up to 2 MB each.</p>
     </fieldset>
     <fieldset disabled={busy}>
      <legend>EMPLOYEE DECLARATION</legend>
      <label><input type="checkbox" name="declaration" required/> I confirm that the information above is correct and that I have read the Leave Policy. I understand that false information or misuse of leave may lead to disciplinary action.</label>
      <label>Employee Signature<input name="signature" required maxLength={150} placeholder="Type name or sign"/></label>
      <p className="muted">The application and signature date are recorded when you submit.</p>
     </fieldset>
     <button disabled={!canSubmit}>Submit leave application</button></form>
    </div>}<h3>My Leave Requests</h3>{requests(data.requests)}</>}
   </section>
   {(!embedded||embeddedMsgBox)&&<section hidden={section!=='inbox'}><h2>My Msgs</h2><p>All your messages, including leave updates. {unread} unread.</p>{data.inbox.length===0?<div className="panel"><p>Your My Msgs is empty.</p></div>:<div className="request-list">{data.inbox.map(item=><article className={'request-card'+(!item.read_at?' inbox-unread':'')+(focusedMessage===item.id?' request-focus':'')} key={item.id} id={'message-'+item.id} tabIndex={-1}><div className="ess-section-heading"><h3>{item.title}</h3><span className="status">{item.completed_at?'Completed':!item.read_at?'Unread':'Read'}</span></div><p className="request-text">{messageParts(item.body).map(({text,href},i)=>href?<a key={i} href={href} target="_blank" rel="noopener noreferrer" style={{overflowWrap:'anywhere',textDecoration:'underline'}}>{text}</a>:text)}</p><p className="muted">{item.created_at.slice(0,10)} · {item.kind.replaceAll('_',' ')}</p><div className="ess-form-actions">{item.request_id&&(!embeddedMsgBox||item.kind==='leave_request')?<a className="recovery-action" href={'/workspace?section='+(item.kind==='leave_request'?'approvals':'leave')+'&year='+(item.request_year??data.year)+'&request='+item.request_id}>Open request</a>:null}{!item.read_at?<button className="secondary" disabled={busy||uncertain} onClick={()=>void run('leave_action','read',{id:item.id},'Marked as read.')}>Mark as read</button>:null}</div></article>)}</div>}<p className="muted">Showing the latest 200 messages.</p></section>}
   {!embedded&&<><section hidden={section!=='approvals'}><h2>{data.is_hr||data.is_leave_partner?'Leave overview':'Manager approvals'}</h2><p>{data.is_hr?'HR can monitor requests and review exceptions. Approvals follow the applicable policy and reporting route.':'Only requests assigned to you through a verified reporting relationship appear here.'}</p>{requests(data.approvals,true)}</section>
   {data.is_hr?<section hidden={section!=='settings'}><h2>HR setup</h2>
    <div className="panel"><h3>Leave policy · {fyLabel(data.year)}</h3><p>Default entitlements for the fiscal year, 1 July to 30 June. These defaults and the day-counting rule are locked once the year has requests; individual balances can still be corrected below. Public holidays are managed separately in the next panel.</p><form onSubmit={e=>{e.preventDefault();void run('leave_admin','policy',{year:data.year,annual:Number(policy.annual),sick:Number(policy.sick),casual:Number(policy.casual),weekdays_only:policy.weekdays_only},'Leave policy saved.')}}><div className="family-fields">{leaveTypes.map(t=><label key={t}>{titleCase(t)} entitlement<input type="number" required min={0} step={1} value={policy[t]} disabled={busy} onChange={e=>setPolicy(old=>({...old,[t]:e.target.value}))}/></label>)}<label>Count days<select value={policy.weekdays_only?'weekdays':'calendar'} disabled={busy} onChange={e=>setPolicy(old=>({...old,weekdays_only:e.target.value==='weekdays'}))}><option value="weekdays">Monday–Friday only</option><option value="calendar">All calendar days</option></select></label></div><button disabled={busy||uncertain}>Save policy</button></form></div>
    <div className="panel"><h3>Public holidays · {fyLabel(data.year)}</h3><p>Holidays are excluded from working-day leave. Add or delete dates at any time. Leave from today onwards is re-counted automatically and affected employees are told in their My Msgs. If nothing is saved for a fiscal year, the previous year’s dates carry forward on the same day and month and are marked for review.</p>
     {holidays.length===0?<p>No holidays recorded for this fiscal year.</p>:<div className="tablewrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Holiday</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead><tbody>{holidays.map(h=><tr key={h.date}><td>{displayShortDate(h.date)}</td><td>{h.name}</td><td>{h.carried_forward?'Carried forward · review':h.needs_review?'Expected · review':'Confirmed'}</td><td className="actions">{h.needs_review&&<button type="button" className="secondary" disabled={busy||uncertain} onClick={()=>void run('leave_admin','holiday_confirm',{year:data.year,date:h.date},'Holiday confirmed.')}>Confirm</button>} <button type="button" className="secondary" disabled={busy||uncertain} onClick={()=>{if(window.confirm('Delete '+h.name+' on '+displayShortDate(h.date)+'? Leave covering this date will be re-counted.'))void run('leave_admin','holiday_delete',{year:data.year,date:h.date},'Holiday deleted. Affected leave re-counted.')}}>Delete</button></td></tr>)}</tbody></table></div>}
     <form onSubmit={e=>{e.preventDefault();void run('leave_admin','holiday_add',{year:data.year,name:holiday.name,from:holiday.from,to:holiday.to||holiday.from,needs_review:holiday.expected},'Holiday saved. Affected leave re-counted.',()=>setHoliday({name:'',from:'',to:'',expected:false}))}}><div className="family-fields"><label>Holiday name<input required maxLength={80} value={holiday.name} disabled={busy} onChange={e=>setHoliday(old=>({...old,name:e.target.value}))}/></label><label>Date<DateInput required referenceYear={data.year} min={minDate} max={maxDate} value={holiday.from} disabled={busy} onChange={value=>setHoliday(old=>({...old,from:value}))}/></label><label>Last day (only for a holiday of several days)<DateInput referenceYear={data.year} min={/^\d{4}-\d{2}-\d{2}$/.test(holiday.from)?holiday.from:minDate} max={maxDate} value={holiday.to} disabled={busy} onChange={value=>setHoliday(old=>({...old,to:value}))}/></label></div><label><input type="checkbox" checked={holiday.expected} disabled={busy} onChange={e=>setHoliday(old=>({...old,expected:e.target.checked}))}/> Expected date, subject to moon sighting</label><button disabled={busy||uncertain}>Add holiday</button></form></div>
    <div className="panel"><h3>Verify opening balance</h3><p>Enter leave already taken before using this app. Do not include approved requests already listed in the app. Confirm each leave type for each employee; no employee history is created automatically.</p><form onSubmit={e=>{e.preventDefault();void run('leave_admin','opening',{year:data.year,...opening,entitlement:Number(opening.entitlement),taken:Number(opening.taken)},'Opening balance verified.')}}><label>Employee<SearchableSelect required value={opening.employee_id} disabled={busy} onChange={e=>selectOpeningEmployee(e.target.value)}><option value="">Select employee</option>{employees.map(e=><option key={e.id} value={e.id}>{e.employee_no} · {e.name}</option>)}</SearchableSelect></label><div className="family-fields"><label>Leave type<select value={opening.leave_type} disabled={busy} onChange={e=>openingEmployee(opening.employee_id,e.target.value as LeaveType)}>{leaveTypes.map(t=><option key={t} value={t}>{titleCase(t)}</option>)}</select></label><label>Total entitlement<input type="number" min={0} step={1} required disabled={busy} value={opening.entitlement} onChange={e=>setOpening(old=>({...old,entitlement:e.target.value}))}/></label><label>Opening days already taken<input type="number" min={0} step={1} required disabled={busy} value={opening.taken} placeholder="Enter verified usage, including 0" onChange={e=>setOpening(old=>({...old,taken:e.target.value}))}/></label></div>{currentOpening?<p className="muted">Last confirmed: {currentOpening.confirmed_at.slice(0,10)}. Current opening usage: {currentOpening.taken}.</p>:null}<button disabled={busy||uncertain||!data.policy}>Confirm opening balance</button></form></div>
    <div className="panel"><h3>Reporting manager</h3>
     <p>New leave requests use the Line Manager Name in the employee profile. To change it, edit Core Information in the employee directory.</p>
     <label>Employee<SearchableSelect value={assignment.employee_id} onChange={e=>setAssignment({employee_id:e.target.value})}><option value="">Select employee</option>{employees.map(e=><option key={e.id} value={e.id}>{e.employee_no} · {e.name}</option>)}</SearchableSelect></label>
     {assignment.employee_id&&<p>Current: {currentManager?employees.find(e=>e.id===currentManager.manager_employee_id)?.name??'Recorded manager':'No manager assigned'}</p>}
    </div>
   </section>:null}
   {data.is_hr?<section hidden={section!=='inbox'}>
    <div className="panel"><a className="recovery-action" href="/emails">Send Msg</a><h3>Message alerts</h3>
     <ul>{data.email_queue?.map(item=><li key={item.id}>
      {item.subject} · {item.status.replaceAll('_',' ')}
     </li>)}</ul></div>
   </section>:null}</>}
  </div>
 if(embedded)return content
 if(!data.is_hr)return <main className="mobile-shell ess-shell">
  <p><a href="/portal">Back to my employee portal</a></p>
  {!data.msgbox_only&&<nav className="ess-nav" aria-label="Employee workspace">
   <button type="button" onClick={()=>{window.location.href='/portal?section=msgbox'}}>My Msgs{unread>0?' ('+unread+')':''}</button>
   <button type="button" aria-pressed={section==='approvals'} onClick={()=>setSection('approvals')}>Approvals</button>
  </nav>}
  {content}
 </main>
 return <main className="work-shell">
  <header className="work-header"><div><div className="eyebrow">BANDANA / SEIDOHR</div><h1>{section==='inbox'?'My Msgs':'Leave'}</h1></div><a href={data.is_hr?'/employees':'/portal'}>Back to {data.is_hr?'HR directory':'my profile'}</a></header>
  <aside className="work-sidebar">
   <nav aria-label={section==='inbox'?'My Msgs navigation':'Leave navigation'}>
    <a href="/employees">Employee directory</a>
    {section==='inbox'?<a href="/workspace?section=settings">Leave</a>:
     (['leave','approvals','settings'] as const).map(key=><button key={key} type="button" aria-current={section===key?'page':undefined} className={section===key?'selected':''} onClick={()=>setSection(key)}>
      {key==='leave'?'Leave application':key==='approvals'?'Leave overview'+(pending?' ('+pending+')':''):'HR setup'}
     </button>)}
    <a href="/workspace?section=inbox" aria-current={section==='inbox'?'page':undefined}>My Msgs{unread?' ('+unread+')':''}</a>
   </nav>
   {section!=='inbox'&&<p><a href="/leave-report">Leave summary report</a></p>}
  </aside>
  {content}
 </main>
}
