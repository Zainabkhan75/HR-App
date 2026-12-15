import {NextResponse} from 'next/server'
import {serverSupabase} from '../../../../../lib/server'
import {resolveSigninEmail,sameOriginRequest} from '../../../../../lib/signin-server'
import {validLoginEmail} from '../../../../../lib/login-email'
import {consumeLimit} from '../../../../../lib/recovery-code-server'

export async function POST(request:Request){
 if(!sameOriginRequest(request))return NextResponse.json({error:'Request not allowed.'},{status:403})
 let input:{email?:unknown;code?:unknown;password?:unknown}
 try{input=await request.json()}catch{return NextResponse.json({error:'Invalid request.'},{status:400})}
 if(!validLoginEmail(input.email)||typeof input.code!=='string'||!/^\d{6,10}$/.test(input.code)||typeof input.password!=='string'||input.password.length<12||input.password.length>1024)
  return NextResponse.json({error:'Enter the code and a password of at least 12 characters.'},{status:400})
 try{
  const canonical=await resolveSigninEmail(input.email as string)
  if(!await consumeLimit('verify:'+String(canonical??input.email).toLowerCase(),5,900))
   return NextResponse.json({error:'Too many attempts. Please wait 15 minutes.'},{status:429})
  if(!canonical)return NextResponse.json({error:'Invalid or expired code.'},{status:400})
  const db=await serverSupabase()
  const {data,error}=await db.auth.verifyOtp({email:canonical,token:input.code,type:'recovery'})
  if(error||!data.session)return NextResponse.json({error:'Invalid or expired code. Request a new code if needed.'},{status:400})
  const {error:updateError}=await db.auth.updateUser({password:input.password})
  if(updateError)return NextResponse.json({error:'Password could not be saved. Request a new code and try again.'},{status:400})
  const {error:flagError}=await db.rpc('confirm_password_changed')
  return NextResponse.json({ok:true,needsHrReview:!!flagError})
 }catch{return NextResponse.json({error:'Could not confirm the reset. Try signing in with your new password.'},{status:503})}
}
