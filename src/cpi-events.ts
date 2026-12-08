import anchor,{BorshCoder}from'@coral-xyz/anchor';import{idl,programId,type LaunchEvent}from'./pump.js';
// Anchor's documented emit_cpi! envelope; validate both the program and tag.
// https://solana.com/docs/programs/anchor-events
export const EVENT_CPI_TAG=Buffer.from('e445a52e51cb9a1d','hex');
const coder=new BorshCoder(idl);
export function decodeCpiEvent(bytes:Uint8Array){const data=Buffer.from(bytes);if(!data.subarray(0,8).equals(EVENT_CPI_TAG))return null;const event=coder.events.decode(data.subarray(8).toString('base64'));if(!event)throw Object.assign(new Error('Unknown CPI event'),{code:'CPI_EVENT_UNKNOWN'});return event;}
export function cpiCreationEvents(tx:Record<string,any>){
 if(!tx.meta||tx.meta.err!==null||!Array.isArray(tx.meta.innerInstructions))throw Object.assign(new Error('Incomplete CPI data'),{code:'CPI_DATA_INCOMPLETE'});
 const keys=[...tx.transaction.message.accountKeys,...(tx.meta.loadedAddresses?.writable??[]),...(tx.meta.loadedAddresses?.readonly??[])];let index=0;const creates:{data:LaunchEvent;variant:string;index:number;fieldNames:string[]}[]=[];
 for(const group of tx.meta.innerInstructions)for(const ix of group.instructions){if(keys[ix.programIdIndex]!==programId)continue;const bytes=anchor.utils.bytes.bs58.decode(ix.data);const event=decodeCpiEvent(bytes);if(!event)continue;if(event.name==='CreateEvent')creates.push({data:event.data as unknown as LaunchEvent,variant:'verified_transaction_cpi',index,fieldNames:Object.keys(event.data)});index++;}
 return creates;
}
