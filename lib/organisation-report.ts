import type {ReportTable,ReportRow} from './admin-reports'
type Row=Record<string,unknown>
export type OrganisationSources={employees:Row[];positions:Row[];subDepartments:Row[];departments:Row[];designations:Row[]}
const s=(v:unknown)=>v==null?'':String(v)
export function buildOrganisationReport(source:OrganisationSources):ReportTable{
 const activePositions=source.positions.filter(position=>!position.archived_at)
 const positions=new Map(activePositions.map(p=>[s(p.id),p])),subs=new Map(source.subDepartments.map(p=>[s(p.id),p])),depts=new Map(source.departments.map(p=>[s(p.id),p])),roles=new Map(source.designations.map(p=>[s(p.id),p]))
 const active=source.employees.filter(e=>e.employment_state==='active'),rows:ReportRow[]=[]
 const occupied=new Set(active.filter(e=>e.position_id!=null).map(e=>s(e.position_id)))
 function emit(issue:string,e?:Row,p?:Row,sub?:Row,detail=''){
  sub=sub??subs.get(s(p?.department_id));const dept=depts.get(s(sub?.parent_department_id))
  rows.push({'Issue':issue,'Employee ID':s(e?.employee_no),'Full Name':s(e?.full_name),'Employment Status':s(e?.employment_state),'Position ID':s(p?.position_code||p?.id),'Position Title':s(p?.position_title),'Department ID':s(dept?.id),'Department':s(dept?.name),'Sub-department ID':s(sub?.id),'Sub-department':s(sub?.name),'Designation ID':s(p?.designation_id),'Designation':s(roles.get(s(p?.designation_id))?.title),'Parent Position ID':s(positions.get(s(p?.reports_to_position_id))?.position_code||p?.reports_to_position_id),'Details':detail})
 }
 for(const e of active){
  const p=positions.get(s(e.position_id))
  if(!p)emit('Employee without valid position',e,undefined,undefined,s(e.position_id)?'Position reference does not exist':'Assign a Position ID')
  if(!p&&(e.designation||e.department))emit('Legacy text-only assignment',e,undefined,undefined,'Legacy title or department exists without a valid position')

 }
 for(const p of activePositions){
  if(!subs.has(s(p.department_id)))emit('Position without valid sub-department',undefined,p)
  if(!roles.has(s(p.designation_id)))emit('Position without valid designation',undefined,p)
  if(!p.is_reporting_root&&!positions.has(s(p.reports_to_position_id)))emit('Position without valid reporting parent',undefined,p)
  if(p.is_reporting_root&&p.reports_to_position_id)emit('Reporting root has parent',undefined,p)
  if(p.is_reporting_root)continue
  const seen=new Set([s(p.id)])
  let parent=positions.get(s(p.reports_to_position_id))
  let circular=false, found=false
  while(parent){
   const id=s(parent.id)
   if(seen.has(id)){circular=true;break}
   seen.add(id)
   found ||= occupied.has(id)
   if(parent.is_reporting_root)break
   parent=positions.get(s(parent.reports_to_position_id))
  }
  if(circular)emit('Circular reporting chain',undefined,p)
  else if(occupied.has(s(p.id))&&positions.has(s(p.reports_to_position_id))&&!found){
   emit('No occupied manager in reporting chain',undefined,p)
  }
 }
 for(const sub of source.subDepartments)if(!depts.has(s(sub.parent_department_id)))emit('Sub-department without valid department',undefined,undefined,sub)
 for(const [label,items,key] of [['Employee name',active,'full_name'],['Position title',activePositions,'position_title'],['Department name',source.departments,'name'],['Sub-department name',source.subDepartments,'name']] as const){
  const groups=new Map<string,Row[]>();for(const item of items){const name=s(item[key]).trim().toLowerCase();if(name)groups.set(name,[...(groups.get(name)||[]),item])}
  for(const group of groups.values())if(group.length>1)for(const item of group)emit('Duplicate '+label,label==='Employee name'?item:undefined,label==='Position title'?item:undefined,label==='Sub-department name'?item:undefined,s(item[key])+' — review; duplicates may be intentional')
 }
 return{columns:['Issue','Employee ID','Full Name','Employment Status','Department ID','Department','Sub-department ID','Sub-department','Position ID','Position Title','Designation ID','Designation','Parent Position ID','Details'],rows}
}
