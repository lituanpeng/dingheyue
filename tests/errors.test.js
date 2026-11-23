import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Interface } from 'ethers'
import abi from '../app/contracts/abi.json' with { type: 'json' }
import en from '../i18n/locales/en.json' with { type: 'json' }
import zh from '../i18n/locales/zh-CN.json' with { type: 'json' }
import { erc20Abi } from '../app/contracts/erc20.js'
import { decodeError } from '../app/contracts/errors.js'
test('all contract errors have bilingual feedback; nested token errors and rejection are decoded',()=>{
 const iface=new Interface([...abi,...erc20Abi])
 for(const fragment of iface.fragments.filter(item=>item.type==='error')) {assert.ok(en.errors[fragment.name],fragment.name);assert.ok(zh.errors[fragment.name],fragment.name)}
 const data=iface.encodeErrorResult('ERC20InsufficientAllowance',['0x0000000000000000000000000000000000000001',0n,1n])
 assert.equal(decodeError({info:{error:{data}}}),'ERC20InsufficientAllowance')
 assert.equal(decodeError({code:4001,info:{error:{data}}}),'REJECTED')
 assert.equal(decodeError({code:4100,message:'The requested account and/or method has not been authorized by the user.'}),'ACCESS_REQUIRED')
})
