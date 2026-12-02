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
function History({domain,versions,from,to,changes}:{domain:string;versions:Version[];from:string;to:string;changes:boolean}){
  const first=versions[0]?.effective_on
  if(!first)return <p>{domain==='Salary'?'No effective-dated salary terms are recorded. Available monthly amounts appear in the employment timeline.':'No organisation history has been recorded for this employee.'}</p>
  if(first>to)return <p>{domain} history starts on {first}, after the selected period.</p>
  const gaps=from<first && <p>History unavailable from {from} through {dateBefore(first)}.</p>
  if(changes){
    const rows=versions.flatMap((v,i)=>{
      const prev=versions[i-1]
      if(!prev || v.effective_on<from || v.effective_on>to)return []
      const keys=new Set([...Object.keys(prev.values_at_date),...Object.keys(v.values_at_date)])
      return [...keys].filter(k=>prev.values_at_date[k]!==v.values_at_date[k]).map(k=><tr key={v.version_id+'-'+k}><td>{v.effective_on}</td><td>{k}</td><td>{prev.values_at_date[k]??'—'}</td><td>{v.values_at_date[k]??'—'}</td><td>{new Date(v.recorded_at).toLocaleString('en-GB',{timeZone:'Asia/Karachi'})}</td></tr>)
    })
    return <>{gaps}<p>Opening record effective {first}.</p>{rows.length?<table><thead><tr>{['Effective date','Field','Previous','New','Recorded on (PKT)'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{rows}</tbody></table>:<p>No changes recorded within the covered dates.</p>}</>
  }
  // A date-level snapshot uses the final version effective that day.
  const days=[...new Map(versions.map(v=>[v.effective_on,v] as const)).values()]
  return <>{gaps}<table><thead><tr><th>Effective from</th><th>Effective through</th><th>Within selected period</th><th>Recorded values</th></tr></thead><tbody>{days.map((v,i)=>{
    const end=days[i+1] ? dateBefore(days[i+1].effective_on) : null
    if(v.effective_on>to || (end && end<from))return null
    return <tr key={v.version_id}><td>{v.effective_on}</td><td>{end??'Open'}</td><td>{from>v.effective_on?from:v.effective_on} to {end && end<to?end:to}</td><td>{Object.entries(v.values_at_date).map(([k,value])=><div key={k}><strong>{k}</strong> {value??'—'}</div>)}</td></tr>
  })}</tbody></table></>
}
type Source = {source:string; period_from:string; period_to:string; details:Record<string,string>}
type Entry = {from:string; to:string|null; field:string; before:string; value:string; basis:string}
function EmployeeTimeline({versions,sources,from,to}:{versions:Version[];sources:Source[];from:string;to:string}){
  const rows:Entry[]=[]
  for(const domain of ['Organisation','Salary']){
    const last=new Map<string,Entry>()
    for(const version of versions.filter(v=>v.domain===domain)){
      const fields=new Set([...last.keys(),...Object.keys(version.values_at_date)])
      for(const field of fields){
        if(field.endsWith(' ID') || field.endsWith(' IDs'))continue
        const previous=last.get(field)
        const value=String(version.values_at_date[field]??'—')
        if(previous?.value===value || (!previous && value==='—'))continue
        if(previous)previous.to=previous.from===version.effective_on?version.effective_on:dateBefore(version.effective_on)
        const entry={from:version.effective_on,to:null,field,before:previous?.value??'—',value,basis:domain+(previous?' change':' opening record')}
        last.set(field,entry)
        rows.push(entry)
      }
    }
  }
  for(const observation of sources){
    for(const [field,value] of Object.entries(observation.details)){
      rows.push({from:observation.period_from,to:observation.period_to,field:field.replaceAll('_',' ').replace(/ rs$/,' (PKR)'),before:'—',value,basis:observation.source})
    }
  }
  const visible=rows.filter(r=>r.from<=to && (!r.to || r.to>=from)).sort((a,b)=>a.from.localeCompare(b.from)||a.field.localeCompare(b.field))
  return <section><h3>Employment timeline</h3><p>Payroll dates cover the payroll month. A snapshot shows what was recorded on that day. Opening records show when history tracking began.</p>{visible.length?<table><thead><tr>{['From','Through','Record','Field','Previous value','Recorded value'].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>{visible.map((r,i)=><tr key={i}><td>{r.from}</td><td>{r.to??'Open'}</td><td>{r.basis}</td><td>{r.field}</td><td>{r.before}</td><td>{r.value}</td></tr>)}</tbody></table>:<p>No dated payroll or organisation records cover this period.</p>}</section>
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
  {problem?<p role="alert">{problem}</p>:selected && <><h2>{selected.employee_no} · {selected.full_name}{selected.employment_state==='inactive'?' (Currently inactive)':''}</h2><EmployeeTimeline versions={versions} sources={sources} from={from} to={to}/>{['Organisation','Salary'].map(domain=><section key={domain}><h3>{domain}</h3><History domain={domain} versions={versions.filter(v=>v.domain===domain)} from={from} to={to} changes={changes}/></section>)}</>}</main>
}
