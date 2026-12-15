import {LOGIN_URL,sendEmailBatch} from '../../../../../lib/employee-emails'
import {NextResponse} from 'next/server'
import {sameOriginRequest} from '../../../../../lib/signin-server'
import {uploadContext,serviceDb} from '../../../../../lib/bulk-upload-server'
import {provisionEmployeeLogin} from '../../../../../lib/employee-login-server'
import {validLoginEmail} from '../../../../../lib/login-email'
export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store','Vary':'Cookie'}
export async function POST(request:Request){
 if(!sameOriginRequest(request))return NextResponse.json({error:'Request not allowed'},{status:403,headers})
 const ctx=await uploadContext()
 if(ctx.status!==200)return NextResponse.json({error:ctx.status===401?'Sign in required':'HR administrator access required'},{status:ctx.status,headers})
 try{
  const input=await request.json()
  if(typeof input.employee_id!=='string'||!/^[0-9a-f-]{36}$/i.test(input.employee_id))return NextResponse.json({error:'Select a valid employee'},{status:400,headers})
  const db=serviceDb()
  if(typeof input.confirmed_email!=='string'){
   const {data,error}=await db.rpc('propose_employee_login_email',{p_employee:input.employee_id})
   if(error)throw Error('Could not check the proposed email')
   return NextResponse.json({proposal:data},{headers})
  }
  if(!validLoginEmail(input.confirmed_email))throw Error('Confirm a valid proposed email')
  const result=await provisionEmployeeLogin(db,input.employee_id,ctx.user.id,input.confirmed_email)
  let welcomeStatus='uncertain'
  try{
   const setupUrl=new URL('/forgot-password',LOGIN_URL).href
   const delivery=await sendEmailBatch({
    id:'welcome/'+crypto.randomUUID(),
    subject:'Welcome to Bandana | Your HR App login',
    body:`Dear {{name}},\n\nWelcome to Bandana. Your HR App login is ready.\n\nEmployee ID: {{employee_id}}\nSign-in email: ${result.username}\n\nTo set your password, open ${setupUrl} and enter your sign-in email. Enter the verification code sent to your inbox and choose your password. Once signed in, please complete your employee profile.\n\nRegards,\nHR Team\nBandana`,
    reply_to:ctx.user.email!,
    recipients:[{id:input.employee_id,employee_no:String(result.employee_no),name:result.full_name,email:result.username,department:'',source:'Sign-in email',reason:''}]
   },process.env.RESEND_API_KEY??'')
   welcomeStatus=delivery.status
  }catch{welcomeStatus=process.env.RESEND_API_KEY?'uncertain':'failed'}
  return NextResponse.json({...result,email_sent:welcomeStatus==='accepted',welcomeStatus},{headers})
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Login creation failed'},{status:409,headers})}
}
