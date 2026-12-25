import {body,getId,respond,InvalidInput,type Context} from "@/server/http";
import {backfillInput} from "@/server/pipeline/backfill";
import {enqueueBackfill} from "@/server/pipeline/ports";
import {jobTicket} from "@/shared";
import {validScope,toLegacyScope} from "@/shared/backfill-range";
const schema=backfillInput.omit({mode:true,venueIds:true}).refine(validScope).transform(toLegacyScope);
export function POST(request:Request,context:Context){
 return respond(jobTicket,async repo=>{
 const venue=repo.getVenue(await getId(context));
 if(!venue)return;
 if(!venue.enabled)throw new InvalidInput("请先启用该来源",undefined,409);
 const args=request.body?await body(request,schema,65536):{};
 return enqueueBackfill(repo,{...args,mode:"single_venue",venueIds:[venue.id],includeClassics:false,useLlm:args.useLlm??false});
 },202);
}
