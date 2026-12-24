import { fetchCrossrefVenueSweep } from "@/server/connectors/crossref";
import { getConnector } from "@/server/connectors";
import { connectorValidation } from "@/server/connectors/types";
import { getId, respond, type Context } from "@/server/http";

export function POST(_request: Request, context: Context) {
  return respond(connectorValidation, async (repo) => {
    const venue = repo.getVenue(await getId(context));
    if (!venue) return undefined;
    try {
      if(!venue.connectorConfig.sourceId && (venue.connectorConfig.issn || venue.connectorConfig.byTitle)){
        const page=await fetchCrossrefVenueSweep(venue,{
          fromDate:new Date(Date.now()-365*86400_000).toISOString().slice(0,10),
          untilDate:new Date().toISOString().slice(0,10),maxPages:1,rows:10,
          signal:AbortSignal.any([_request.signal,AbortSignal.timeout(6000)]),
        });
        return {ok:page.candidates.length>0,sampleCount:page.candidates.length,
          message:page.candidates.length?"Crossref 目录已匹配":"暂无精确匹配，请核对刊名或补填 ISSN"};
      }
      return await getConnector(venue.connectorType).validate(
        venue.connectorConfig,
      );
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  });
}
