import {createHash} from 'node:crypto'
import {serviceDb} from './bulk-upload-server'

export async function consumeLimit(key:string,max:number,seconds:number){
 const hash=createHash('sha256').update(key).digest('hex')
 const {data,error}=await serviceDb().rpc('consume_recovery_limit',{p_key:hash,p_max:max,p_seconds:seconds})
 if(error)throw Error('Recovery unavailable')
 return data===true
}
