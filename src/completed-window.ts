import{pool}from'./db.js';
// Select one bounded interval, not a filtered set of launches. Every included
// launch must be read; unread cohorts and unresolved gaps split the timeline.
export async function completedPartialWindow(database=pool,now=Date.now()){
 const sessions=await database.query('SELECT clock_timestamp() AS database_now,min(started_at) AS started,max(heartbeat_at) AS heartbeat FROM core.collector_sessions');
 const session=sessions.rows[0];
 const refuse=(code:string,message:string):never=>{throw Object.assign(new Error('Refused: '+message),{code});};
 if(!session?.started)refuse('NO_COVERAGE','no collection coverage');
 if(!session.heartbeat||new Date(session.database_now??now).getTime()-new Date(session.heartbeat).getTime()>30000)refuse('STALE_COLLECTOR','collector coverage is stale');
 let start=new Date(session.started).getTime();
 const boundary=await database.query("SELECT max(detected_at) AS boundary FROM core.gaps WHERE reason='collector_start_or_restart_unverified_coverage' AND detected_at<=$1",[new Date(now)]);
 if(boundary.rows[0]?.boundary)start=new Date(boundary.rows[0].boundary).getTime();
 if(start<=now-86400000)refuse('PARTIAL_NOT_ALLOWED','partial mode requires current coverage below 24 hours');
 const end=now-60000;
 if(start>=end)refuse('NO_COMPLETED_WINDOW','waiting for finalized coverage');
 const launches=await database.query("SELECT block_time AS at,bool_and(metadata_status='ok') AS complete,count(*)::int AS launches FROM core.launches WHERE block_time>=$1 AND block_time<$2 GROUP BY block_time ORDER BY block_time",[new Date(start),new Date(end)]);
 const gaps=await database.query('SELECT detected_at AS at FROM core.gaps WHERE resolved_at IS NULL AND detected_at>$1 AND detected_at<=$2 ORDER BY detected_at',[new Date(start),new Date(end)]);
 const barriers=[...launches.rows.filter(r=>!r.complete).map(r=>({left:new Date(r.at).getTime(),right:new Date(r.at).getTime()+1})),...gaps.rows.map(r=>({left:new Date(r.at).getTime()-1,right:new Date(r.at).getTime()+1}))].sort((a,b)=>a.left-b.left);
 const spans:{start:number;end:number}[]=[];
 for(const barrier of barriers){if(barrier.left>start)spans.push({start,end:Math.min(barrier.left,end)});start=Math.max(start,barrier.right);}
 if(start<end)spans.push({start,end});
 const complete=launches.rows.filter(r=>r.complete).map(r=>({at:new Date(r.at).getTime(),count:Number(r.launches)}));
 const lower=(time:number)=>{let lo=0,hi=complete.length;while(lo<hi){const mid=(lo+hi)>>>1;if(complete[mid]!.at<time)lo=mid+1;else hi=mid;}return lo;};
 for(const span of spans.reverse()){
  const first=lower(span.start),last=lower(span.end);if(first===last)continue;
  return {start:new Date(span.start).toISOString(),end:new Date(span.end).toISOString(),launches:complete.slice(first,last).reduce((n,r)=>n+r.count,0),selection:'latest_completed_observed_interval' as const};
 }
 return refuse('NO_COMPLETED_LAUNCHES','no interval with completed launches is available');
}
