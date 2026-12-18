import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import ts from 'typescript'

const nodeRequire=createRequire(import.meta.url)
function load(path,overrides={}){const source=readFileSync(new URL(path,import.meta.url),'utf8'),compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,module={exports:{}};new Function('require','module','exports',compiled)((name)=>overrides[name]??nodeRequire(name),module,module.exports);return module.exports}
const config=load('../app/employees/field-config.ts')
const monthly=load('../lib/monthly-payroll.ts',{'../app/employees/field-config':config})
const bulk=load('../lib/bulk-upload.ts',{'../app/employees/field-config':config,'./monthly-payroll':monthly})

test('monthly payroll binds every row to one month and retains explicit zero allowances',async()=>{
 const ExcelJS=nodeRequire('exceljs'),book=new ExcelJS.Workbook()
 const sheet=book.addWorksheet('Payroll')
 sheet.getRow(5).values=['Payroll Month',...config.payrollFields]
 sheet.getRow(6).values=['2026-10','100001','Existing Person',null,null,null,31,1000,1000,null,null,null,null,null,0,null,null,null,null,1000]
 const bytes=()=>book.xlsx.writeBuffer()
 const rows=await monthly.readMonthlyPayroll(await bytes(),'2026-10')
 assert.equal(rows[0].fields.fuel_allowance_vehicle_allow,'0')
 assert.equal(rows[0].fields.total_compensation_rs,undefined)
 assert.equal(rows[0].netCents,100000)
 await assert.rejects(monthly.readMonthlyPayroll(await bytes(),'2026-11'),/month differs/)
 sheet.getCell('B6').value=null
 await assert.rejects(monthly.readMonthlyPayroll(await bytes(),'2026-10'),/Employee ID and name are required/)
})
const snapshot={employees:[{id:'e1',employee_no:'100001',full_name:'Existing Person',designation:'Advisor',department:null,reports_to_text:null,location:null,record_status:null,source_note:null,updated_at:'2026-10-28T10:00:00Z'}],details:[{employee_id:'e1',profile:{mobile:'03000000000',bank_account_number:'000123'},payroll_aug_2026:{payroll_fixed_salary_aug_2026_pkr:'80000'},updated_at:'2026-10-28T10:00:00Z'}]}

test('composite template prefills latest values and keeps current-data reference sheets',async()=>{
 const bytes=await bulk.template(snapshot),ExcelJS=nodeRequire('exceljs'),book=new ExcelJS.Workbook();await book.xlsx.load(bytes)
 const upload=book.getWorksheet('Employees'),current=book.getWorksheet('Current data')
 assert.equal(upload.getCell('A3').value,'100001')
 assert.equal(upload.getCell('B3').value,'NO')
 const headers=upload.getRow(2).values
 const bankColumn=headers.indexOf('Profile | Bank Account Number')
 assert.ok(bankColumn>0)
 assert.equal(upload.getRow(3).getCell(bankColumn).value,'000123')
 assert.equal(current.getRow(3).getCell(bankColumn).value,'000123')
 const parsed=await bulk.parseWorkbook(Buffer.from(bytes),bulk.fieldsFor(snapshot))
 const planned=bulk.planUpload(parsed,snapshot,bulk.fieldsFor(snapshot))[0]
 assert.equal(planned.fill+planned.overwrite+planned.skipped,0)
})
test('NO fills blanks and skips existing values; YES replaces only entered fields',()=>{
 const fields=bulk.fieldsFor(snapshot)
 const row={employeeNo:'100001',name:'Existing Person',replace:false,core:{full_name:'Existing Person',location:'Retail'},profile:{mobile:'03111111111'},payroll:{},family:[]}
 const no=bulk.planUpload([row],snapshot,fields)[0]
 assert.equal(no.fill,1);assert.equal(no.overwrite,0);assert.equal(no.skipped,1)
 assert.deepEqual(no.core,{location:'Retail'});assert.deepEqual(no.profile,{})
 const yes=bulk.planUpload([{...row,replace:true}],snapshot,fields)[0]
 assert.equal(yes.fill,1);assert.equal(yes.overwrite,1);assert.equal(yes.profile.mobile,'03111111111')
})
test('parser rejects formula cells and duplicate employee IDs',async()=>{
 const ExcelJS=nodeRequire('exceljs'),book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Employees')
 sheet.addRow(['Instruction']);sheet.addRow(['Employee ID','Replace existing values? (YES/NO)','Employee Name','Location'])
 sheet.addRow(['100001','NO','Existing Person',{formula:'1+1',result:2}])
 const first=Buffer.from(await book.xlsx.writeBuffer());await assert.rejects(()=>bulk.parseWorkbook(first,bulk.fieldsFor(snapshot)),/Unsupported cell/)
 sheet.getCell('D3').value='Advisor';sheet.addRow(['100001','NO','Existing Person',''])
 const second=Buffer.from(await book.xlsx.writeBuffer());await assert.rejects(()=>bulk.parseWorkbook(second,bulk.fieldsFor(snapshot)),/appears more than once/)
})
test('family additions require complete spouse details and consecutive child numbers',()=>{
 const base={employeeNo:'100001',name:'Existing Person',replace:false,core:{full_name:'Existing Person'},profile:{},payroll:{},family:[{type:'Spouse',childNumber:0,replace:false,values:{full_name:'Partner',age:'30',cnic:'1234567890123'}}]}
 const spouse=bulk.planUpload([base],snapshot,bulk.fieldsFor(snapshot))[0]
 assert.equal(spouse.family.length,1);assert.equal(spouse.fill,3)
 assert.throws(()=>bulk.planUpload([{...base,family:[{type:'Child',childNumber:2,replace:false,values:{full_name:'Child',age:'5'}}]}],snapshot,bulk.fieldsFor(snapshot)),/consecutive/)
 assert.throws(()=>bulk.planUpload([{...base,family:[{type:'Spouse',childNumber:0,replace:false,values:{full_name:'Partner',age:'30'}}]}],snapshot,bulk.fieldsFor(snapshot)),/CNIC/)
})
test('family worksheet rows match employee ID and parse into the same upload',async()=>{
 const ExcelJS=nodeRequire('exceljs'),book=new ExcelJS.Workbook();await book.xlsx.load(await bulk.template(snapshot))
 const family=book.getWorksheet('Family');family.getRow(3).values=['100001','Existing Person','Child',1,'NO','Young Person',5,'','']
 const rows=await bulk.parseWorkbook(Buffer.from(await book.xlsx.writeBuffer()),bulk.fieldsFor(snapshot))
 assert.equal(rows[0].family.length,1)
 assert.equal(rows[0].family[0].values.full_name,'Young Person')
})
test('data without an employee ID is rejected instead of silently skipped',async()=>{
 const ExcelJS=nodeRequire('exceljs'),book=new ExcelJS.Workbook();await book.xlsx.load(await bulk.template(snapshot))
 const sheet=book.getWorksheet('Employees'),row=sheet.addRow([]);row.getCell(2).value='NO';row.getCell(3).value='UPDATE';row.getCell(5).value='New Person'
 const bytes=Buffer.from(await book.xlsx.writeBuffer())
 await assert.rejects(()=>bulk.parseWorkbook(bytes,bulk.fieldsFor(snapshot)),/Employee ID is required/)
})

