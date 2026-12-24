'use client'
import {useState} from 'react'
import type {FormEvent} from 'react'
import {browserDb} from '../../lib/supabase'
import FamilyEditor from './family-editor'
import ProfileEditor from './profile-editor'
import Payslip from './payslip'
import Workspace from '../workspace/view'
import type {WorkspaceData} from '../../lib/leave'
import {contactFields,contactDraft,contactPatch} from '../../lib/ess-profile'
import type {EmployeeOrganisation,EmployeeProfile,Values} from '../../lib/ess-profile'
import {formatMoneyField} from '../../lib/money'

type Team={position_code:string|null;designation_id:number|null;designation_title:string|null;parent_id:number;depth:number;position_id:number;position_title:string|null;employee_no:string|null;full_name:string|null}
import DocumentsLibrary from '../documents/library'
const tabs=[['profile','My profile'],['contact','Contact details'],['family','Family & dependants'],['payroll','My Payslip'],['documents','Documents Library']] as const
type Tab=typeof tabs[number][0]|'leave'|'msgbox'|'team'
const display=(value:string|null|undefined)=>value?.trim()||'Not recorded'

function FieldList({fields,values}:{fields:readonly (readonly [string,string])[];values:Values}){
 return <dl className="profile-grid">{fields.map(([key,label])=><div className="ess-field" key={key}><dt>{label}</dt><dd>{display(formatMoneyField(key,values[key]))}</dd></div>)}</dl>
}

function TeamHierarchy({team}:{team:Team[]}) {
 const positions=new Map<number,Team[]>()
 for(const row of team){
  const occupants=positions.get(row.position_id)
  if(occupants) occupants.push(row)
  else positions.set(row.position_id,[row])
 }
 const groups=Array.from(positions.values())
 const children=new Map<number,Team[][]>()
 for(const group of groups){
  const parent=group[0].parent_id
  children.set(parent,[...(children.get(parent)??[]),group])
 }
 function branch(group:Team[],occupiedAncestor=false):React.ReactElement {
  const position=group[0]
  const reports=children.get(position.position_id)??[]
  const occupied=group.some(row=>row.employee_no)
  return <li key={position.position_id} style={{marginBlock:'0.55rem'}}>
   <strong>{position.position_code} · {display(position.position_title)}</strong>{' '}
   <small>{position.designation_title?position.designation_id+' · '+position.designation_title:'Designation unassigned'} | {group.map(row=>row.employee_no?row.employee_no+' · '+display(row.full_name):'Vacant').join(', ')}{occupied&&(occupiedAncestor?' · Indirect report':' · Direct report')}</small>
   {reports.length>0&&<ul style={{borderLeft:'2px solid #d8e0e8',paddingLeft:'1.4rem',marginBlock:'0.6rem'}}>{reports.map(report=>branch(report,occupiedAncestor||occupied))}</ul>}
  </li>
 }
 return <><p>Positions are nested under their reporting position. An occupied position below a vacancy reports directly to the nearest occupied position above it.</p>
 <ul>{groups.filter(group=>group[0].depth===1).map(group=>branch(group))}</ul></>
}

