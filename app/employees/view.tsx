'use client'
import SearchableSelect from '../searchable-select'
import DateInput from '../date-input'
import FamilyEditor from '../portal/family-editor'
import {confirmationDate,paymentMethods,employmentChoice,isDropdown,qualificationLevels,selectChoices} from '../../lib/profile-inputs'
import type {ProfileOptions} from '../../lib/profile-inputs'
import {employmentFields} from '../../lib/ess-profile'
import {displayShortDate,isIsoDate,isProfileDateField} from '../../lib/date-input'
import {useTableSort} from '../sortable-table'
import {useEffect,useMemo,useRef,useState} from 'react'
import {browserDb} from '../../lib/supabase'
import MoneyInput from '../money-input'
import {formatMoneyField,isMoneyField} from '../../lib/money'
import {emailRecipients} from '../../lib/employee-emails'
import {sections,fieldKey,payrollFields,payrollProfileFields,payrollPeriodLabel} from './field-config'
import {reportingLabel,occupantLabel,type Hierarchy} from '../../lib/ess-profile'
const retailStoreIds=new Set(['ISB-F10','KHI-KYB','LHE-DHA','LHE-DML','LHE-GUL','LHE-PKG'])
type PositionOption={id:number;position_code:string|null;department_id:number;designation_id:number;title:string;location:string|null;reports_to_position_id:number|null;archived_at:string|null}
type DesignationOption={id:number;title:string}
type SubDepartmentOption={id:number;name:string;parent_department_id:string|null}
type OrganisationDepartmentOption={id:string;name:string}
type Employee={position_id:number|null;department_id:number|null;designation_id:number|null;employee_details?:{email:string|null;personal_email:string|null}|null;id:string;employee_no:string;full_name:string;designation:string|null;department:string|null;location:string|null;record_status:string|null;source_note:string|null;leaving_date:string|null;employment_state:'active'|'inactive'}
type DirectoryRow={position:PositionOption;employee?:never}|{position?:never;employee:Employee}
type Detail={payroll_sep_2026:Record<string,string>;profile:Record<string,string>}
const editableFields=['full_name','location','source_note'] as const
type Credentials={employee_no:string;full_name:string;username:string;welcomeStatus:string}
export default function Directory({email,canEditOrgChart=true}:{email:string;canEditOrgChart?:boolean}) {
 const metricDialog=useRef<HTMLDialogElement>(null)
 const [metricIndex,setMetricIndex]=useState(0)
 const [credentials,setCredentials]=useState<Credentials|null>(null),[accounts,setAccounts]=useState<Record<string,string>>({})
 const [rows,setRows]=useState<Employee[]>([]),[q,setQ]=useState(''),[filter,setFilter]=useState('all'),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[check,setCheck]=useState('')
 const [selected,setSelected]=useState<Employee|null>(null),[adding,setAdding]=useState(false),[tab,setTab]=useState('core'),[values,setValues]=useState<Record<string,string>>({}),[detail,setDetail]=useState<Detail>({profile:{},payroll_sep_2026:{}}),[busy,setBusy]=useState(false)
 const [originalProfile,setOriginalProfile]=useState<Detail['profile']>({})
 const [detailsReady,setDetailsReady]=useState(false)
 const [octoberGross,setOctoberGross]=useState<{employeeId:string;amount:string|null;failed:boolean}|null>(null)
 const salaryEmployeeId=selected?.id
 useEffect(()=>{
  if(!salaryEmployeeId||tab!=='salary')return
  let current=true
  setOctoberGross(null)
  void (async()=>{
   try{
    const {data,error}=await browserDb().rpc('employee_history_sources',{target:salaryEmployeeId})
    if(!current)return
    const october=data?.find((row:{source:string;period_from:string})=>row.source==='Monthly payroll (PKR)'&&row.period_from==='2026-10-01')
    setOctoberGross({employeeId:salaryEmployeeId,amount:october?.details?.['Gross Salary']??null,failed:!!error})
   }catch{
    if(current)setOctoberGross({employeeId:salaryEmployeeId,amount:null,failed:true})
   }
  })()
  return ()=>{current=false}
 },[salaryEmployeeId,tab])
 const agreedGross=detail.profile.gross_salary_month_pkr??''
 const october=octoberGross?.employeeId===salaryEmployeeId?octoberGross:null
 const grossAmount=(value:string|null)=>{
  const digits=value?.replace(/,/g,'').trim()
  return digits&&Number.isFinite(Number(digits))?Math.round(Number(digits)*100):null
 }
 const agreedGrossCents=grossAmount(agreedGross)
 const octoberGrossCents=grossAmount(october?.amount??null)
 const [profileOptions,setProfileOptions]=useState<ProfileOptions|null>(null)
 const [designationOptions,setDesignationOptions]=useState<DesignationOption[]>([])
 const [subDepartmentRegister,setSubDepartmentRegister]=useState<SubDepartmentOption[]>([])
 const [organisationDepartmentRegister,setOrganisationDepartmentRegister]=useState<OrganisationDepartmentOption[]>([])
 const [allPositions,setAllPositions]=useState<PositionOption[]>([])
 const [vacancyLoad,setVacancyLoad]=useState<'loading'|'ready'|'error'>('loading')
 const [directoryReady,setDirectoryReady]=useState(false)
 const [positionId,setPositionId]=useState('')
 const [positionSearch,setPositionSearch]=useState('')
 const [departmentFilter,setDepartmentFilter]=useState('')
 const [positionPickerOpen,setPositionPickerOpen]=useState(false)
 const [highlightedPosition,setHighlightedPosition]=useState(0)
 const [positionListReady,setPositionListReady]=useState(false)
 const [action,setAction]=useState<{type:'deactivate'|'reactivate'|'delete';row:Employee}|null>(null),[reason,setReason]=useState(''),[confirm,setConfirm]=useState(''),[leavingDate,setLeavingDate]=useState('')
 const [hierarchy,setHierarchy]=useState(new Map<string,Hierarchy>())
 async function refresh(){setLoading(true);const [directory,lines,subs,orgs]=await Promise.all([browserDb().from('employees').select('id,position_id,department_id,designation_id,employee_no,full_name,designation,department,location,record_status,source_note,employment_state,leaving_date,employee_details(email:profile->>email,personal_email:profile->>personal_email)').order('employee_no',{ascending:true}).limit(2000),browserDb().rpc('hr_reporting_directory').order('employee_id').limit(2000),browserDb().from('departments').select('id,name,parent_department_id').order('id'),browserDb().from('organisation_departments').select('id,name').order('id')]);const {data,error}=directory;setDirectoryReady(!error);setSubDepartmentRegister((subs.data??[]) as SubDepartmentOption[]);setOrganisationDepartmentRegister((orgs.data??[]) as OrganisationDepartmentOption[]);setHierarchy(new Map(((lines.data??[]) as Hierarchy[]).map(line=>[line.employee_id,line])));setRows((data??[]) as unknown as Employee[]);setError(error?.message??lines.error?.message??subs.error?.message??orgs.error?.message??'');setLoading(false)}
 useEffect(()=>{void refresh();void loadDesignations()},[])
 async function refreshAccounts(){const {data}=await browserDb().from('employee_accounts').select('employee_id,username');setAccounts(Object.fromEntries((data??[]).map(a=>[a.employee_id,a.username])))}
 useEffect(()=>{void refreshAccounts()},[rows])
 async function createLogin(employeeId:string){
  setBusy(true);setError('')
  try{
   const submit=async(confirmedEmail?:string)=>{
    const response=await fetch('/api/admin/employees/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({employee_id:employeeId,confirmed_email:confirmedEmail})})
    const result=await response.json()
    if(!response.ok)throw Error(result.error??'Login creation failed')
    return result
   }
   const {proposal}=await submit()
   if(!proposal?.email)throw Error(proposal?.reason??'No sign-in address is available')
   if(!window.confirm('Create login with '+proposal.email+'?\\n'+proposal.reason))return false
   setCredentials(await submit(proposal.email))
   await refreshAccounts()
   return true
  }catch(error){setError(error instanceof Error?error.message:'Login creation failed');return false}
  finally{setBusy(false)}
 }
 function reportingDesignation(row:Employee){return reportingLabel(hierarchy.get(row.id))}
 function subDepartmentName(row:Employee){return subDepartmentRegister.find(item=>item.id===row.department_id)?.name??hierarchy.get(row.id)?.department??''}
 function departmentForSubDepartment(id:number|null){const sub=subDepartmentRegister.find(item=>item.id===id);return organisationDepartmentRegister.find(item=>item.id===sub?.parent_department_id)?.name??''}
 function departmentName(row:Employee){return departmentForSubDepartment(row.department_id)}
 const directorySort=useTableSort('employee_no')
 const assignedPositions=new Set(rows.map(row=>row.position_id))
 const activeOccupants=new Map(rows.filter(row=>row.employment_state==='active').map(row=>[row.position_id,row.full_name]))
 const positions=allPositions.filter(position=>!position.archived_at)
 const positionsById=new Map(allPositions.map(position=>[position.id,position]))
 const directoryDesignation=(position:PositionOption)=>designationOptions.find(option=>option.id===position.designation_id)?.title??''
 const employeeDesignation=(employee:Employee)=>{
  const position=positionsById.get(employee.position_id??-1)
  return position?directoryDesignation(position):employee.designation??''
 }
 const separateLocation=(position:PositionOption)=>position.location&&!position.title.endsWith(' - '+position.location)?position.location:null
 const directoryPosition=(position:PositionOption|undefined)=>position?[position.position_code??'P'+position.id,position.title,separateLocation(position)].filter(Boolean).join(' · '):''
 const vacancies=directoryReady&&vacancyLoad==='ready'?positions.filter(position=>!assignedPositions.has(position.id)):[]
 const directoryRows:DirectoryRow[]=[...rows.map(employee=>({employee})),...vacancies.map(position=>({position}))]
 function vacancyDetails(position:PositionOption){
  const parent=position.reports_to_position_id==null?undefined:positionsById.get(position.reports_to_position_id)
  return {
   code:position.position_code??`P${position.id}`,
   department:departmentForSubDepartment(position.department_id),
   subDepartment:subDepartmentRegister.find(item=>item.id===position.department_id)?.name??'',
   parentTitle:parent?.title??'',
   parentOccupant:parent?activeOccupants.get(parent.id):undefined,
  }
 }
 const search=q.trim().toLowerCase()
 const matches=directoryRows.filter(({employee,position})=>{
  if(employee){
   return (filter==='all'||employee.employment_state===filter)
    &&[employee.employee_no,employee.full_name,employeeDesignation(employee),employee.department,employee.location,directoryPosition(positionsById.get(employee.position_id??-1))].some(value=>(value??'').toLowerCase().includes(search))
  }
  if(filter!=='all'&&filter!=='vacant')return false
  const detail=vacancyDetails(position)
  return [detail.code,position.title,detail.department,detail.subDepartment,position.location].some(value=>(value??'').toLowerCase().includes(search))
 })
 function directorySortValue({employee,position}:DirectoryRow,column:string){
  if(employee){
   if(column==='designation')return employeeDesignation(employee)
   if(column==='position')return directoryPosition(positionsById.get(employee.position_id??-1))
   if(column==='reports_to_designation')return reportingDesignation(employee)
   if(column==='organisation_department')return departmentName(employee)
   if(column==='department')return subDepartmentName(employee)
   return employee[column as Exclude<keyof Employee,'employee_details'>]
  }
  const detail=vacancyDetails(position)
  switch(column){
   case 'designation': return directoryDesignation(position)
   case 'position': return directoryPosition(position)
   case 'organisation_department': return detail.department
   case 'department': return detail.subDepartment
   case 'reports_to_designation': return detail.parentTitle
   case 'employment_state': return 'vacant'
   default: return null
  }
 }
 const activeRows=rows.filter(row=>row.employment_state==='active')
 const noEmailIds=useMemo(()=>new Set(rows.filter(row=>{
  const profile=row.employee_details
  const hasValidEmail=(value:string|null|undefined)=>!!value?.trim()&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
  return !hasValidEmail(profile?.email)&&!hasValidEmail(profile?.personal_email)
 }).map(row=>row.id)),[rows])
 const exceptionMetrics=[
  {title:'Missing sub-department (active)',rows:activeRows.filter(row=>!row.department?.trim())},
  {title:'Missing reporting line (active)',rows:activeRows.filter(row=>['parent_unassigned','position_unassigned'].includes(hierarchy.get(row.id)?.status??''))},
  {title:'No email available',showDepartment:true,rows:activeRows.filter(row=>noEmailIds.has(row.id))},
 ]
 const selectedMetric=exceptionMetrics[metricIndex]
 async function loadDesignations(){
  setPositionListReady(false)
  const db=browserDb()
  const [options,seats,roles]=await Promise.all([
   db.rpc('my_profile_options'),
   db.from('positions').select('id,position_code,department_id,designation_id,title,location,reports_to_position_id,archived_at').order('id'),
   db.from('designations').select('id,title').order('id'),
  ])
  if(!seats.error)setAllPositions((seats.data??[]) as PositionOption[])
  setVacancyLoad(seats.error?'error':'ready')
  if(options.error||!options.data||seats.error||roles.error){setError('Could not load the profile dropdown lists.');return}
  setProfileOptions(options.data as ProfileOptions)
  setDesignationOptions((roles.data??[]) as DesignationOption[])
  setPositionListReady(true)
 }
 const selectedSubDepartment=subDepartmentRegister.find(item=>String(item.id)===departmentFilter)
 const mappedDepartment=organisationDepartmentRegister.find(item=>item.id===selectedSubDepartment?.parent_department_id)
 const chosenPosition=positions.find(position=>String(position.id)===positionId)
 const parentPosition=positions.find(position=>position.id===chosenPosition?.reports_to_position_id)
 const parentOccupant=rows.find(row=>row.position_id===parentPosition?.id&&row.employment_state==='active'&&row.id!==selected?.id)
 const departmentOptions=profileOptions?.department_options??[]
 const positionLabel=(position:PositionOption)=>[position.position_code??position.id,position.title,separateLocation(position),departmentOptions.find(department=>department.id===position.department_id)?.name].filter(Boolean).join('  |  ')
 const positionOptions=positions.filter(position=>
  String(position.department_id)===departmentFilter&&
  positionLabel(position).toLowerCase().includes(positionSearch.trim().toLowerCase())
 )
 // Positions can have multiple incumbents (for example, Sales Advisors).
 const selectablePositions=positionOptions
 const activePosition=selectablePositions[highlightedPosition]
 function closePositionPicker(){
  setPositionPickerOpen(false)
  setPositionSearch('')
  setHighlightedPosition(0)
 }
 function selectPosition(position:PositionOption){
  const location=position.location
  if(String(position.id)!==positionId && position.department_id===14 && location && retailStoreIds.has(location)){
   setValues(previous=>({...previous,location}))
  }
  setPositionId(String(position.id))
  closePositionPicker()
 }
 async function edit(row:Employee|null){
 setPositionId(row?.position_id==null?'':String(row.position_id))
 setDepartmentFilter(row?.department_id==null?'':String(row.department_id))
 closePositionPicker()
 void loadDesignations();setError('');setNotice('');setCheck('');setSelected(row);setDetailsReady(!row);setAdding(!row);setTab('core');setValues(Object.fromEntries(editableFields.map(key=>[key,row?.[key]??''])));setDetail({profile:{},payroll_sep_2026:{}});setOriginalProfile({});if(row){const {data,error}=await browserDb().from('employee_details').select('profile,payroll_sep_2026').eq('employee_id',row.id).maybeSingle();if(error){setError('Could not load extended details: '+error.message)}else{setDetailsReady(true);if(data){setOriginalProfile(data.profile??{});setDetail({profile:data.profile??{},payroll_sep_2026:data.payroll_sep_2026??{}})}}}}
 function close(){setSelected(null);setAdding(false);setAction(null)}
 async function save(e:React.FormEvent){e.preventDefault();if(!detailsReady||busy)return;setBusy(true);setError('');const db=browserDb();const payload:Record<string,string|number|null>={
  full_name:values.full_name?.trim()||null,
  location:values.location?.trim()||null,
  source_note:values.source_note?.trim()||null,
 };
 if((!selected||selected.position_id!=null||departmentFilter!==String(selected.department_id??''))&&!chosenPosition){setBusy(false);setError('Select an available position.');return}
 if(chosenPosition&&chosenPosition.id!==selected?.position_id)payload.position_id=chosenPosition.id;
 let resultId=selected?.id
 if(selected){if(values.leaving_date!==undefined)payload.leaving_date=values.leaving_date||null;const r=await db.from('employees').update(payload).eq('id',selected.id);if(r.error){setBusy(false);setError(r.error.message);return}}
 else {
  const r=await db.rpc('create_employee_at_position',{
   p_full_name:values.full_name?.trim(),p_position_id:chosenPosition!.id,
   p_location:payload.location,p_source_note:payload.source_note,
  })
  if(r.error){setBusy(false);setError(r.error.message);return}
  resultId=r.data as string
 }
 const profile=detail.profile.date_of_joining!==originalProfile.date_of_joining||detail.profile.probation!==originalProfile.probation
  ?{...detail.profile,offer_date:calculatedConfirmationDate}:detail.profile
 const emailChanged=!!selected&&['email','personal_email'].some(key=>
  (profile[key]??'').trim().toLowerCase()!==(originalProfile[key]??'').trim().toLowerCase()
 )
 const d=await db.from('employee_details').upsert({employee_id:resultId,profile,payroll_sep_2026:detail.payroll_sep_2026},{onConflict:'employee_id'});setBusy(false);if(d.error){setError('Core record saved, but extended details failed: '+d.error.message);return}const isNew=adding;close();setNotice(emailChanged?'':'Employee saved');setCheck(emailChanged?'Employee saved. Work or personal email changed. Review the sign-in email in Credentials and decide whether it should change too.':'');await refresh();if(isNew&&resultId){const ok=await createLogin(resultId);setNotice(ok?'Employee saved and login created.':'');if(!ok)setCheck('Employee saved. Login pending: see the reason above.')}}
 async function execute(){if(!action)return;setBusy(true);setError('');const db=browserDb();const r=action.type==='delete'?await db.rpc('delete_employee_error',{p_employee_id:action.row.id,p_confirmation:confirm,p_reason:reason}):await db.rpc('set_employee_state_with_date',{p_employee_id:action.row.id,p_new_state:action.type==='deactivate'?'inactive':'active',p_reason:reason,p_leaving_date:action.type==='deactivate'?leavingDate:null});setBusy(false);if(r.error){setError(r.error.message);return}setNotice(action.type==='delete'?'Employee deleted with audit record':'Status updated');close();await refresh()}
 async function logout(){await browserDb().auth.signOut();window.location.href='/login'}
 const calculatedConfirmationDate=confirmationDate(detail.profile.date_of_joining??'',detail.profile.probation??'')
 const signInEmail=selected?accounts[selected.id]:undefined
 const profileEmailDiffers=!!signInEmail&&detailsReady&&
  ![detail.profile.email,detail.profile.personal_email].some(
   value=>(value??'').trim().toLowerCase()===signInEmail.trim().toLowerCase()
  )
 const editField=(key:string,value:string,group:keyof Detail)=>setDetail(old=>({...old,[group]:{...old[group],[key]:value}}))
 return <main className="shell">
 <header className="directory-header">
  <div className="directory-heading">
   <div className="bandana-heading"><img src="/bandana-logo.png" alt="" width={44} height={44}/><div><div className="eyebrow">SEIDOHR / BANDANA  |  RELEASE 1</div><h1>Employee Directory</h1><p>Manage employee records and employment status.</p></div></div>
   <div className="head-actions directory-account" role="group" aria-label="Your account">
    <a href="/portal">My Employee Portal</a>
    <span className="account">{email}</span>
    <button className="secondary" onClick={logout}>Sign out</button>
   </div>
  </div>
  <nav className="head-actions directory-nav" aria-label="Admin navigation">
   <a href="/workspace?section=settings">Leave</a>
   <a href="/emails">Send Msg</a>
   <a href="/documents">Documents Library</a>
   <a href="/workspace?section=inbox">My Msgs</a>
   <a href="/reports">Reports</a>
   <a href="/activity">Activity</a>
   <a href="/credentials">Credentials</a>
   <a href="/bulk-upload">Bulk Upload</a>
   <a href="/organisation">Org Maintain</a>
  </nav>
 </header>
 <section className="metrics directory-metrics" aria-label="Active employee counters">
  <article><span>Active employees</span><strong>{activeRows.length}</strong></article>
  {exceptionMetrics.map(({title,rows:employees},index)=>
   <button key={title} type="button" className="metric-button" aria-haspopup="dialog" onClick={()=>{setMetricIndex(index);metricDialog.current?.showModal()}} disabled={loading}>
    <span>{title}</span><strong>{loading?'-':employees.length}</strong>
   </button>
  )}
 </section>
 <dialog ref={metricDialog} className="directory-metric-dialog" aria-labelledby="directory-metric-title">
  <div className="ess-section-heading">
   <h2 id="directory-metric-title">{selectedMetric.title}</h2>
   <button type="button" className="secondary" onClick={()=>metricDialog.current?.close()}>Close</button>
  </div>
  {selectedMetric.rows.length===0?<p>No active employees in this group.</p>:
   <table><thead><tr><th scope="col">Employee name</th><th scope="col">Employee ID</th>{selectedMetric.showDepartment&&<th scope="col">Department</th>}</tr></thead>
    <tbody>{selectedMetric.rows.map(row=><tr key={row.id}><td>{row.full_name}</td><td className="mono">{row.employee_no}</td>{selectedMetric.showDepartment&&<td>{departmentName(row)||'-'}</td>}</tr>)}</tbody>
   </table>}
 </dialog>
 <section className="panel"><div className="bar"><input aria-label="Search employees" placeholder="Search by name, ID, position, sub-department." value={q} onChange={e=>setQ(e.target.value)}/><select aria-label="Employment status" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="vacant">Vacant</option></select>{canEditOrgChart?<button onClick={()=>void edit(null)}>+ Add employee</button>:<span className="muted">New employee setup requires position assignment; ask an org chart administrator.</span>}</div>{error&&<p className="error" role="alert">{error}</p>}{notice&&<p role="status" className="notice">{notice}</p>}{check&&<p className="error" role="alert">{check}</p>}{loading||((filter==='all'||filter==='vacant')&&vacancyLoad==='loading')?<p>Loading directory.</p>:<>{vacancyLoad==='error'&&(filter==='all'||filter==='vacant')&&<p className="error" role="alert">Could not load vacant positions.</p>}<p className="muted">Showing {matches.length} of {directoryRows.length} records</p><div className="tablewrap"><table><thead><tr>{directorySort.heading('employee_no', 'Employee ID')}{directorySort.heading('full_name', 'Name')}{directorySort.heading('designation', 'Designation')}{directorySort.heading('position', 'Position')}{directorySort.heading('organisation_department', 'Dept.')}{directorySort.heading('department', 'Sub-dept.')}{directorySort.heading('reports_to_designation', 'Reports To (Position)')}{directorySort.heading('employment_state', 'Status')}{directorySort.heading('leaving_date', 'Leaving date')}<th>Actions</th></tr></thead><tbody>{directorySort.sortRows(matches,directorySortValue).map(({employee:x,position})=>{
   if(position){
    const detail=vacancyDetails(position)
    return <tr key={'vacant-'+position.id}><td>-</td><td>-</td><td>{directoryDesignation(position)||'-'}</td><td>{directoryPosition(position)}</td><td>{detail.department||'-'}</td><td>{detail.subDepartment||'-'}</td><td>{detail.parentTitle||'-'}{detail.parentOccupant&&<div className="muted">{detail.parentOccupant}</div>}</td><td><span className="status vacant">Vacant</span></td><td>-</td><td>-</td></tr>
   }
   return <tr key={x.id}><td className="mono">{x.employee_no}</td><td><strong>{x.full_name}</strong></td><td>{employeeDesignation(x)||'-'}</td><td>{directoryPosition(positionsById.get(x.position_id??-1))||'-'}</td><td>{departmentName(x)||'-'}</td><td>{subDepartmentName(x)||'-'}</td><td>{reportingDesignation(x)}<div className="muted">{occupantLabel(hierarchy.get(x.id))}</div></td><td><span className={'status '+x.employment_state}>{x.employment_state}</span></td><td>{displayShortDate(x.leaving_date)||"-"}</td><td className="actions"><button className="link inactive-disabled" disabled={x.employment_state==='inactive'} title={x.employment_state==='inactive'?'Reactivate employee before editing':undefined} onClick={()=>void edit(x)}>Edit</button>{accounts[x.id]?<span className="muted">Login ready</span>:<button className="link inactive-disabled" disabled={busy||x.employment_state==='inactive'} title={x.employment_state==='inactive'?'Reactivate employee before creating a login':undefined} onClick={()=>void createLogin(x.id)}>Create login</button>}<button className="link" onClick={()=>{setAction({type:x.employment_state==='inactive'?'reactivate':'deactivate',row:x});setReason('');setConfirm('');setLeavingDate('')}}>{x.employment_state==='inactive'?'Reactivate':'Deactivate'}</button><button className="link danger" onClick={()=>{setAction({type:'delete',row:x});setReason('');setConfirm('');setLeavingDate('')}}>Delete</button></td></tr>
  })}</tbody></table></div></>}</section>
 {(selected||adding)&&<div className="overlay"><div className="dialog wide" role="dialog" aria-modal="true" aria-label={selected?'Edit employee':'Add employee'}><div className="bar"><h2>{selected?'Employee Profile':'New employee'}</h2><button className="secondary" type="button" onClick={close}>Close</button></div>{selected?<p className="mono">{selected.employee_no}  |  {selected.employment_state}</p>:<p className="muted">A new employee number is assigned on save.</p>}
 {profileEmailDiffers&&<p className="error" role="alert">The sign-in email on file is <strong>{signInEmail}</strong>. It differs from the work and personal emails shown in this profile. Review the account in <a href="/credentials">Credentials</a>.</p>}
 {tab==='core'&&<label><input type="checkbox" checked={detail.profile.shared_work_mailbox==='true'} disabled={busy||!detailsReady} onChange={event=>editField('shared_work_mailbox',String(event.target.checked),'profile')}/> Shared work mailbox</label>}
 {tab==='core'&&<p className="muted">Create missing positions in the <a href="/organisation" target="_blank" rel="noopener noreferrer">Org Maintain</a>, then refresh the list. <button type="button" className="link" onClick={()=>void loadDesignations()}>Refresh dropdowns</button></p>}
 <div className="tabs">{[{key:'core',title:'Core Profile'},...(selected?[{key:'family',title:'Family & Dependants'}]:[]),...sections.filter(section=>section.key!=='employment')].map(s=><button key={s.key} className={tab===s.key?'tab active-tab':'tab'} type="button" onClick={()=>setTab(s.key)}>{s.title}</button>)}</div>
 {selected&&<FamilyEditor key={selected.id} employeeId={selected.id} active={tab==='family'}/>}
 {tab!=='family'&&<form onSubmit={save}>{tab==='salary'&&<>
 <fieldset>
 <legend>Agreed Salary</legend>
 <label>Monthly Gross Salary (PKR)<MoneyInput value={agreedGross} onChange={value=>editField('gross_salary_month_pkr',value,'profile')}/></label>
 {selected&&<p className={agreedGrossCents!==null&&octoberGrossCents!==null&&agreedGrossCents!==octoberGrossCents?'error':'muted'} role="status">
  {!october?'Checking October 2026 payroll…':october.failed?'October 2026 payroll could not be loaded.':octoberGrossCents===null?'October 2026 Gross/Fixed Salary is unavailable.':
   'October 2026 Gross/Fixed Salary: PKR '+formatMoneyField('gross_fixed_salary_rs',october.amount??'')+
   (agreedGrossCents===null?' (agreed monthly salary missing)':agreedGrossCents!==octoberGrossCents?' (differs from agreed monthly salary)':' (matches agreed monthly salary)')}
 </p>}
 </fieldset>
 <h3>Salary Slip  |  {payrollPeriodLabel}</h3>
 <fieldset>
 <legend>Payroll Details</legend>
 {payrollFields.filter(label=>!payrollProfileFields.has(label)&&label!=='New Card #').map(label=>{
  const key=fieldKey(label)
  return <label key={key}>{label}<input readOnly value={formatMoneyField(key,detail.payroll_sep_2026[key])}/></label>
 })}
 </fieldset></>}{tab==='core'?<>
  <label>Full Name<input required value={values.full_name??''} onChange={e=>setValues(v=>({...v,full_name:e.target.value}))}/></label>
  {canEditOrgChart&&<>
  <label>Sub-department<SearchableSelect value={departmentFilter} disabled={busy||!positionListReady} onChange={e=>{setDepartmentFilter(e.target.value);setPositionId('');closePositionPicker()}}>
   <option value="">Select sub-department</option>
   {departmentOptions.map(department=><option key={department.id} value={department.id}>{department.id} · {department.name}</option>)}
  </SearchableSelect></label>
  <label>Department<input readOnly value={mappedDepartment?[mappedDepartment.id,mappedDepartment.name].join(" | "):""}/></label>
  <div style={{position:'relative',minWidth:0}}>
   <label>Position
    <input role="combobox" aria-autocomplete="list" aria-expanded={positionPickerOpen}
     aria-controls={positionPickerOpen?'employee-position-options':undefined}
     aria-activedescendant={positionPickerOpen&&activePosition?'employee-position-'+activePosition.id:undefined}
     value={positionPickerOpen?positionSearch:chosenPosition?positionLabel(chosenPosition):''}
     placeholder={departmentFilter?'Search or select a position':'Select a department first'}
     disabled={busy||!positionListReady||!departmentFilter}
     onFocus={()=>setPositionPickerOpen(true)}
     onClick={()=>setPositionPickerOpen(true)}
     onBlur={closePositionPicker}
     onChange={event=>{setPositionSearch(event.target.value);setPositionPickerOpen(true);setHighlightedPosition(0)}}
     onKeyDown={event=>{
      if(event.key==='Escape'&&positionPickerOpen){event.preventDefault();event.stopPropagation();closePositionPicker()}
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){
       event.preventDefault()
       if(!positionPickerOpen){setPositionPickerOpen(true);return}
       const step=event.key==='ArrowDown'?1:-1
       const next=Math.max(0,Math.min(highlightedPosition+step,selectablePositions.length-1))
       setHighlightedPosition(next)
       document.getElementById('employee-position-'+selectablePositions[next]?.id)?.scrollIntoView({block:'nearest'})
      }
      if(event.key==='Enter'){
       event.preventDefault()
       if(positionPickerOpen&&activePosition)selectPosition(activePosition)
       else setPositionPickerOpen(true)
      }
     }}
    />
   </label>
   {positionPickerOpen&&<div style={{position:'absolute',zIndex:2,width:'100%',maxHeight:220,overflowY:'auto',background:'white',border:'1px solid #cbd5e1',borderRadius:6}}>
    <ul id="employee-position-options" role="listbox" aria-label="Positions" style={{listStyle:'none',margin:0,padding:0}}>
     {positionOptions.map(position=>{
      return <li key={position.id} id={'employee-position-'+position.id} role="option"
       aria-selected={String(position.id)===positionId}
       style={{padding:'8px 10px',cursor:'pointer',background:position.id===activePosition?.id?'#eaf2fa':undefined}}
       onMouseDown={event=>event.preventDefault()}
       onClick={()=>selectPosition(position)}>
       {positionLabel(position)}
      </li>
     })}
    </ul>
    {!positionOptions.length&&<p role="status" style={{margin:10}}>No matching positions in this department.</p>}
   </div>}
  </div>
  <label>Designations<input readOnly value={chosenPosition?.designation_id!=null?String(chosenPosition.designation_id)+'  |  '+(designationOptions.find(item=>item.id===chosenPosition.designation_id)?.title??''):''}/></label>
  <label>Reports To (Position)<input readOnly value={chosenPosition?.id===selected?.position_id&&selected?reportingDesignation(selected):parentPosition?.title??(chosenPosition?'Reporting position unassigned':'')}/></label>
  <label>Line Manager Name<input readOnly value={chosenPosition?.id===selected?.position_id&&selected?occupantLabel(hierarchy.get(selected.id)):parentOccupant?.full_name??(parentPosition?'Vacant':'')}/></label>
  </>}
  {!canEditOrgChart&&selected&&<fieldset><legend>Position and reporting (read-only)</legend><p><strong>Position:</strong> {directoryPosition(positionsById.get(selected.position_id??-1))||'Not assigned'}</p><p><strong>Department:</strong> {departmentName(selected)||'-'}</p><p><strong>Sub-department:</strong> {subDepartmentName(selected)||'-'}</p><p><strong>Reports to:</strong> {reportingDesignation(selected)||'-'}</p><p><strong>Line manager:</strong> {occupantLabel(hierarchy.get(selected.id))||'-'}</p></fieldset>}
  <label>Location<select value={values.location??''} disabled={busy||!profileOptions} onChange={e=>setValues(v=>({...v,location:e.target.value}))}>
   <option value="">Select an option</option>
   {selectChoices(profileOptions?.location??[],values.location??'').map(option=><option key={option} value={option}>{option}</option>)}
  </select></label>
 </>:null}{tab==='core'&&<h3>Employment</h3>}{(tab==='core'
 ? [employmentFields[0],employmentFields[1],employmentFields[4],employmentFields[2],employmentFields[3]].map(([key,label])=>({key,label:key==='work_location_mobility'?'Work Type':key==='employment_type'?'Employment Type':label}))
 : sections.filter(s=>s.key===tab).flatMap(s=>s.key==='background'?[...s.labels,'Highest Qualification Level']:[...s.labels]).map(label=>({key:fieldKey(label),label}))
 ).map(({key,label})=>{
 if(key==='new_card')return <label key={key}>Card/Old ID#<input value={detail.profile.new_card??detail.payroll_sep_2026.new_card??''} onChange={event=>editField('new_card',event.target.value,'profile')}/></label>
 const group=tab==='current-payroll'?'payroll_sep_2026':'profile';if(group==='payroll_sep_2026'&&payrollProfileFields.has(label)){
 const value=label==='Employee ID#'?selected?.employee_no:label==='Full Name'?values.full_name:label==='Designation'?(chosenPosition?.title??selected?.designation):detail.profile.date_of_joining
 return <label key={key}>{label}<input readOnly value={isProfileDateField(key)?displayShortDate(value):value??''}/></label>
 }return <label key={key} className={key==="permanent_address"?"field-label-exact":undefined}>{key==='probation'?'Probation (Months)':key==='salary_transfer_method'?'Method of Payment':label}{key==='offer_date'?<>
  <input readOnly value={displayShortDate(calculatedConfirmationDate)} placeholder="Calculated from joining date and probation"/>
  {!calculatedConfirmationDate&&<span className="field-hint">Enter Date of Joining and Probation (months) to calculate this date.</span>}
 </>:key==='gender'?<select value={detail.profile.gender||'Male'} disabled={busy} onChange={event=>editField('gender',event.target.value,'profile')}><option>Male</option><option>Female</option></select>:key==='salary_transfer_method'?<select value={detail.profile[key]??''} disabled={busy||!detailsReady} onChange={event=>editField(key,event.target.value,'profile')}>
  <option value="">Select a payment method</option>
  {detail.profile[key]&&!paymentMethods.includes(detail.profile[key])&&<option value={detail.profile[key]} disabled>{detail.profile[key]} (previously recorded)</option>}
  {paymentMethods.map(method=><option key={method} value={method}>{method}</option>)}
 </select>:group==='profile'&&(key==='highest_qualification_level'||isDropdown(key))?<select value={detail.profile[key]??''} disabled={busy||(key!=='highest_qualification_level'&&!profileOptions)} onChange={e=>{const value=e.target.value;if(key==='employment_type'){setDetail(d=>({...d,profile:employmentChoice(d.profile,value)}))}else editField(key,value,'profile')}}><option value="">Select an option</option>{key==='work_location_mobility'&&detail.profile[key]&&!['Head Office Lahore'].includes(detail.profile[key])&&null}
  {key==='work_location_mobility'&&detail.profile[key]==='Head Office Lahore'&&<option value={detail.profile[key]} disabled>{detail.profile[key]} (previously recorded)</option>}
  {selectChoices(key==='highest_qualification_level'?qualificationLevels:isDropdown(key)?profileOptions?.[key]??[]:[],detail.profile[key]??'').filter(option=>key!=='work_location_mobility'||option!=='Head Office Lahore').map(option=><option key={option} value={option}>{option}</option>)}</select>:isMoneyField(key)?<MoneyInput value={detail[group][key]??''} onChange={value=>editField(key,value,group)}/>:isProfileDateField(key)?<DateInput birthDate={key==='date_of_birth'} value={detail[group][key]??''} onChange={value=>editField(key,value,group)}/>:key==='probation'?<input type="number" min={0} max={6} step={1} readOnly={detail.profile.employment_type==='Permanent'} value={detail.profile.probation??''} onChange={e=>editField(key,e.target.value,'profile')}/>:<input value={detail[group][key]??''} onChange={e=>editField(key,e.target.value,group)}/>}</label>})}{tab==='core'&&selected&&<label>Leaving Date<DateInput value={values.leaving_date??selected.leaving_date??''} onChange={value=>setValues(v=>({...v,leaving_date:value}))}/></label>}{tab==='core'&&<label>Source / Verification Note<input value={values.source_note??''} onChange={e=>setValues(v=>({...v,source_note:e.target.value}))}/></label>}<div className="savebar"><button disabled={busy||!detailsReady} type="submit">{busy?'Saving.':'Save employee'}</button><span className="muted">Blank values are retained as blank.</span></div></form>}</div></div>}
 {action&&<div className="overlay"><div className="dialog" role="dialog" aria-modal="true" aria-label={`${action.type} employee`}><h2>{action.type==='delete'?'Permanently delete record':action.type==='deactivate'?'Deactivate employee':'Reactivate employee'}</h2><p><strong>{action.row.employee_no}  |  {action.row.full_name}</strong></p>{action.type==='delete'&&<><p className="error">Delete only for records created in error. Employee exits should use Deactivate. Deletion cannot be undone through the app and may be blocked by linked data.</p><label>Type the exact employee ID to confirm<input value={confirm} onChange={e=>setConfirm(e.target.value)} placeholder={action.row.employee_no}/></label></>}{action.type==='deactivate'&&<label>Leaving date (required)<DateInput required value={leavingDate} onChange={setLeavingDate}/></label>}<label>Reason (required)<textarea rows={3} value={reason} onChange={e=>setReason(e.target.value)}/></label>{error&&<p className="error" role="alert">{error}</p>}<div className="bar"><button className="secondary" onClick={close}>Cancel</button><button disabled={busy||(action.type==='deactivate'&&!isIsoDate(leavingDate))||(action.type==='delete'&&confirm!==action.row.employee_no)||reason.trim().length<(action.type==='delete'?10:5)} onClick={()=>void execute()}>{busy?'Processing.':'Confirm '+action.type}</button></div></div></div>}
 {credentials&&<div className="overlay"><div className="dialog" role="dialog" aria-modal="true" aria-label="New employee login"><h2>Login created</h2><p>{credentials.employee_no}  |  {credentials.full_name}</p><p>Username: <strong>{credentials.username}</strong></p><p>{credentials.welcomeStatus==='accepted'?'Welcome email accepted by Resend. The employee can follow the Forgot password link to set their password.':credentials.welcomeStatus==='failed'?'Login created. The welcome email could not be sent. Share the Forgot password link with the employee.':'Login created. Email delivery is unconfirmed. Check Resend before sending again.'}</p><div className="head-actions"><a href="/forgot-password">Forgot password</a><button onClick={()=>setCredentials(null)}>Close</button></div></div></div>}
 </main>
}

