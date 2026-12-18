import {redirect} from 'next/navigation'
import {uploadContext} from '../../lib/bulk-upload-server'
import DocumentsLibrary from './library'

export default async function DocumentsPage(){
 const context=await uploadContext()
 if(context.status===401)redirect('/login')
 if(context.status!==200)redirect('/portal')
 return <main className="shell">
  <header><h1>Documents Library</h1><a href="/employees">Employee Directory</a></header>
  <DocumentsLibrary manage/>
 </main>
}
