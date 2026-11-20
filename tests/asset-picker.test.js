import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { computed, effectScope, nextTick, onScopeDispose, ref, watch } from 'vue'
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc'
const filename='app/components/AssetPicker.vue', source=fs.readFileSync(filename,'utf8')
const {descriptor,errors}=parse(source,{filename})
assert.deepEqual(errors,[])
compileScript(descriptor,{id:'asset-picker'})
assert.deepEqual(compileTemplate({source:descriptor.template.content,filename,id:'asset-picker'}).errors,[])
function deferred() {let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
const address='0x'+'33'.repeat(20), other='0x'+'44'.repeat(20)
function fixture(t) {
 const calls=[],emits=[],errors=[],pending=[]
 const access={key:ref('wallet:137'),network:ref({tokens:[]}),guard(){},client:()=>({token:requested=>{calls.push(requested);const request=deferred();pending.push(request);return request.promise}})}
 const scope=effectScope()
 t.after(()=>scope.stop())
 const code=descriptor.scriptSetup.content+'\n({ choose, open, verifying, pendingAddress, selectionSource, isSelecting })'
 const picker=scope.run(()=>vm.runInNewContext(code,{defineProps:()=>({access}),defineEmits:()=>((...args)=>emits.push(args)),useI18n:()=>({t:key=>key}),useAppFeedback:()=>({notify:error=>errors.push(error)}),ref,computed,watch,onScopeDispose}))
 picker.open.value=true
 return {picker,access,calls,emits,errors,pending,dispose:()=>scope.stop()}
}
test('preset selection shows immediate busy state and blocks duplicate and alternate clicks',async t=>{
 const f=fixture(t),request=f.picker.choose(address)
 assert.equal(f.picker.verifying.value,true)
 assert.equal(f.picker.isSelecting(address.toUpperCase()),true)
 assert.equal(f.picker.selectionSource.value,'preset')
 await f.picker.choose(address);await f.picker.choose(other)
 assert.deepEqual(f.calls,[address])
 const token={address,symbol:'USDC'};f.pending[0].resolve(token);await request
 assert.equal(f.picker.verifying.value,false)
 assert.equal(f.picker.open.value,false)
 assert.equal(f.emits.length,1);assert.equal(f.emits[0][1],token)
})
test('custom address verification uses its own loading indicator',async t=>{
 const f=fixture(t),request=f.picker.choose(address,'custom')
 assert.equal(f.picker.selectionSource.value,'custom')
 f.pending[0].resolve({address});await request
 assert.equal(f.picker.pendingAddress.value,'')
 assert.equal(f.picker.selectionSource.value,'')
})
test('failed verification clears busy state, keeps the menu open and allows retry',async t=>{
 const f=fixture(t),request=f.picker.choose(address),error={code:'RPC_ERROR'}
 f.pending[0].reject(error);await request
 assert.equal(f.errors[0],error);assert.equal(f.picker.open.value,true);assert.equal(f.picker.verifying.value,false)
 const retry=f.picker.choose(address);assert.equal(f.calls.length,2)
 f.pending[1].resolve({address});await retry
})
test('network changes discard old results without clearing a newer selection',async t=>{
 const f=fixture(t),first=f.picker.choose(address)
 f.access.key.value='wallet:80002';await nextTick()
 assert.equal(f.picker.verifying.value,false)
 const second=f.picker.choose(other)
 f.pending[0].resolve({address});await first
 assert.equal(f.emits.length,0);assert.equal(f.picker.isSelecting(other),true)
 f.pending[1].resolve({address:other});await second
 assert.equal(f.emits.length,1);assert.equal(f.emits[0][1].address,other)
})
test('unmounting ignores late failures and produces no notification',async t=>{
 const f=fixture(t),request=f.picker.choose(address)
 f.dispose();f.pending[0].reject({code:'RPC_ERROR'});await request
 assert.equal(f.errors.length,0);assert.equal(f.emits.length,0)
})
