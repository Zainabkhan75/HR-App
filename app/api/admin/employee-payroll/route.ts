import {NextResponse} from 'next/server'
import {uploadContext,serviceDb} from '../../../../lib/bulk-upload-server'
import {sameOriginRequest} from '../../../../lib/signin-server'
import {validPayrollMonth} from '../../../../lib/payroll-periods'
import {fieldKey,payrollFields,payrollProfileFields} from '../../../employees/field-config'
import {isMoneyField,moneyInputValue} from '../../../../lib/money'

const editable=new Set(payrollFields.filter(label=>!payrollProfileFields.has(label)&&label!=='New Card #').map(fieldKey))
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store'}})

export async function GET(request:Request){
 const ctx=await uploadContext()
 if(ctx.status!==200)return reply({error:'HR administrator access required'},ctx.status)
 const url=new URL(request.url),id=url.searchParams.get('employee')??'',month=url.searchParams.get('month')
 if(!uuid.test(id)||(month!==null&&!validPayrollMonth(month)))return reply({error:'Invalid employee or month'},400)
 try{
  const periods=await ctx.db.rpc('published_payroll_months')
  if(periods.error)throw Error()
  const role=await ctx.db.from('user_roles').select('role').eq('user_id',ctx.user.id).eq('role','hr_admin').maybeSingle()
  if(role.error)throw Error()
  let fields:Record<string,string>|null=null
  if(month){
   const result=await serviceDb().from('monthly_payroll').select('fields')
    .eq('employee_id',id).eq('payroll_month',month).maybeSingle()
   if(result.error)throw Error()
   fields=result.data?.fields??null
  }
  return reply({months:(periods.data??[]).map((p:{payroll_month:string})=>p.payroll_month),fields,canEdit:!!role.data})
 }catch{return reply({error:'Payroll data could not be loaded'},503)}
}

export async function POST(request:Request){
 if(!sameOriginRequest(request))return reply({error:'Request not allowed'},403)
 const ctx=await uploadContext()
 if(ctx.status!==200)return reply({error:'HR administrator access required'},ctx.status)
 const role=await ctx.db.from('user_roles').select('role').eq('user_id',ctx.user.id).eq('role','hr_admin').maybeSingle()
 if(role.error||!role.data)return reply({error:'Full HR administrator access required'},403)
 try{
  const body=await request.json(),{employee,month,changes,previous}=body
  if(typeof employee!=='string'||!uuid.test(employee)||typeof month!=='string'||!validPayrollMonth(month)||
    !changes||typeof changes!=='object'||Array.isArray(changes)||
    (previous!==null&&(!previous||typeof previous!=='object'||Array.isArray(previous))))return reply({error:'Invalid payroll entry'},400)
  const entries=Object.entries(changes)
  if(!entries.length||entries.some(([key,value])=>!editable.has(key)||typeof value!=='string'||value.length>40||
    (value!==''&&!/^-?\d+(?:\.\d{1,2})?$/.test(moneyInputValue(value)))))return reply({error:'Invalid payroll values'},400)
  const admin=serviceDb()
  const current=await admin.from('monthly_payroll').select('fields').eq('employee_id',employee).eq('payroll_month',month).maybeSingle()
  if(current.error)throw Error()
  const fields={...(current.data?.fields??{})}
  for(const [key,value] of entries){
   const normalized=moneyInputValue(value)
   if(normalized==='')delete fields[key]
   else fields[key]=normalized
  }
  if(!Object.keys(fields).length)return reply({error:'Enter at least one payroll value'},400)
  const saved=await admin.rpc('save_employee_payroll_month',{
   p_employee:employee,p_month:month,p_fields:fields,p_previous:previous,p_actor:ctx.user.id
  })
  if(saved.error)return reply({error:'Payroll could not be saved. Reload the month and check for changes.'},409)
  return reply({fields})
 }catch{return reply({error:'Payroll could not be saved'},503)}
}
