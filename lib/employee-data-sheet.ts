import {confirmationDate} from './profile-inputs'
import type {ReportRow,ReportTable} from './admin-reports'

type Row=Record<string,unknown>
type Sources={employees:Row[];details:Row[];positions:Row[];subDepartments:Row[];departments:Row[]}
const text=(value:unknown):string=>value==null?'':String(value)
const object=(value:unknown):Row=>value&&typeof value==='object'&&!Array.isArray(value)?value as Row:{}
export const employeeDataSheetColumns=[
 'Emp ID','Employee Name','Employee Designation','Worker Department','Employment Type',
 'Employee Status','Joining Date','Probation','DOB','Gender','CNIC Number','Permanent Address ',
 'Phone Number','Postal Address','Religion','Father Name','Gross Salary','Fuel Allowance',
 'Total Package','Resign date','Last Working Date','Workplace Location','Position ID','Reports to',
]
export function buildEmployeeDataSheet(source:Sources):ReportTable{
 const details=new Map(source.details.map(d=>[text(d.employee_id),object(d.profile)]))
 const positions=new Map(source.positions.map(p=>[text(p.id),p]))
 const subs=new Map(source.subDepartments.map(d=>[text(d.id),d]))
 const departments=new Map(source.departments.map(d=>[text(d.id),d]))
 const rows:ReportRow[]=source.employees.map(e=>{
  const profile=details.get(text(e.id))??{}
  const p=positions.get(text(e.position_id))
  const sub=subs.get(text(p?.department_id??e.department_id))
  const dept=departments.get(text(sub?.parent_department_id))
  const parent=positions.get(text(p?.reports_to_position_id))
  const probation=text(profile.probation).trim().replace(/\s*months?$/i,'')
  return {
   'Emp ID':text(e.employee_no),
   'Employee Name':text(e.full_name),
   'Employee Designation':text(p?.position_title)||text(e.designation),
   'Worker Department':text(dept?.name),
   'Employment Type':text(profile.employment_type),
   'Employee Status':text(e.employment_state),
   'Joining Date':text(profile.date_of_joining),
   'Probation':confirmationDate(text(profile.date_of_joining),probation),
   'DOB':text(profile.date_of_birth),
   'Gender':text(profile.gender),
   'CNIC Number':text(profile.cnic_passport),
   'Permanent Address ':text(profile.permanent_address),
   'Phone Number':text(profile.mobile)||text(profile.personal_mobile),
   'Postal Address':text(profile.postal_address)||text(profile.personal_address),
   'Religion':text(profile.religion),
   'Father Name':text(profile.father_name),
   'Gross Salary':text(profile.gross_salary_month_pkr),
   'Fuel Allowance':text(profile.fuel_month_pkr),
   'Total Package':text(profile.total_package_month_pkr),
   'Resign date':text(profile.resignation_date)||text(profile.resign_date),
   'Last Working Date':text(e.leaving_date),
   'Workplace Location':text(e.location),
   'Position ID':text(p?.position_code)||text(e.position_id),
   'Reports to':text(parent?.position_code)||text(p?.reports_to_position_id),
  }
 })
 return {columns:[...employeeDataSheetColumns],rows}
}
