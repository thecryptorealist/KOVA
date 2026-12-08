import type pg from'pg';
// A stale failed fetch must never undo another worker's committed success.
export function recordMetadataFailure(database:Pick<pg.Pool,'query'>,mint:string,attempts:number,status:'pending'|'failed',nextAttempt:Date){return database.query("UPDATE core.launches SET metadata_attempts=$2,metadata_status=$3,next_metadata_attempt=$4 WHERE mint=$1 AND metadata_status<>'ok'",[mint,attempts,status,nextAttempt]);}

// Immutable missing/invalid published URIs cannot be recovered by network retries.
export function recordPermanentMetadataFailure(database:Pick<pg.Pool,'query'>,mint:string){return database.query("UPDATE core.launches SET metadata_status='failed',metadata_attempts=metadata_attempts+1,next_metadata_attempt='infinity'::timestamptz WHERE mint=$1 AND metadata_status<>'ok'",[mint]);}

// No network fetch happened during a gateway cooldown: preserve attempts/status.
export function recordMetadataCooldown(database:Pick<pg.Pool,'query'>,mint:string){return database.query("UPDATE core.launches SET next_metadata_attempt=greatest(coalesce(next_metadata_attempt,now()),now()+interval '60 seconds') WHERE mint=$1 AND metadata_status<>'ok'",[mint]);}
