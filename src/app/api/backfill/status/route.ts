import {respond} from "@/server/http";
import {backfillStatus} from "@/shared";
import {archiveQuery,getBackfillStatus} from "@/server/analytics/backfill-status";
export function GET(request?: Request){
 return respond(backfillStatus,repo=>backfillStatus.parse(getBackfillStatus(repo,request?archiveQuery(request):{})));
}
