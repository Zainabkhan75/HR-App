import {serverSupabase} from '../../../lib/server'
import {serviceDb} from '../../../lib/bulk-upload-server'
import {sameOriginRequest} from '../../../lib/signin-server'

const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}
const fail=(error:string,status=400)=>Response.json({error},{status,headers})
const extensions=['pdf','docx','xlsx','pptx','png','jpg','jpeg','txt','csv']
const extension=(name:string)=>name.split('.').pop()?.toLowerCase()??''

async function access(manage:boolean){
 const db=await serverSupabase()
 const {data:{user},error}=await db.auth.getUser()
 if(error||!user)return null
 if(manage){
  const account=await serviceDb().from('employee_accounts').select('is_active,must_change_password,employees(employment_state)').eq('user_id',user.id).maybeSingle()
  if(account.error)return null
  if(account.data){
   const linked=account.data.employees
   const person=Array.isArray(linked)?linked[0]:linked
   if(!account.data.is_active||account.data.must_change_password||person?.employment_state!=='active')return null
  }
  const roles=await db.from('user_roles').select('role').eq('user_id',user.id).in('role',['hr_admin','hr_admin_limited'])
  return roles.data?.length?user.id:null
 }
 const summary=await db.rpc('my_employee_summary')
 const employee=summary.data?.[0]
 return employee?.employment_state==='active'&&!employee.must_change_password?user.id:null
}

export async function GET(request:Request){
 const params=new URL(request.url).searchParams
 const manage=params.get('manage')==='1'
 if(!await access(manage))return fail('Sign in with an authorised account.',403)
 const id=params.get('id')
 const db=serviceDb()
 if(!id){
  const query=db.from('shared_documents').select('id,title,category,filename,revision,updated_at,archived')
   .order('category').order('title')
  if(!manage)query.eq('archived',false)
  const {data,error}=await query
  if(error)return fail('Could not load documents.',503)
  return Response.json(data,{headers})
 }
 const {data,error}=await db.from('shared_documents').select('filename,content_base64')
  .eq('id',id).eq('revision',params.get('revision')??'').eq('archived',false).maybeSingle()
 if(error||!data)return fail('This version is unavailable. Refresh Documents Library.',404)
 const preview=extension(data.filename)==='pdf'&&!params.has('download')
 return new Response(new Uint8Array(Buffer.from(data.content_base64,'base64')),{headers:{
  ...headers,'Content-Type':preview?'application/pdf':'application/octet-stream',
  'Content-Disposition':(preview?'inline':'attachment')+"; filename*=UTF-8''"+encodeURIComponent(data.filename).replace(/'/g,'%27')
 }})
}

export async function POST(request:Request){
 if(!sameOriginRequest(request))return fail('Request denied.',403)
 const actor=await access(true)
 if(!actor)return fail('HR administrator access required.',403)
 if(Number(request.headers.get('content-length'))>3500000)return fail('Maximum file size is 3 MB.',413)
 const form=await request.formData()
 const id=String(form.get('id')??'')
 const revision=String(form.get('revision')??'')
 const archive=form.get('action')==='archive'
 if(archive&&!id)return fail('Select a document.')
 const changes:Record<string,unknown>={updated_by:actor,updated_at:new Date().toISOString(),revision:crypto.randomUUID(),archived:archive}
 if(!archive){
  const title=String(form.get('title')??'').trim()
  const category=String(form.get('category')??'').trim()
  const file=form.get('file')
  if(!title||title.length>120||!category||category.length>60)return fail('Enter a title and category.')
  if(!(file instanceof File)||!file.size||file.size>3145728||!extensions.includes(extension(file.name)))
   return fail('Choose a supported file up to 3 MB.')
  const bytes=Buffer.from(await file.arrayBuffer())
  if(extension(file.name)==='pdf'&&bytes.toString('ascii',0,5)!=='%PDF-')return fail('Choose a valid PDF.')
  Object.assign(changes,{title,category,filename:file.name,content_base64:bytes.toString('base64')})
 }
 const table=serviceDb().from('shared_documents')
 const operation=id?table.update(changes).eq('id',id).eq('revision',revision).eq('archived',false):table.insert(changes)
 const {data,error}=await operation.select('id').maybeSingle()
 if(error?.code==='23505')return fail('This title already exists in the category. Use Replace.',409)
 if(error)return fail('Could not save the document.',503)
 if(!data)return fail('The document changed. Refresh before trying again.',409)
 return Response.json({ok:true},{headers})
}
