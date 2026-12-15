'use client'

import {useEffect,useState} from 'react'
import type {FormEvent} from 'react'
import {RECOVERY_ORIGIN} from '../../lib/recovery-url'

export default function ForgotPassword(){
 const [ready,setReady]=useState(false)
 const [email,setEmail]=useState('')
 const [code,setCode]=useState('')
 const [password,setPassword]=useState('')
 const [confirm,setConfirm]=useState('')
 const [phase,setPhase]=useState<'request'|'verify'|'saved'>('request')
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState('')
 const [review,setReview]=useState(false)

 useEffect(()=>{
  if(window.location.origin!==RECOVERY_ORIGIN)window.location.replace(new URL('/forgot-password',RECOVERY_ORIGIN).href)
  else setReady(true)
 },[])

 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault()
  if(busy||!ready)return
  setError('')
  if(phase==='verify'&&password!==confirm){setError('Passwords do not match.');return}
  setBusy(true)
  try{
   const response=await fetch(phase==='request'?'/api/auth/recover':'/api/auth/recover/verify',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(phase==='request'?{email:email.trim()}:{email:email.trim(),code:code.trim(),password})
   })
   const result=await response.json()
   if(!response.ok){setError(result.error??'Could not process the request.');return}
   if(phase==='request'){setCode('');setPhase('verify')}
   else{
    setReview(!!result.needsHrReview)
    setPassword('');setConfirm('');setCode('');setPhase('saved')
   }
  }catch{setError('Could not confirm the request. Check your connection.')}
  finally{setBusy(false)}
 }

 return <main className="login"><section className="panel">
  <div className="eyebrow">SEIDOHR / BANDANA</div>
  <h1>{phase==='request'?'Forgot password?':'Set your password'}</h1>
  {phase==='saved'?<div role="status"><p>Password saved.</p>{review&&<p>Contact HR if your first-login status still needs updating.</p>}</div>:
  <form onSubmit={submit}>
   <label>Registered email<input type="email" autoComplete="email" required maxLength={254} value={email} readOnly={phase==='verify'} onChange={e=>setEmail(e.target.value)} disabled={busy}/></label>
   {phase==='verify'&&<>
    <p>If the email matches an account, check the registered sign-in inbox for the verification code. Also check spam.</p>
    <label>Verification code<input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,10}" required value={code} onChange={e=>setCode(e.target.value)} disabled={busy}/></label>
    <label>New password<input type="password" autoComplete="new-password" minLength={12} maxLength={1024} required value={password} onChange={e=>setPassword(e.target.value)} disabled={busy}/></label>
    <label>Confirm password<input type="password" autoComplete="new-password" required value={confirm} onChange={e=>setConfirm(e.target.value)} disabled={busy}/></label>
   </>}
   {error&&<p role="alert" className="error">{error}</p>}
   <button disabled={busy||!ready}>{busy?'Please wait...':phase==='request'?'Send verification code':'Save password'}</button>
   {phase==='verify'&&<button type="button" className="secondary" disabled={busy} onClick={()=>{setPhase('request');setError('');setCode('');setPassword('');setConfirm('')}}>Request a new code</button>}
  </form>}
  <p className="recovery-help">No access to your registered inbox? Contact HR for help.</p>
  <nav className="recovery-links"><a href="/login">Back to sign in</a></nav>
 </section></main>
}
