import {NextResponse} from 'next/server'
import {resolveSigninEmail,sameOriginRequest} from '../../../../lib/signin-server'
import {validLoginEmail} from '../../../../lib/login-email'
import {serviceDb} from '../../../../lib/bulk-upload-server'
import {consumeLimit} from '../../../../lib/recovery-code-server'
import {EMAIL_FROM} from '../../../../lib/employee-emails'

export async function POST(request:Request){
 if(!sameOriginRequest(request))return NextResponse.json({error:'Request not allowed.'},{status:403})
 let email:unknown
 try{email=(await request.json()).email}catch{return NextResponse.json({error:'Enter a valid email.'},{status:400})}
 if(!validLoginEmail(email))return NextResponse.json({error:'Enter a valid email.'},{status:400})
 try{
  const canonical=await resolveSigninEmail(email as string)
  if(!await consumeLimit('send:'+String(canonical??email).toLowerCase(),3,900))
   return NextResponse.json({error:'Too many requests. Please wait 15 minutes.'},{status:429})
  if(canonical){
   const key=process.env.RESEND_API_KEY
   if(!key)throw Error('Email unavailable')
   const {data,error}=await serviceDb().auth.admin.generateLink({type:'recovery',email:canonical})
   if(error||!data.properties?.email_otp)throw Error('Recovery unavailable')
   const response=await fetch('https://api.resend.com/emails',{
    method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({from:EMAIL_FROM,to:[canonical],subject:'Bandana HR App password code',
     text:'Your Bandana HR App password verification code is '+data.properties.email_otp+'.\n\nEnter this code on the HR App password reset page. If you did not request it, disregard this email.'}),
    signal:AbortSignal.timeout(15000)
   })
   if(!response.ok)throw Error('Email unavailable')
  }
  return NextResponse.json({ok:true})
 }catch{return NextResponse.json({error:'Recovery is temporarily unavailable. Please try again later.'},{status:503})}
}