test('NEW rows keep ID blank, link family by reference and ignore replacement flag',async()=>{
 const ExcelJS=nodeRequire('exceljs'),book=new ExcelJS.Workbook();await book.xlsx.load(await bulk.template(snapshot))
 const sheet=book.getWorksheet('Employees'),headers=sheet.getRow(2).values,row=sheet.addRow([])
 const put=(name,value)=>{row.getCell(headers.indexOf(name)).value=value}
 put('Employee ID','');put('Action (NEW/UPDATE)','NEW');put('Upload reference','NEW-01')
 put('Employee Name','Entirely New Person');put('Position ID','1')
 book.getWorksheet('Family').addRow(['','Entirely New Person','Child',1,'','Child',5,'','','NEW-01'])
 const parsed=await bulk.parseWorkbook(Buffer.from(await book.xlsx.writeBuffer()),bulk.fieldsFor(snapshot))
 const added=parsed.find(r=>r.action==='NEW');assert.equal(added.reference,'NEW-01');assert.equal(added.employeeNo,'');assert.equal(added.family.length,1)
 const planned=bulk.planUpload(parsed,snapshot,bulk.fieldsFor(snapshot));assert.equal(planned.at(-1).action,'NEW');assert.ok(planned.at(-1).fill>=3)
})
test('NEW duplicate name, CNIC and email are held, including duplicates within the upload',()=>{
 const fields=bulk.fieldsFor(snapshot),fresh={action:'NEW',reference:'NEW-01',employeeNo:'',name:'New Person',replace:true,core:{full_name:'New Person',position_id:'1',designation:'Advisor',location:'Retail'},profile:{},payroll:{},family:[]}
 assert.throws(()=>bulk.planUpload([{...fresh,name:'Existing Person',core:{...fresh.core,full_name:'Existing Person'}}],snapshot,fields),/Possible duplicate/)
 const identity={...snapshot,details:[{...snapshot.details[0],profile:{email:'staff@example.com',cnic_passport:'1234567890123'}}]}
 for(const profile of [{personal_email:'staff@example.com'},{cnic_passport:'12345-6789012-3'}])assert.throws(()=>bulk.planUpload([{...fresh,profile}],identity,fields),/Possible duplicate/)
 assert.throws(()=>bulk.planUpload([fresh,{...fresh,reference:'NEW-02'}],snapshot,fields),/Possible duplicate/)
 assert.throws(()=>bulk.planUpload([{...fresh,core:{full_name:'New Person'}}],snapshot,fields),/required/)
})
test('NEW rows reject supplied IDs and UPDATE keeps mandatory YES/NO',async()=>{
 const ExcelJS=nodeRequire('exceljs'),book=new ExcelJS.Workbook();await book.xlsx.load(await bulk.template(snapshot))
 const sheet=book.getWorksheet('Employees');sheet.getCell('C3').value='NEW'
 await assert.rejects(async()=>bulk.parseWorkbook(Buffer.from(await book.xlsx.writeBuffer()),bulk.fieldsFor(snapshot)),/leave Employee ID blank/)
 sheet.getCell('C3').value='UPDATE';sheet.getCell('B3').value=''
 await assert.rejects(async()=>bulk.parseWorkbook(Buffer.from(await book.xlsx.writeBuffer()),bulk.fieldsFor(snapshot)),/choose YES or NO/)
})

