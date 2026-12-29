import {serverSupabase} from './server'
import {buildOrganisationReport} from './organisation-report'
import {buildReports} from './admin-reports'
import {buildEmployeeDataSheet} from './employee-data-sheet'
import {serviceDb} from './bulk-upload-server'
import type {ReportSources} from './admin-reports'
export async function adminReports(){
 const db=await serverSupabase(),{data:{user}}=await db.auth.getUser()
 if(!user)return{status:401 as const}
 const {data:role,error:roleError}=await db.from('user_roles').select('role').eq('user_id',user.id).in('role',['hr_admin','hr_admin_limited']).maybeSingle()
 if(roleError||!role)return{status:403 as const}
 const read=async(table:string,key:string,columns:string)=>{const rows:Record<string,unknown>[]=[];for(let from=0;;from+=1000){const {data,error}=await db.from(table).select(columns).order(key).range(from,from+999);if(error)throw Error('Report data unavailable');for(const item of data??[]){if(item&&typeof item==='object'&&!Array.isArray(item))rows.push(item as unknown as Record<string,unknown>)}if(!data||data.length<1000)return rows}}
 const readReporting=async()=>{const rows:Record<string,unknown>[]=[];for(let from=0;;from+=1000){const {data,error}=await db.rpc('hr_reporting_directory').order('employee_id').range(from,from+999);if(error)throw Error('Reporting data unavailable');rows.push(...data);if(data.length<1000)return rows}}
 const readMonthly=async()=>{
  const admin=serviceDb()
  const rows:Record<string,unknown>[]=[]
  for(let from=0;;from+=1000){
   const {data,error}=await admin.from('monthly_payroll').select('employee_id,payroll_month,fields')
    .order('employee_id').order('payroll_month').range(from,from+999)
   if(error)throw Error('Monthly payslips unavailable')
   rows.push(...data)
   if(data.length<1000)return rows
  }
 }
 try{const [employees,details,accounts,families,positions,subDepartments,departments,designations,reporting,monthly]=await Promise.all([read('employees','employee_no','id,employee_no,full_name,designation,department,location,employment_state,leaving_date,record_status,source_note,position_id,department_id'),read('employee_details','employee_id','employee_id,profile,payroll_sep_2026'),read('employee_accounts','employee_id','employee_id,username,is_active,must_change_password'),read('employee_family_details','employee_id','employee_id,spouse,children'),read('position_records','id','id,position_code,position_title,department_id,designation_id,reports_to_position_id,is_reporting_root,archived_at'),read('departments','id','id,name,parent_department_id'),read('organisation_departments','id','id,name'),read('designations','id','id,title'),readReporting(),readMonthly()]);const managers=new Map(reporting.map(row=>[row.employee_id,row.manager_name]));const sources:ReportSources={employees:employees.map(employee=>({...employee,reporting_manager:managers.get(employee.id)})),details,accounts,families,monthly};return{status:200 as const,data:{...buildReports(sources),employeeDataSheet:buildEmployeeDataSheet({employees,details,positions,subDepartments,departments}),organisation:buildOrganisationReport({employees,positions,subDepartments,departments,designations})},generatedAt:new Date().toISOString()}}
 catch{return{status:503 as const}}
}