export default function Portal({initialProfile,organisation,organisationUnavailable=false,team,hasTeam,teamUnavailable=false,isAdmin=false,leaveData,msgboxData,showMsgBox,showLeave=false,focusedMessage}:{leaveData?:WorkspaceData;msgboxData?:WorkspaceData;showLeave?:boolean;showMsgBox:boolean;focusedMessage?:string;isAdmin?:boolean;initialProfile:EmployeeProfile;organisation:EmployeeOrganisation|null;organisationUnavailable?:boolean;team:Team[];hasTeam:boolean;teamUnavailable?:boolean}){
 const [profile,setProfile]=useState(initialProfile)
 const [tab,setTab]=useState<Tab>(showMsgBox?'msgbox':showLeave?'leave':'profile')
 const [unread,setUnread]=useState(()=>msgboxData?.unread_count??msgboxData?.inbox.filter(message=>!message.read_at).length??0)
 const [draft,setDraft]=useState(()=>contactDraft(initialProfile.contacts))
 const [contactVersion,setContactVersion]=useState(initialProfile.profile_updated_at)
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('')
 const [notice,setNotice]=useState('')
 const [conflict,setConflict]=useState(false)
 const [familyDirty,setFamilyDirty]=useState(false),[familyBusy,setFamilyBusy]=useState(false)
 const [profileDirty,setProfileDirty]=useState(false),[profileBusy,setProfileBusy]=useState(false)
 const employee=profile.employee
 const changes=contactPatch(profile.contacts,draft)
 const dirty=Object.keys(changes).length>0

 async function saveContact(event:FormEvent<HTMLFormElement>){
  event.preventDefault()
  if(busy||!dirty||conflict)return
  setBusy(true);setError('');setNotice('')
  try{
   const {data,error:saveError}=await browserDb().rpc('update_my_contact_details',{
    p_patch:changes,p_expected_updated_at:contactVersion
   })
   if(saveError){
    const stale=saveError.code==='40001'
    setConflict(stale)
    setError(stale?'Your profile was changed elsewhere. Reload the latest profile before saving. Your changes have not been saved.':saveError.code==='22023'?'Please check your contact details, including the email address and field lengths.':'Your changes could not be saved. Reload your profile or contact HR.')
    return
   }
   if(!data){setError('We could not confirm the save. Reload your profile before trying again.');setConflict(true);return}
   const updated=data as EmployeeProfile
   setProfile(updated);setDraft(contactDraft(updated.contacts));setContactVersion(updated.profile_updated_at)
   setNotice('Contact details saved. The HR record has been updated.')
  }catch{
   setError('We could not confirm the save. Check your connection and reload your profile before trying again.')
   setConflict(true)
  }finally{setBusy(false)}
 }

 async function reloadProfile(){
  if(busy)return
  setBusy(true);setError('');setNotice('')
  try{
   const {data,error:loadError}=await browserDb().rpc('my_employee_profile')
   if(loadError||!data){setError('Could not reload your profile. Please try again.');return}
   const updated=data as EmployeeProfile
   setProfile(updated);setDraft(contactDraft(updated.contacts));setContactVersion(updated.profile_updated_at);setConflict(false)
   setNotice('Latest profile loaded. Unsaved contact changes were cleared.')
  }catch{setError('Could not reload your profile. Please check your connection.')}
  finally{setBusy(false)}
 }

 async function logOut(){
  if(busy||familyBusy||profileBusy)return
  if((dirty||familyDirty||profileDirty)&&!window.confirm('Sign out without saving your changes?'))return
  setBusy(true);setError('')
  try{
   const {error:signOutError}=await browserDb().auth.signOut({scope:'local'})
   if(signOutError){setError('Could not sign out. Please try again.');setBusy(false);return}
   window.location.replace('/login')
  }catch{setError('Could not sign out. Please check your connection.');setBusy(false)}
 }

 return <main className="mobile-shell ess-shell">
  <header className="ess-header"><div className="bandana-heading"><img src="/bandana-logo.png" alt="" width={44} height={44}/><div><div className="eyebrow">BANDANA / SEIDOHR</div><h1>Welcome, {employee.full_name}</h1><p>{employee.employee_no}  |  {display(employee.designation)}</p></div></div><div className="head-actions">{isAdmin?<a href="/employees">Admin Portal</a>:null}<button type="button" className="secondary" disabled={busy||familyBusy||profileBusy} onClick={()=>void logOut()}>Sign out</button></div></header>
  <nav className="ess-nav" aria-label="Self-service sections">
   {tabs.map(([key,label])=><button key={key} type="button" aria-pressed={tab===key} className={tab===key?'ess-nav-active':''} onClick={()=>setTab(key)}>{label}{((key==='contact'&&dirty)||(key==='family'&&familyDirty)||(key==='profile'&&profileDirty))?' *':''}</button>)}
   {leaveData&&<button type="button" aria-pressed={tab==='leave'} className={tab==='leave'?'ess-nav-active':''} onClick={()=>setTab('leave')}>My Leave</button>}
   <button type="button" aria-pressed={tab==='msgbox'} aria-label={unread>0?'My Msgs, '+unread+' unread '+(unread===1?'message':'messages'):'My Msgs'} className={'msgbox-tab'+(tab==='msgbox'?' ess-nav-active':'')} onClick={()=>setTab('msgbox')}>
    My Msgs{unread>0&&<span className="msgbox-unread-badge" aria-hidden="true">{unread}</span>}
   </button>
   {hasTeam&&<button type="button" aria-pressed={tab==='team'} className={tab==='team'?'ess-nav-active':''} onClick={()=>setTab('team')}>My Team</button>}
  </nav>
  {teamUnavailable&&<p role="alert">Team information could not be loaded.</p>}
  {tab==='leave'&&!leaveData&&<p role="alert">My Leave is unavailable. Please refresh or contact HR.</p>}
  {leaveData&&<div hidden={tab!=='leave'}>
   <Workspace initialData={leaveData} initialSection="leave" employee={employee} embedded/>
  </div>}
  <div hidden={tab!=='msgbox'}>
   {msgboxData
    ?<Workspace initialData={msgboxData} initialSection="inbox" focusedMessage={focusedMessage} onUnreadChange={setUnread} embedded/>
    :<section className="panel"><h2>My Msgs</h2><p>Could not load your messages. Please refresh the dashboard.</p></section>}
  </div>
  {error?<p role="alert" className="error">{error}</p>:null}
  {notice?<p role="status" className="notice">{notice}</p>:null}
  {conflict?<div className="panel"><p>Reloading will clear your unsaved contact changes.</p><button type="button" disabled={busy} onClick={()=>void reloadProfile()}>Reload latest profile</button></div>:null}

  {tab==='documents'&&<DocumentsLibrary/>}
  <ProfileEditor active={tab==='profile'} initialProfile={profile} organisation={organisation} organisationUnavailable={organisationUnavailable} onDirtyChange={setProfileDirty} onBusyChange={setProfileBusy} onSaved={updated=>{setProfile(updated);if(!dirty){setDraft(contactDraft(updated.contacts));setContactVersion(updated.profile_updated_at)}}}/>
  <FamilyEditor active={tab==='family'} onDirtyChange={setFamilyDirty} onBusyChange={setFamilyBusy}/>
  {tab==='contact'?<section className="panel"><h2>My contact details</h2><p>You can update these details directly. Changes are saved to your HR record.</p>
   <form onSubmit={saveContact} className="ess-contact-form">
    {contactFields.map(field=><label key={field.key}>{field.label}{field.type==='textarea'?<textarea rows={3} maxLength={field.maxLength} value={draft[field.key]} disabled={busy} onChange={event=>setDraft(old=>({...old,[field.key]:event.target.value}))} autoComplete="street-address"/>:<input type={field.type} maxLength={field.maxLength} value={draft[field.key]} disabled={busy} autoComplete={field.type==='email'?'email':'tel'} onChange={event=>setDraft(old=>({...old,[field.key]:event.target.value}))}/>}</label>)}
    <p className="muted">Changing a contact email does not change your sign-in email or username.</p>
    <div className="ess-form-actions"><button type="submit" disabled={busy||!dirty||conflict}>{busy?'Please wait...':'Save contact details'}</button><button type="button" className="secondary" disabled={busy||!dirty} onClick={()=>{setDraft(contactDraft(profile.contacts));setNotice('Unsaved contact changes cleared.')}}>Cancel changes</button></div>
   </form>
  </section>:null}

  {tab==='payroll'?<><Payslip agreedGross={profile.rewards.gross_salary_month_pkr??null} identity={{
   employee_id:employee.employee_no,full_name:employee.full_name,
   designation:employee.designation,date_of_joining:profile.employment.date_of_joining,
  }}/><section className="panel"><FieldList fields={[[ 'medical_hospitalisation_limit_person_year_pkr', 'Medical Hospitalisation Limit / Person / Year (PKR)' ]]} values={profile.rewards}/></section></>:null}

  {hasTeam&&tab==='team'&&<section className="panel"><h2>My Team</h2>
   <TeamHierarchy team={team}/>
  </section>}
 </main>
}


