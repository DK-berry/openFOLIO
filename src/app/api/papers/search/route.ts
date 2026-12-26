import { checkBrowserLibrary, checkLookup } from "@/server/library-session";
import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import {
  paperSearchAddInput,
  paperSearchAddResponse,
  paperSearchResponse,
} from "@/components/library/paper-search-contract";
import { abortable } from "@/server/connectors/types";
import { storedPaper } from "@/server/db/publication-links";
import { body, InvalidInput, respond } from "@/server/http";
import {
  addSearchedPaper,
  paperSearchQuery,
  searchPapers,
} from "@/server/papers/search";
import { downloadAndParsePaperPdf } from "@/server/pipeline/pdf";

export const runtime = "nodejs";

export function GET(request: Request) {
  const rejected = checkLookup(request);
  if (rejected) return rejected;
  return respond(paperSearchResponse, async (repo) => {
    const query = paperSearchQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) {
      const messages: Record<string, string> = {
        q: "请输入 1 至 512 个字符的检索词、DOI 或 arXiv 编号",
        year: "年份必须为四位数（例如 2026）",
        limit: "结果条数必须为 1 至 25 的整数",
        venue: "会议或期刊名称最多 256 个字符",
        author: "作者名最多 256 个字符",
      };
      throw new InvalidInput("检索参数无效", query.error.issues.map((issue) =>
        messages[String(issue.path[0])] ?? "存在不支持的检索参数",
      ));
    }
    try {
      return await searchPapers(repo, query.data, request.signal);
    } catch (error) {
      if (request.signal.aborted) throw new InvalidInput("检索已取消", undefined, 499);
      throw error;
    }
  });
}

const nonPublic = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  nonPublic.addSubnet(network, bits);
for (const [network, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  nonPublic.addSubnet(network, bits, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

// The PDF pipeline calls this for each redirect. Connect only to an address
// vetted for that hop, while preserving the original hostname for TLS.
const fetchPublicPdf: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    isIP(url.hostname) ||
    url.hostname.startsWith("[")
  )
    throw new Error("开放获取 PDF 链接必须使用公开 HTTPS 地址");
  const signal = AbortSignal.any([
    AbortSignal.timeout(20_000),
    ...(init?.signal ? [init.signal] : []),
  ]);
  const addresses = await abortable(signal, () =>
    lookup(url.hostname, { all: true }),
  );
  const target = addresses.find(({ address, family }) =>
    family === 4
      ? !nonPublic.check(address)
      : globalV6.check(address, "ipv6") && !nonPublic.check(address, "ipv6"),
  );
  if (!target) throw new Error("开放获取 PDF 链接必须指向公网");
  return new Promise((resolve, reject) => {
    get(
      url,
      {
        agent: false,
        family: target.family,
        lookup: (_host, _options, callback) =>
          callback(null, target.address, target.family),
        signal,
        headers: { Accept: "application/pdf,*/*;q=0.8", "User-Agent": "Folio" },
      },
      (response) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (value !== undefined)
            headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
        const status = response.statusCode ?? 502;
        const noBody = [204, 205, 304].includes(status);
        if (noBody) response.resume();
        resolve(
          new Response(
            noBody ? null : (Readable.toWeb(response) as ReadableStream),
            { status, headers },
          ),
        );
      },
    ).on("error", reject);
  });
};

export function POST(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(
    paperSearchAddResponse.extend({ paper: storedPaper }),
    async (repo) => {
      const input = await body(request, paperSearchAddInput, 1_048_576);
      const result = addSearchedPaper(repo, input);
      const paper = result.paper;
      const queuePdf =
        !result.alreadyExists && input.downloadOaPdf && !!paper.oaPdfUrl;
      if (queuePdf) {
        after(async () => {
          await downloadAndParsePaperPdf(repo, paper.id, {
            fetchImpl: fetchPublicPdf,
          }).catch(() => {
            // The PDF pipeline records the failure and the saved paper remains available.
          });
        });
      }
      if (!result.alreadyExists) {
        for (const path of [
          "/api/scholars/graph",
          "/api/insights",
        ]) {
          revalidatePath(path);
        }
      }
      return {
        ok: true as const,
        ...result,
        pdfQueuedOrReady:
          queuePdf ||
          ["queued", "downloading", "ready"].includes(paper.pdfStatus),
      };
    },
    (result) => (result.alreadyExists ? 200 : 201),
  );
}
