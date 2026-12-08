import{decodeCpiEvent,cpiCreationEvents}from'./cpi-events.js';
import anchor from'@coral-xyz/anchor';import{idl,programId}from'./pump.js';import{getCreationTransaction,verifyCreation}from'./verify-creation.js';import{pool,retry,log,errorCode}from'./db.js';
export type DecodeFailure={signature:string;slot:number;code:string};
const refuse=(code:string):never=>{throw Object.assign(new Error(code),{code});};
// Only complete RPC instruction lists can establish the absence of a creation.
// Discriminators come from the installed official IDL; no account layout guesses.
export function inspectCreationInstructions(tx:Record<string,any>,slot:number,signature?:string){
 if(!['legacy',0,1].includes(tx.version)||tx.slot!==slot||!tx.meta||tx.meta.err!==null)refuse('TX_UNVERIFIED');
 if(signature&&(!Array.isArray(tx.transaction?.signatures)||!tx.transaction.signatures.includes(signature)))refuse('TX_SIGNATURE_MISMATCH');
 const message=tx.transaction?.message;
 if(!Array.isArray(message?.accountKeys)||!message.accountKeys.every((k:unknown)=>typeof k==='string')||!Array.isArray(message.instructions)||!Array.isArray(tx.meta.innerInstructions))refuse('INSTRUCTION_LIST_INCOMPLETE');
 const loaded=tx.meta.loadedAddresses;
 if(message.addressTableLookups?.length&&(!Array.isArray(loaded?.writable)||!Array.isArray(loaded?.readonly)))refuse('LOADED_ADDRESSES_MISSING');
 const keys=[...message.accountKeys,...(loaded?.writable??[]),...(loaded?.readonly??[])];
 const instructions=[...message.instructions];
 for(const group of tx.meta.innerInstructions){if(!Array.isArray(group.instructions))refuse('INNER_INSTRUCTIONS_INCOMPLETE');instructions.push(...group.instructions);}
 let hasCreation=false,pumpInstructions=0,creationInstructions=0;
 for(const ix of instructions){if(!Number.isSafeInteger(ix.programIdIndex)||ix.programIdIndex<0||typeof keys[ix.programIdIndex]!=='string')refuse('PROGRAM_INDEX_INVALID');if(keys[ix.programIdIndex]!==programId)continue;
  pumpInstructions++;if(typeof ix.data!=='string')refuse('INSTRUCTION_DATA_MISSING');
  let bytes:Uint8Array;try{bytes=anchor.utils.bytes.bs58.decode(ix.data);}catch{return refuse('INSTRUCTION_DATA_INVALID');}
  const cpi=decodeCpiEvent(bytes);if(cpi){if(cpi.name==='CreateEvent')hasCreation=true;continue;}
  const definition=idl.instructions.find(i=>Buffer.from(i.discriminator).equals(Buffer.from(bytes).subarray(0,8)));
  if(!definition)return refuse('UNKNOWN_PUMP_INSTRUCTION');
  if(['create','create_v2'].includes(definition.name)){hasCreation=true;creationInstructions++;}
 }
 if(!pumpInstructions)refuse('PUMP_INSTRUCTION_NOT_FOUND');
 return{hasCreation,instructionCount:instructions.length,pumpInstructions,creationInstructions};
}
function budget(value:string|undefined,fallback:number){const n=Number(value??fallback);return Number.isSafeInteger(n)&&n>=0?n:fallback;}
export function createDecodeRecovery(database=pool,fetchTransaction=getCreationTransaction,limits={daily:budget(process.env.DECODE_RECOVERY_DAILY_LIMIT,1000),minute:budget(process.env.DECODE_RECOVERY_PER_MINUTE,30)},clock=Date.now,onRecoveredLaunch?:(event:ReturnType<typeof cpiCreationEvents>[number],signature:string,slot:number,transaction:Record<string,any>)=>Promise<void>){
 let minute=-1,used=0;
 return async(failure:DecodeFailure)=>{
  const row=await retry(()=>database.query('INSERT INTO core.gaps(reason,start_slot,end_slot) VALUES($1,$2,$2) RETURNING id',[`decode_failure:${failure.code}:${failure.signature}`,failure.slot]));const id=row.rows[0].id;
  const currentMinute=Math.floor(clock()/60000);if(minute!==currentMinute){minute=currentMinute;used=0;}
  if(used>=limits.minute){log('decode_recovery_budget_pause',{scope:'minute'});return;}
  const count=await retry(()=>database.query("SELECT count(*)::int AS attempts FROM core.gaps WHERE reason LIKE 'decode_failure_rpc_checked:%' AND detected_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'"));
  if(Number(count.rows[0]?.attempts??0)>=limits.daily){log('decode_recovery_budget_pause',{scope:'day'});return;}
  used++;await retry(()=>database.query('UPDATE core.gaps SET reason=$2 WHERE id=$1',[id,'decode_failure_rpc_checked:'+failure.signature]));
  try{const tx=await fetchTransaction(failure.signature);const inspected=inspectCreationInstructions(tx,failure.slot,failure.signature);
   if(inspected.hasCreation){
    const events=cpiCreationEvents(tx);
    if(!onRecoveredLaunch||!inspected.creationInstructions||events.length!==inspected.creationInstructions){log('decode_recovery_creation_unresolved',{signature:failure.signature,slot:failure.slot});return;}
    const verified=events.map(event=>({event,verification:verifyCreation(tx,event.data,failure.slot)}));
    for(const{event,verification}of verified)await onRecoveredLaunch({...event,variant:verification.variant},failure.signature,failure.slot,tx);
    await retry(()=>database.query('UPDATE core.gaps SET resolved_at=clock_timestamp() WHERE id=$1',[id]));
    log('decode_creation_recovered',{signature:failure.signature,slot:failure.slot,launches:events.length});return;
   }
   await retry(()=>database.query('UPDATE core.gaps SET resolved_at=clock_timestamp() WHERE id=$1',[id]));
   log('decode_verified_no_creation',{signature:failure.signature,slot:failure.slot,...inspected});
  }catch(error){log('decode_recovery_unresolved',{signature:failure.signature,slot:failure.slot,code:errorCode(error)});}
 };
}
