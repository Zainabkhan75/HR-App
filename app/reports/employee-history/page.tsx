import {redirect} from 'next/navigation'
import {serverSupabase} from '../../../lib/server'

export const dynamic = 'force-dynamic'
type Version = {domain:string; version_id:number; effective_on:string; recorded_at:string; values_at_date:Record<string,string|number|null>}
type Params = {employee?:string; from?:string; to?:string; view?:string}
const dateBefore = (day:string) => new Date(Date.parse(day+'T00:00:00Z')-86400000).toISOString().slice(0,10)
function validDate(day:string){
  const parsed=Date.parse(day+'T00:00:00Z')
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0,10)===day
}
type Source = {source:string; period_from:string; period_to:string; details:Record<string,string|null>}
const currency=new Intl.NumberFormat('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2})
function pkr(raw:string|number|null|undefined){
  if(raw==null || String(raw).trim()==='')return 'Not recorded'
  const numeric=Number(String(raw).replaceAll(',','').trim())
  if(!Number.isFinite(numeric))return 'Amount unavailable'
  const amount='PKR '+currency.format(Math.abs(numeric))
  return numeric<0?'('+amount+')':amount
}
type Entry = {from:string; to:string|null; field:string; before:string; value:string; basis:string; recordedAt?:string; change?:boolean}
function EmployeeTimeline({versions,sources,from,to,changes}:{versions:Version[];sources:Source[];from:string;to:string;changes:boolean}){
  const rows:Entry[]=[]
  for(const domain of ['Organisation','Salary']){
    const last=new Map<string,Entry>()
    const records=versions.filter(v=>v.domain===domain)
    for(const [index,version] of records.entries()){
      const fields=new Set([...last.keys(),...Object.keys(version.values_at_date)])
      for(const field of fields){
        if(field.endsWith(' ID') || field.endsWith(' IDs'))continue
        const previous=last.get(field)
        const raw=version.values_at_date[field]
        const value=raw==null?'—':domain==='Salary'?pkr(raw):String(raw)
        if(previous?.value===value || (!previous && value==='—'))continue
        if(previous)previous.to=previous.from===version.effective_on?version.effective_on:dateBefore(version.effective_on)
        const entry={from:version.effective_on,to:null,field,before:previous?.value??'—',value,basis:index===0?domain+' at start of tracking':domain+' change',change:index>0,recordedAt:version.recorded_at}
        last.set(field,entry)
        rows.push(entry)
      }
    }
  }
  for(const observation of sources){
    for(const [field,value] of Object.entries(observation.details)){
      rows.push({from:observation.period_from,to:observation.period_to,field:field.replaceAll('_',' ').replace(/ rs$/,' (PKR)'),before:'—',value:observation.source==='Monthly payroll (PKR)'?pkr(value):String(value??'—'),basis:observation.source==='Organisation snapshot'?'Archived organisation record':observation.source})
    }
  }
  const visible=rows.filter(r=>changes ? r.change && r.from>=from && r.from<=to : r.from<=to && (!r.to || r.to>=from)).sort((a,b)=>a.from.localeCompare(b.from)||a.field.localeCompare(b.field))
  return <section><h3>Employment timeline</h3><p>{changes?'Confirmed changes are listed by effective date.':'Payroll dates show the month covered. The exact date of a salary change requires a dated salary record. An archived organisation record shows the assignment on one day. Tracking starts with the first assignment saved in Employee History.'}</p>{visible.length?<table><thead><tr>{['From','Through','Record','Field','Previous value','Recorded value',...(changes?['Recorded on (PKT)']:[])].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>{visible.map((r,i)=><tr key={i}><td>{r.from}</td><td>{r.to??'Open'}</td><td>{r.basis}</td><td>{r.field}</td><td>{r.before}</td><td>{r.value}</td>{changes&&<td>{r.recordedAt&&new Date(r.recordedAt).toLocaleString('en-GB',{timeZone:'Asia/Karachi'})}</td>}</tr>)}</tbody></table>:<p>{changes?'No confirmed effective-dated changes are recorded for this period.':'No dated payroll or organisation records cover this period.'}</p>}</section>
}
export default async function Page({searchParams}:{searchParams:Promise<Params>}){
  const db=await serverSupabase()
  const {data:{user}}=await db.auth.getUser()
  if(!user)redirect('/login?next=/reports/employee-history')
  const {data:admin}=await db.rpc('is_hr_admin')
  if(admin!==true)return <main className="shell"><h1>HR administrator access required</h1></main>
  const q=await searchParams
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
  const from=q.from||'2026-12-01',to=q.to||today,changes=q.view==='changes'
  const {data:employees,error}=await db.from('employees').select('id,employee_no,full_name,employment_state').order('employee_no')
  const selected=employees?.find(e=>e.id===q.employee)
  let problem=error?'Employee list unavailable.':!validDate(from)||!validDate(to)||from>to?'Choose a valid date range.':q.employee&&!selected?'Choose an employee from the list.':''
  let sources:Source[]=[]
  const versions:Version[]=[]
  if(selected && !problem){
    const evidence=await db.rpc('employee_history_sources',{target:selected.id})
    if(evidence.error)problem='Historical payroll and organisation records could not be loaded.'
    else sources=evidence.data??[]
    for(let offset=0;;offset+=500){
      const result=await db.rpc('employee_history_rows',{target:selected.id}).order('domain').order('effective_on').order('version_id').range(offset,offset+499)
      if(result.error){problem='Employee history could not be loaded.';break}
      versions.push(...result.data)
      if(result.data.length<500)break
    }
  }
  return <main className="shell"><a href="/reports">Back to reports</a><h1>Employee history</h1><form method="get"><label>Employee <select name="employee" required defaultValue={selected?.id||''}><option value="">Select employee</option>{employees?.map(e=><option key={e.id} value={e.id}>{e.employee_no} · {e.full_name}{e.employment_state==='inactive'?' (Inactive)':''}</option>)}</select></label> <label>From <input type="date" required name="from" defaultValue={from}/></label> <label>Through <input type="date" required name="to" defaultValue={to}/></label> <label>View <select name="view" defaultValue={changes?'changes':'period'}><option value="period">Effective during period</option><option value="changes">Changes during period</option></select></label> <button>Run report</button></form>
  {problem?<p role="alert">{problem}</p>:selected && <><h2>{selected.employee_no} · {selected.full_name}{selected.employment_state==='inactive'?' (Currently inactive)':''}</h2><EmployeeTimeline versions={versions} sources={sources} from={from} to={to} changes={changes}/></>}</main>
}