test('status and credential settings require explicit reviewed values',()=>{
 const current={...snapshot,employees:[{...snapshot.employees[0],employment_state:'active'}],accounts:[{employee_id:'e1',user_id:'u1',username:'old@example.com',login_email:'old@example.com',is_active:true,must_change_password:false}]}
 const base={employeeNo:'100001',name:'Existing Person',replace:true,core:{},profile:{},payroll:{},family:[]}
 const plan=control=>bulk.planUpload([{...base,control}],current,bulk.fieldsFor(current))[0]
 assert.throws(()=>plan({employment_state:'inactive'}),/Deactivation requires/)
 const inactive=plan({employment_state:'inactive',leaving_date:'2026-11-17',status_reason:'Employee left'})
 assert.equal(inactive.control.employment_state,'inactive')
 assert.throws(()=>plan({login_email:'new@example.com'}),/Confirm ownership/)
 assert.equal(plan({login_email:'new@example.com',email_verified:'YES'}).control.login_email,'new@example.com')
 assert.throws(()=>plan({account_active:'maybe'}),/YES or NO/)
 assert.throws(()=>plan({marital_status:'Other'}),/Single, Married, Divorced or Widowed/)
 assert.equal(plan({credential_action:'RESET'}).control.credential_action,'RESET')
 const unchanged=plan({employment_state:'active',login_email:'old@example.com',account_active:'YES',must_change_password:'NO'})
 assert.equal(unchanged.fill+unchanged.overwrite,0)
})

test('legacy hierarchy columns cannot change assignment during upload',async()=>{
 const fields=bulk.fieldsFor(snapshot)
 const legacy=['Designation','Sub-department','Reports To','Profile | Line Manager Employee ID']
 assert.ok(legacy.every(header=>!fields.some(field=>field.header===header)))
 const book=new (nodeRequire('exceljs').Workbook)(),sheet=book.addWorksheet('Employees')
 sheet.addRow(['Instructions'])
 sheet.addRow(['Employee ID','Replace existing values? (YES/NO)','Employee Name','Position ID',...legacy])
 sheet.addRow(['100001','YES','Existing Person','999','Other title','Other department','Other manager','999999'])
 const rows=await bulk.parseWorkbook(Buffer.from(await book.xlsx.writeBuffer()),fields)
 assert.deepEqual(rows[0].core,{full_name:'Existing Person',position_id:'999'})
 assert.deepEqual(rows[0].profile,{})
 assert.throws(()=>bulk.planUpload(rows,{...snapshot,positionIds:[1]},fields),/Invalid Position ID/)
})

test('workbook uses assigned classification and ignores legacy manager values',async()=>{
 const sample={...snapshot,employees:[{...snapshot.employees[0],position_id:72,designation:'Merchandiser'}],assignments:[{id:72,position:'Merchandiser',designation:'Executive'}]}
 const keys=['legacy_reports_to_text','reported_manager_name','reported_manager_designation']
 sample.details=[{...snapshot.details[0],profile:Object.fromEntries(keys.map(k=>[k,'old']))}]
 const fields=bulk.fieldsFor(sample)
 const book=new (nodeRequire('exceljs').Workbook)()
 await book.xlsx.load(await bulk.template(sample))
 for(const name of ['Employees','Current data']){
  const sheet=book.getWorksheet(name),headers=sheet.getRow(2).values
  for(const [header,value] of [['Position','Merchandiser'],['Designation','Executive'],['Employees Payroll Details | Designation','Executive']])assert.equal(sheet.getCell(3,headers.indexOf(header)).value,value)
 }
 const sheet=book.getWorksheet('Employees')
 for(const key of keys){
  const header='Profile | '+key.replaceAll('_',' ')
  assert.ok(!fields.some(f=>f.header===header))
  const col=sheet.columnCount+1
  sheet.getCell(2,col).value=header
  sheet.getCell(3,col).value='conflicting manager'
 }
 const [row]=await bulk.parseWorkbook(Buffer.from(await book.xlsx.writeBuffer()),fields)
 for(const key of keys)assert.ok(!(key in row.profile))
 assert.ok(fields.some(f=>f.key==='previous_designation'))
})
