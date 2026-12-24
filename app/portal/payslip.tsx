'use client'
import {useEffect,useState} from 'react'
import {browserDb} from '../../lib/supabase'
import {formatMoneyField,isMoneyField} from '../../lib/money'
import {displayShortDate,isProfileDateField} from '../../lib/date-input'
import {payrollMonthLabel,sortedPayrollMonths} from '../../lib/payroll-periods'
import type {Values} from '../../lib/ess-profile'
import {fieldKey,payrollFields} from '../employees/field-config'

export default function Payslip({identity,agreedGross}:{identity:Values;agreedGross:string|null}){
 const [months,setMonths]=useState<string[]|null>(null)
 const [month,setMonth]=useState('')
 const [slip,setSlip]=useState<{month:string;values:Values|null}|null>(null)
 const [error,setError]=useState('')
 useEffect(()=>{
  let current=true
  void (async()=>{
   const {data,error}=await browserDb().rpc('published_payroll_months')
   if(!current)return
   if(error){setError('Could not load payroll months. Please reopen this tab.');setMonths([]);return}
   const available=sortedPayrollMonths((data??[]).map((row:{payroll_month:string})=>row.payroll_month))
   setMonths(available);setMonth(available[0]??'')
  })()
  return ()=>{current=false}
 },[])
 useEffect(()=>{
  if(!month)return
  let current=true
  void (async()=>{
   const {data,error}=await browserDb().from('monthly_payroll').select('fields')
    .eq('payroll_month',month).maybeSingle()
   if(!current)return
   if(error){setError('Could not load this payslip. Please select the month again.');return}
   setSlip({month,values:(data?.fields as Values|undefined)??null})
  })()
  return ()=>{current=false}
 },[month])
 const loaded=slip?.month===month
 const values=loaded?slip.values:null
 return <section className="panel">
  <div className="ess-section-heading"><h2>My Payslip</h2><span className="ess-readonly">View Only</span></div>
  <p>Agreed monthly gross salary (PKR) <strong>{agreedGross?formatMoneyField('gross_fixed_salary_rs',agreedGross):'Not recorded'}</strong></p>
  {error&&<p className="error" role="alert">{error}</p>}
  {months===null?<p role="status">Loading payroll months.</p>:!months.length&&!error?<p>No payroll months have been published yet.</p>:null}
  {!!months?.length&&<label>Payroll month<select value={month} onChange={event=>{setError('');setSlip(null);setMonth(event.target.value)}}>
   {months.map(period=><option key={period} value={period}>{payrollMonthLabel(period)}</option>)}
  </select></label>}
  {month&&!loaded&&!error&&<p role="status">Loading payslip.</p>}
  {loaded&&!values&&<p className="notice">No payslip was uploaded for you for this month. Monetary fields are displayed as zero.</p>}
  {loaded&&<dl className="profile-grid">{payrollFields.map(field=>{
   const key=fieldKey(field)
   const usesAgreedGross=key==='gross_fixed_salary_rs'&&values!=null&&!values.gross_fixed_salary_rs&&'agreed_gross_salary_rs' in values
   const title=key==='new_card'?'Card/Old ID#':usesAgreedGross?'Gross Salary (Rs.)':field
   const raw=usesAgreedGross?values?.agreed_gross_salary_rs:key in identity?identity[key]:values?.[key]
   const value=raw==null||String(raw).trim()===''?(isMoneyField(key)?'0':''):String(raw)
   return <div className="ess-field" key={key}><dt>{title}</dt><dd>{(isProfileDateField(key)?displayShortDate(value):formatMoneyField(key,value)).trim()||'Not recorded'}</dd></div>
  })}</dl>}
 </section>
}
