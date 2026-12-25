import { sources } from "@/server/connectors/source-capabilities";
Object.assign(sources, {
  archiveKey: "ARCH",
  archiveUrl: "https://archive.example.org/",
  archiveSource: "S900000001",
  archivePath: "archive",
  archiveDblp: "conf/archive/",
  journalKey: "OAJ",
  journalName: "Open Research Series 14",
  journalUrl: "https://series14.example.org/index.php/OAJ/",
  bookKey: "BOOKX",
  volumeIsbns: ["978-0-000-00001-1", "978-0-000-00002-8"],
  indexUrl: "https://api.index.example.org/index/",
  indexHost: "index.example.org",
  issns: {
    "M&D": "0360-0300",
    JCMX: ["0000-0000", "0000-0019"],
    OAJ: "1000-0001",
    EMAT: "1000-0002",
    BEX: "0098-3500",
    JCM: "0000-0027",
    JDS: "1000-0003",
  },
  aliases: {
    CLIM: "AI for Climate Simulation",
    BOOKX: "Integrated Trial Systems",
    LANGX: "Language and Knowledge",
    ARCH: "Open Archive",
  },
  prefixes: {
    CLIM: {
      prefix: "10.1007",
      queries: ["AI for Climate Simulation", "Climate Simulation"],
    },
    BOOKX: { prefix: "10.1007", queries: ["Integrated Trial Systems"] },
  },
  compare: [...sources.compare, "JCMX"],
});
