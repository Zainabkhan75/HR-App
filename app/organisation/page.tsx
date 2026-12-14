import {redirect} from 'next/navigation'
import {serverSupabase} from '../../lib/server'
import Organisation from './view'

export const dynamic='force-dynamic'

export default async function OrganisationPage(){
 const db=await serverSupabase()
 const {data:{user}}=await db.auth.getUser()
 if(!user)redirect('/login')
 const {data:roles}=await db.from('user_roles').select('role').eq('user_id',user.id).in('role',['hr_admin','hr_admin_limited'])
 if(!roles?.length)return <main className="shell"><h1>Access restricted</h1><p>HR administrator access is required.</p></main>
 const limited=roles.some(r=>r.role==='hr_admin_limited')
 return <Organisation canEdit={!limited}/>
}
