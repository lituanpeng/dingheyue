import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reactive } from 'vue'
import { scanOrders, loadIndex, indexedOrders, indexKey, setScanStart } from '../app/contracts/indexer.js'
import { getPactInterface } from '../app/contracts/client.js'
import { writeRecord, readRecord, updateRecord } from '../app/contracts/storage.js'
import { ZeroAddress } from 'ethers'
const wallet='0x0000000000000000000000000000000000000001'
const network={chainId:555,pactLock:{address:'0x0000000000000000000000000000000000000002',deploymentBlock:10},rpcPolicy:{confirmations:2,overlap:2,scanChunk:10}}
const event=(n,id='a')=>({ ...getPactInterface().encodeEventLog(getPactInterface().getEvent('OrderCreated'),['0x'+id.repeat(64),wallet,ZeroAddress,0,ZeroAddress,0n,1n,1n]),blockNumber:n,blockHash:'hash'+n,transactionHash:'tx'+n,index:0 })
test('persisted Vue/Pinia records are plain snapshots and support atomic updates',async()=>{
 const record=reactive({logs:[{id:'one'}],cursor:10})
 await writeRecord('reactive',record)
 record.cursor=99
 assert.equal((await readRecord('reactive')).cursor,10)
 await updateRecord('reactive',saved=>({...saved,logs:[...saved.logs,{id:'two'}]}))
 assert.equal((await readRecord('reactive')).logs.length,2)
})
test('scan checkpoints recover from range limits, failure, overlap and checkpoint reorg',async()=>{
 let hashSuffix='',fail=false, ranges=[],target=25,logs=[event(12),event(23,'b')]
 const client={network,guard(){},provider:{
  async getBlock(n){return{number:n==='finalized'?target:n,hash:'hash'+n+hashSuffix}},
  async getBlockNumber(){return target+2},
  async getLogs(filter){
   ranges.push([filter.fromBlock,filter.toBlock])
   if(filter.toBlock-filter.fromBlock>3)throw Error('block range limit')
   if(fail&&filter.fromBlock>=20)throw Error('upstream down')
   return logs.filter(log=>log.blockNumber>=filter.fromBlock&&log.blockNumber<=filter.toBlock)
  }
 }}
 fail=true
 await assert.rejects(()=>scanOrders(client,wallet),/upstream down/)
 const partial=await loadIndex(network,wallet)
 assert.ok(partial.cursor>=19&&partial.cursor<25)
 fail=false;ranges=[]
 const first=await scanOrders(client,wallet)
 assert.equal(first.cursor,25);assert.equal(indexedOrders(first).length,2)
 assert.ok(ranges[0][0]>=partial.cursor-1)
 const second=await scanOrders(client,wallet)
 assert.equal(second.logs.length,2)
 // Deep reorg: reset the checkpoint and discard orphan history, even with a lower finalized head.
 hashSuffix='new';target=15;logs=[]
 const reset=await scanOrders(client,wallet)
 assert.equal(reset.cursor,15);assert.equal(reset.cursorHash,'hash15new');assert.deepEqual(reset.logs,[])
 assert.equal((await readRecord(indexKey(network,wallet))).cursor,15)
})

function checkpointFixture(chainId) {
 const scoped={...network,chainId},ranges=[],blocks=[]
 let head=35,finalized=30,reorg=false
 const client={network:scoped,guard(){},provider:{
  async getBlock(n){blocks.push(n);const number=n==='latest'?head:n==='finalized'?finalized:n;return{number,hash:'hash'+number+(reorg?'new':'')}},
  async getBlockNumber(){return head},
  async getLogs(filter){ranges.push([filter.fromBlock,filter.toBlock]);return []},
 }}
 return {client,ranges,blocks,setHead(n){head=n},setFinalized(n){finalized=n},reorg(){reorg=true}}
}

test('custom starting block is inclusive, persists and bounds every overlap scan',async()=>{
 const f=checkpointFixture(556)
 const original={cursor:25,cursorHash:'hash25',logs:[{key:'existing',orderId:'old',type:'created',blockNumber:12}],target:25}
 await writeRecord(indexKey(f.client.network,wallet),original)
 const reset=await setScanStart(f.client,wallet,{startBlock:'23'})
 assert.equal(reset.cursor,22);assert.equal(reset.scanFrom,23)
 assert.equal(reset.logs.length,1);assert.equal(f.ranges.length,0)
 await scanOrders(f.client,wallet)
 assert.equal(f.ranges[0][0],23)
 assert.equal((await loadIndex(f.client.network,wallet)).scanFrom,23)
 await scanOrders(f.client,wallet)
 assert.ok(f.ranges.every(([from])=>from>=23))
})

test('skipping to latest sends no log requests and resumes after the saved latest block',async()=>{
 const f=checkpointFixture(557)
 const skipped=await setScanStart(f.client,wallet,{latest:true})
 assert.equal(skipped.cursor,35);assert.equal(skipped.scanFrom,36)
 assert.deepEqual(f.blocks,['latest']);assert.deepEqual(f.ranges,[])
 // Finalized head still trails the explicitly skipped latest block.
 await scanOrders(f.client,wallet)
 assert.deepEqual(f.ranges,[])
 f.setHead(40);f.setFinalized(38)
 const synced=await scanOrders(f.client,wallet)
 assert.equal(f.ranges[0][0],36);assert.equal(synced.cursor,38)
 f.reorg();await scanOrders(f.client,wallet)
 assert.ok(f.ranges.every(([from])=>from>=36))
})

test('invalid scan start input does not replace saved progress',async()=>{
 const f=checkpointFixture(558)
 const saved=await setScanStart(f.client,wallet,{startBlock:'15'})
 for(const startBlock of ['','-1','9','10.5','1e2','Infinity','9007199254740993','37']){
  await assert.rejects(setScanStart(f.client,wallet,{startBlock}),{code:'INVALID_SCAN_BLOCK'})
  assert.deepEqual(await loadIndex(f.client.network,wallet),saved)
 }
})

test('checkpoint failures and wallet changes do not advance the stored cursor',async()=>{
 const f=checkpointFixture(559)
 const saved=await setScanStart(f.client,wallet,{startBlock:'15'})
 f.client.provider.getBlock=async()=>{throw Error('RPC down')}
 await assert.rejects(setScanStart(f.client,wallet,{latest:true}),/RPC down/)
 assert.deepEqual(await loadIndex(f.client.network,wallet),saved)
 let valid=true
 const client={...f.client,guard(){if(!valid)throw Object.assign(Error('changed'),{code:'SESSION_CHANGED'})},provider:{async getBlock(){valid=false;return{number:35,hash:'hash35'}}}}
 await assert.rejects(setScanStart(client,wallet,{latest:true}),{code:'SESSION_CHANGED'})
 assert.deepEqual(await loadIndex(f.client.network,wallet),saved)
})
