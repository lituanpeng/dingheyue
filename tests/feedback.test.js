import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import vm from 'node:vm'
const source=(await fs.readFile(new URL('../app/composables/useAppFeedback.js',import.meta.url),'utf8')).replace(/^import .*$/gm,'').replace('export function useAppFeedback','function useAppFeedback')
function fixture(){
 const app={},calls=[],toasts={value:[]}; let now=10000
 const create=vm.runInNewContext(source+'\nuseAppFeedback',{
  useNuxtApp:()=>app,useToast:()=>({toasts,add:options=>{calls.push(options);return options}}),
  useI18n:()=>({t:key=>key,te:()=>true}),decodeError:error=>error.code,
  Date:{now:()=>now},Map,
 })
 return {create,calls,toasts,advance:ms=>{now+=ms}}
}
test('first toast is immediate; queued duplicates across components are suppressed',()=>{
 const f=fixture(),a=f.create(),b=f.create()
 a.success('Copied'); b.success('Copied'); a.success('Copied')
 assert.equal(f.calls.length,1)
 assert.equal(f.calls[0].title,'Copied')
})
test('repeated clicks extend the quiet period without delaying the first notification',()=>{
 const f=fixture(),feedback=f.create()
 feedback.success('Copied'); f.advance(1400);feedback.success('Copied')
 f.advance(1400);feedback.success('Copied')
 assert.equal(f.calls.length,1)
 f.advance(1500);feedback.success('Copied')
 assert.equal(f.calls.length,2)
 assert.equal(f.calls[0].id,f.calls[1].id)
})
test('a visible identical notification is not re-added after the debounce interval',()=>{
 const f=fixture(),feedback=f.create()
 feedback.success('Copied');f.toasts.value=[{...f.calls[0],open:true}]
 f.advance(2000);feedback.success('Copied')
 assert.equal(f.calls.length,1)
 f.toasts.value=[];f.advance(1500);feedback.success('Copied')
 assert.equal(f.calls.length,2)
})
test('different errors and success messages are not swallowed by another notification',()=>{
 const f=fixture(),feedback=f.create()
 feedback.success('Copied');feedback.notify({code:'COPY_FAILED'});feedback.notify({code:'ACCESS_REQUIRED'});feedback.notify({code:'COPY_FAILED'})
 assert.equal(f.calls.length,3)
 assert.equal(f.calls[1].description,'errors.COPY_FAILED')
})
test('notification debounce state is isolated between app instances',()=>{
 const a=fixture(),b=fixture()
 a.create().success('Copied'); b.create().success('Copied')
 assert.equal(a.calls.length,1);assert.equal(b.calls.length,1)
})
