'use client'
import {useEffect,useState} from 'react'
import {fieldKey,payrollFields,payrollProfileFields} from './field-config'
import {formatMoneyField,isMoneyField} from '../../lib/money'
import {payrollMonthLabel,sortedPayrollMonths,validPayrollMonth} from '../../lib/payroll-periods'

type Fields=Record<string,string>
export default function PayrollPeriodEditor({employee,agreedGross}:{employee:string;agreedGross:string}){
 const [months,setMonths]=useState<string[]|null>(null)
 const [month,setMonth]=useState(''),[newMonth,setNewMonth]=useState('')
 const [original,setOriginal]=useState<Fields|null>(null),[draft,setDraft]=useState<Fields>({})
 const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false)
 const [canEdit,setCanEdit]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('')
 useEffect(()=>{
  let current=true
  setLoading(true);setError('');setMessage('')
  const params=new URLSearchParams({employee})
  if(month)params.set('month',month)
  void (async()=>{
   try{
    const res=await fetch('/api/admin/employee-payroll?'+params,{cache:'no-store'})
    const body=await res.json()
    if(!res.ok)throw Error(body.error??'Payroll unavailable')
    if(!current)return
    const available=sortedPayrollMonths(body.months)
    setMonths(available);setCanEdit(body.canEdit)
    if(!month&&available.length){setMonth(available[0]);return}
    setOriginal(body.fields);setDraft(body.fields??{})
   }catch(e){if(current)setError(e instanceof Error?e.message:'Payroll unavailable')}
   finally{if(current)setLoading(false)}
  })()
  return ()=>{current=false}
 },[employee,month])
 const editable=payrollFields.filter(label=>!payrollProfileFields.has(label)&&label!=='New Card #')
 const changes=Object.fromEntries(editable.map(fieldKey).filter(key=>(draft[key]??'')!==(original?.[key]??'')).map(key=>[key,draft[key]??'']))
 const gross=draft.gross_fixed_salary_rs??draft.agreed_gross_salary_rs??''
 const numeric=(s:string)=>s.replace(/,/g,'').trim()!==''&&Number.isFinite(Number(s.replace(/,/g,'')))?Number(s.replace(/,/g,'')):null
 const a=numeric(agreedGross),b=numeric(gross)
 async function save(){
  if(!window.confirm('Publish these payroll changes to the employee portal for '+payrollMonthLabel(month)+'?'))return
  setSaving(true);setError('');setMessage('')
  try{
   const res=await fetch('/api/admin/employee-payroll',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({employee,month,changes,previous:original})})
   const body=await res.json()
   if(!res.ok)throw Error(body.error??'Payroll could not be saved')
   setOriginal(body.fields);setDraft(body.fields)
   setMonths(old=>sortedPayrollMonths([...(old??[]),month]))
   setMessage('Payroll published.')
  }catch(e){setError(e instanceof Error?e.message:'Payroll could not be saved')}
  finally{setSaving(false)}
 }
 return <section>
  <h3>Salary Slip</h3>
  {error&&<p className="error" role="alert">{error}</p>}
  {message&&<p role="status">{message}</p>}
  <label>Payroll month<select value={month} disabled={loading||saving} onChange={e=>setMonth(e.target.value)}>
   <option value="">Select month</option>
   {sortedPayrollMonths([...(months??[]),...(month?[month]:[])]).map(m=><option key={m} value={m}>{payrollMonthLabel(m)}</option>)}
  </select></label>
  {canEdit&&<div className="bar"><label>New payroll month<input type="month" value={newMonth} onChange={e=>setNewMonth(e.target.value)}/></label>
   <button type="button" className="secondary" disabled={!validPayrollMonth(newMonth+'-01')||saving}
    onClick={()=>{setMonth(newMonth+'-01');setNewMonth('')}}>Select month</button></div>}
  {loading?<p>Loading payroll.</p>:month&&!error&&<>
   {!original&&<p className="notice">No payslip recorded for this employee in this month.</p>}
   <p className="muted" role="status">{payrollMonthLabel(month)} Gross/Fixed Salary {b===null?'is unavailable':
    'PKR '+formatMoneyField('gross_fixed_salary_rs',gross)+(a===null?' (agreed salary missing)':a===b?' (matches agreed salary)':' (differs from agreed salary)')}</p>
   <fieldset><legend>Payroll Details</legend>
    {editable.map(label=>{
     const key=fieldKey(label)
     return <label key={key}>{label}<input value={draft[key]??''} placeholder={isMoneyField(key)?'0.00':'Not recorded'}
      readOnly={!canEdit} disabled={saving} onChange={e=>setDraft(old=>({...old,[key]:e.target.value}))}/></label>
    })}
   </fieldset>
   {canEdit&&<button type="button" disabled={saving||!Object.keys(changes).length} onClick={()=>void save()}>
    {saving?'Publishing.':'Publish payroll changes'}</button>}
  </>}
 </section>
}
