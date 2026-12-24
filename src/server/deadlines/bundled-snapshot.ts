import type { Edition, Milestone } from "./types";
import { milestone } from "./sources";

// 2026-12-21. ccfddl/ccf-deadlines + huggingface/ai-deadlines, supplemented
// by the linked conference calls. Date-only deadlines are end of day.
// No projected deadlines for TBA events. Conference starts are civil dates.
type Row = [
  key: string,
  year: number,
  url: string | null,
  place: string | null,
  date: string | null,
  core: string | null,
  rate: string | null,
  dates: [Milestone["type"], string, string, string?][],
];
// prettier-ignore
const rows:Row[]=[
["neurips",2026,"https://neurips.cc/","Sydney, Australia","December 6-12, 2026","A*","2025: 24.5% (5,290/21,575)",[["abstract","2026-05-04","AoE"],["submission","2026-05-06","AoE"],["review_release","2026-07-22","AoE"],["rebuttal","2026-08-03","AoE"],["notification","2026-09-24","AoE"],["conference","2026-12-06 00:00:00","UTC"]]],
["icml",2026,"https://icml.cc/Conferences/2026/CallForPapers","Seoul, South Korea","July 6-11, 2026","A*","2026: 26.6% (6,552/24,661)",[["abstract","2026-01-23","AoE"],["submission","2026-01-28","AoE"],["review_release","2026-03-24","AoE"],["rebuttal","2026-03-30","AoE"],["notification","2026-04-30","AoE"],["conference","2026-07-06 00:00:00","UTC"]]],
["icml",2027,"https://icml.cc/Conferences/2027","Riocentro, Rio de Janeiro, Brazil","August 2-4, 2027","A*","2026: 26.6% (6,552/24,661)",[["abstract","2027-01-14","AoE"],["submission","2027-01-22","AoE"],["notification","2027-05-03","AoE"],["conference","2027-08-02 00:00:00","UTC"]]],
["iclr",2026,"https://iclr.cc/Conferences/2026","Rio de Janeiro, Brazil","April 23-27, 2026","A*","2026: 27.4% (5,355/19,525)",[["abstract","2025-09-19","AoE"],["submission","2025-09-24","AoE"],["review_release","2025-11-11","AoE"],["rebuttal","2025-12-03","AoE"],["notification","2026-01-25","AoE"],["conference","2026-04-23 00:00:00","UTC"]]],
["iclr",2027,"https://iclr.cc/Conferences/2027","San Francisco, United States","April 26-30, 2027","A*","2026: 27.4% (5,355/19,525)",[["abstract","2026-09-18","AoE"],["submission","2026-09-25","AoE"],["review_release","2026-11-05","AoE"],["rebuttal","2026-11-18","AoE"],["notification","2026-12-16","AoE"],["conference","2027-04-26 00:00:00","UTC"]]],
["aaai",2026,"https://aaai.org/conference/aaai/aaai-26/","Singapore, Singapore","January 20 - 27, 2026","A*","2026: 17.6% (4,167/23,680)",[["abstract","2025-07-25","AoE"],["submission","2025-08-01","AoE"],["notification","2025-09-15","AoE"],["rebuttal","2025-10-13","AoE"],["notification","2025-11-08","AoE"],["camera_ready","2025-11-13","AoE"],["conference","2026-01-20 00:00:00","UTC"]]],
["aaai",2027,"https://aaai.org/conference/aaai/aaai-27/","Montréal, Canada","February 16 - 23, 2027","A*","2026: 17.6% (4,167/23,680)",[["abstract","2026-07-21","AoE"],["submission","2026-07-28","AoE"],["notification","2026-09-24","AoE"],["rebuttal","2026-10-25","AoE"],["notification","2026-11-30","AoE"],["camera_ready","2026-12-14","AoE"],["conference","2027-02-16 00:00:00","UTC"]]],
["acl",2026,"https://2026.aclweb.org/","San Diego, USA","July 2 - 7, 2026","A*","2026: 18.9% (2,296/12,148)",[["submission","2026-01-05","AoE"],["review_release","2026-03-10","AoE"],["notification","2026-04-04","AoE"],["camera_ready","2026-04-19","AoE"],["conference","2026-07-02 00:00:00","UTC"]]],
["acl",2027,"https://2027.aclweb.org/","Kyoto, Japan","August 20-22, 2027","A*","2026: 18.9% (2,296/12,148)",[["submission","2027-01-04","UTC-12","ARR Submission"],["rebuttal","2027-02-18","UTC-12","ARR Submission"],["notification","2027-05-07","UTC-12","ARR Submission"],["conference","2027-08-20 00:00:00","UTC"]]],
["cvpr",2026,"https://cvpr.thecvf.com/Conferences/2026/CallForPapers","Denver, USA","June 3-7, 2026","A*","2026: 25.4% (4,089/16,092)",[["abstract","2025-11-07","AoE"],["submission","2025-11-13","AoE"],["review_release","2026-01-22","AoE"],["rebuttal","2026-01-29","AoE"],["notification","2026-02-20","AoE"],["conference","2026-06-03 00:00:00","UTC"]]],
["cvpr",2027,"https://cvpr.thecvf.com/","Seattle, USA","June 19-26, 2027","A*","2026: 25.4% (4,089/16,092)",[["abstract","2026-11-10","UTC-12"],["submission","2026-11-16","UTC-12"],["rebuttal","2027-02-01","UTC-12"],["notification","2027-02-25","UTC-12"],["conference","2027-06-19 00:00:00","UTC"]]],
["kdd",2026,"https://kdd2026.kdd.org/","Jeju, Korea","August 9 - 13, 2026","A*","2024: 20.1% (411/2,046)",[["abstract","2025-07-24","AoE"],["submission","2025-07-31","AoE"],["rebuttal","2025-10-18","AoE"],["notification","2025-11-23","AoE"],["abstract","2026-02-01","AoE"],["submission","2026-02-08","AoE"],["rebuttal","2026-04-17","AoE"],["notification","2026-05-16","AoE"],["conference","2026-08-09 00:00:00","UTC"]]],
["kdd",2027,"https://kdd2027.kdd.org/","San Jose, California, USA","August 1-5, 2027","A*","2024: 20.1% (411/2,046)",[["abstract","2026-07-19","AoE","1st round of 2 total rounds"],["submission","2026-07-26","AoE","1st round of 2 total rounds"],["rebuttal","2026-10-13","AoE","1st round of 2 total rounds"],["notification","2026-11-14","AoE","1st round of 2 total rounds"],["conference","2027-08-01 00:00:00","UTC"]]],
["www",2026,"https://www2026.thewebconf.org/","Dubai, UAE","April 13-17, 2026","A*",null,[["abstract","2025-09-30","AoE"],["submission","2025-10-07","AoE"],["rebuttal","2025-12-01","AoE"],["notification","2026-01-13","AoE"],["camera_ready","2026-01-25","AoE"],["conference","2026-04-13 00:00:00","UTC"]]],
["www",2027,"https://www2027.thewebconf.org/","Dublin, Ireland","May 10-14, 2027","A*",null,[["abstract","2026-10-18","AoE"],["submission","2026-10-25","AoE"],["review_release","2026-12-21","AoE"],["rebuttal","2026-12-31","AoE"],["notification","2027-01-04","AoE"],["camera_ready","2027-01-31","AoE"],["conference","2027-05-10 00:00:00","UTC"]]],
["sigir",2026,"https://sigir2026.org/en-AU","Melbourne, Australia","July 20-24, 2026","A*","2024: 20.2% (160/791)",[["abstract","2026-01-15","AoE"],["submission","2026-01-22","AoE"],["notification","2026-04-02","AoE"],["camera_ready","2026-04-29","AoE"],["conference","2026-07-20 00:00:00","UTC"]]],
["sigir",2027,"https://sigir2027.org/","San Jose, California, USA","July 20-22, 2027","A*","2024: 20.2% (160/791)",[["abstract","2027-01-14","AoE"],["submission","2027-01-21","AoE"],["notification","2027-04-05","AoE"],["conference","2027-07-20 00:00:00","UTC"]]],
["chi",2026,"https://chi2026.acm.org/","Barcelona, Spain","April 13 - April 17, 2026","A*","2026: 25.3% (1,705/6,730)",[["abstract","2025-09-04","AoE"],["submission","2025-09-11","AoE"],["review_release","2025-11-04","AoE"],["notification","2026-01-15","AoE"],["conference","2026-04-13 00:00:00","UTC"]]],
["chi",2027,"https://chi2027.acm.org/","Pittsburgh, United States","May 10 - May 14, 2027","A*","2026: 25.3% (1,705/6,730)",[["submission","2026-09-10","AoE"],["review_release","2026-11-05","AoE"],["rebuttal","2026-12-03","AoE"],["notification","2026-12-17","AoE"],["camera_ready","2027-02-18","AoE"],["conference","2027-05-10 00:00:00","UTC"]]],
["cscw",2026,"https://cscw.acm.org/2026/","Salt Lake City, Utah, USA","October 10-14, 2026","A","2026: 30.5% (194/637)",[["submission","2025-05-14 12:00:00","UTC-4","MAY 2025 SUBMISSION CYCLE (12:00 EDT)"],["conference","2026-10-10 00:00:00","UTC"]]],
["cscw",2027,"https://cscw.acm.org/2027/","Philadelphia, USA","October 16-20, 2027","A","2026: 30.5% (194/637)",[["conference","2027-10-16 00:00:00","UTC"]]],
["uist",2026,"https://uist.acm.org/2026/","GM Renaissance Center, Detroit, MI, USA","November 2 - 5, 2026","A*","2024: 24.0% (146/608)",[["abstract","2026-03-24","AoE"],["submission","2026-03-31","AoE"],["conference","2026-11-02 00:00:00","UTC"]]],
["uist",2027,"https://uist.acm.org/2027/","VIECON - Vienna Congress & Convention Center, Vienna, Austria","October 27-29, 2027","A*","2024: 24.0% (146/608)",[["abstract","2027-03-31","AoE"],["submission","2027-04-07","AoE"],["conference","2027-10-27 00:00:00","UTC"]]],
["acmmm",2026,"https://2026.acmmm.org/","Rio de Janeiro, Brazil","November 10-14, 2026","A*","2025: 23.5% (1,250/5,330)",[["abstract","2026-03-25","AoE"],["submission","2026-04-01","AoE"],["notification","2026-07-09","AoE"],["camera_ready","2026-08-06","AoE"],["conference","2026-11-10 00:00:00","UTC"]]],
["acmmm",2027,"https://2027.acmmm.org/","Hong Kong SAR, China","November 8-12, 2027","A*","2025: 23.5% (1,250/5,330)",[["conference","2027-11-08 00:00:00","UTC"]]],
["icde",2026,"https://icde2026.github.io/","Montréal, Canada","May 5-8, 2026","A*","2024: 25.4% (376/1,481)",[["submission","2025-06-18 17:00:00","UTC-7","first round"],["submission","2025-10-27 17:00:00","UTC-7","second round"],["conference","2026-05-05 00:00:00","UTC"]]],
["icde",2027,"https://icde2027.github.io/","Copenhagen, Denmark","May 17-21, 2027","A*","2024: 25.4% (376/1,481)",[["submission","2026-06-11 17:00:00","PT","first round; notification date is approximate"],["rebuttal","2026-08-15 17:00:00","PT","first round; notification date is approximate"],["notification","2026-09-10 17:00:00","PT","first round; notification date is approximate"],["submission","2026-11-11 17:00:00","PT","second round; notification date is approximate"],["rebuttal","2027-01-15 17:00:00","PT","second round; notification date is approximate"],["notification","2027-02-10 17:00:00","PT","second round; notification date is approximate"],["conference","2027-05-17 00:00:00","UTC"]]],
["ijcai",2026,"https://2026.ijcai.org/","Bremen, Germany","August 15-21, 2026","A*","2025: 17.6% (1,023/5,806)",[["abstract","2026-01-12","AoE"],["submission","2026-01-19","AoE"],["notification","2026-03-04","AoE"],["rebuttal","2026-04-10","AoE"],["notification","2026-04-29","AoE"],["camera_ready","2026-05-15","AoE"],["conference","2026-08-15 00:00:00","UTC"]]],
["ijcai",2027,"https://2027.ijcai.org/","Kyoto, Japan","August 7-13, 2027","A*","2025: 17.6% (1,023/5,806)",[["abstract","2027-01-04","AoE","Separate satellite event: August 15-17, 2027, Hengqin, China"],["submission","2027-01-11","AoE","Separate satellite event: August 15-17, 2027, Hengqin, China"],["rebuttal","2027-04-02","AoE","Separate satellite event: August 15-17, 2027, Hengqin, China"],["notification","2027-04-21","AoE","Separate satellite event: August 15-17, 2027, Hengqin, China"],["conference","2027-08-07 00:00:00","UTC"]]],
["emnlp",2026,"https://2026.emnlp.org/","Budapest, Hungary","October 24 - 29, 2026","A*","2025: 22.2% (1,811/8,174)",[["submission","2026-05-25","AoE"],["rebuttal","2026-07-13","AoE"],["review_release","2026-07-30","AoE"],["notification","2026-08-20","AoE"],["camera_ready","2026-08-30","AoE"],["conference","2026-10-24 00:00:00","UTC"]]],
["colt",2026,"https://learningtheory.org/colt2026/","San Diego, United States","June 29 - July 3, 2026","A*","2026: 29.1% (191/657)",[["submission","2026-02-04","AoE"],["review_release","2026-04-03 00:00:00","AoE"],["rebuttal","2026-04-20","AoE"],["notification","2026-05-04 00:00:00","AoE"],["conference","2026-06-29 00:00:00","UTC"]]],
["colt",2027,"https://learningtheory.org/colt2027/","Tokyo, Japan","June 28 - July 2, 2027","A*","2026: 29.1% (191/657)",[["submission","2027-01-29","AoE","Expected rebuttal March 29 - April 2; author notification on or before May 3."],["rebuttal","2027-04-02","AoE","Expected rebuttal March 29 - April 2; author notification on or before May 3."],["notification","2027-05-03","AoE","Expected rebuttal March 29 - April 2; author notification on or before May 3."],["conference","2027-06-28 00:00:00","UTC"]]],
["aamas",2026,"https://cyprusconferences.org/aamas2026/","Paphos, Cyprus","May 25-29, 2026","A*","2026: 24.9% (338/1,359)",[["abstract","2025-10-01","AoE"],["submission","2025-10-08","AoE"],["rebuttal","2025-11-25","AoE"],["notification","2025-12-22","AoE"],["camera_ready","2026-02-11","AoE"],["conference","2026-05-25 00:00:00","UTC"]]],
["aamas",2027,"https://warwick.ac.uk/fac/sci/dcs/aamas2027/","Hanoi, Vietnam","May 3-7, 2027","A*","2026: 24.9% (338/1,359)",[["abstract","2026-10-01","AoE"],["submission","2026-10-08","AoE"],["rebuttal","2026-11-24","AoE"],["notification","2026-12-21","AoE"],["camera_ready","2027-01-25","AoE"],["conference","2027-05-03 00:00:00","UTC"]]],
["cikm",2026,"https://cikm2026.diag.uniroma1.it/","Rome, Italy","November 7-11, 2026","A","2025: 27.2% (443/1,627)",[["abstract","2026-05-16 23:59:00","AoE"],["submission","2026-05-23 23:59:00","AoE"],["notification","2026-08-07 23:59:00","AoE"],["camera_ready","2026-08-20 23:59:00","AoE"],["conference","2026-11-07 00:00:00","UTC"]]],
["wsdm",2026,"https://wsdm-conference.org/2026/","Boise, United States","February 22-26, 2026","A","2024: 17.7% (109/615)",[["abstract","2025-08-07 23:59:00","AoE"],["submission","2025-08-14 23:59:00","AoE"],["abstract","2025-09-18 23:59:00","AoE"],["submission","2025-09-25 23:59:00","AoE"],["notification","2025-10-23","AoE"],["notification","2025-11-27","AoE"],["conference","2026-02-22 00:00:00","UTC"]]],
["wsdm",2027,"https://www.wsdm-conference.org/2027/","Hong Kong, Hong Kong","February 15-19, 2027","A","2024: 17.7% (109/615)",[["abstract","2026-08-17","AoE"],["submission","2026-08-24","AoE"],["notification","2026-11-02","AoE"],["submission","2026-11-17","AoE"],["notification","2026-12-18","AoE"],["conference","2027-02-15 00:00:00","UTC"]]],
["ecmlpkdd",2026,"https://ecmlpkdd.org/2026/","Naples, Italy","September 7 - 11, 2026","A","2026: 24.3% (280/1,150)",[["abstract","2026-03-05","AoE"],["submission","2026-03-12","AoE"],["notification","2026-05-27","AoE"],["camera_ready","2026-06-18","AoE"],["conference","2026-09-07 00:00:00","UTC"]]],
["ecmlpkdd",2027,"https://ecmlpkdd.org/2027/","Eindhoven, The Netherlands","August 30 - September 3, 2027","A","2026: 24.3% (280/1,150)",[["abstract","2027-03-05","AoE","Research track"],["submission","2027-03-12","AoE","Research track"],["notification","2027-05-26","AoE","Research track"],["conference","2027-08-30 00:00:00","UTC"]]],
["icdm",2026,"http://icdm2026.neu.edu.cn/","Shenyang, China","November 12 - 15, 2026","A*","2025: 13.5% (106/785)",[["abstract","2026-05-30","AoE"],["submission","2026-06-06","AoE"],["notification","2026-08-16","AoE"],["camera_ready","2026-09-09","AoE"],["conference","2026-11-12 00:00:00","UTC"]]],
["icdm",2027,"https://icdm2027-website.onrender.com/","Brisbane, Australia","November 15-18, 2027","A*","2025: 13.5% (106/785)",[["submission","2027-06-06","AoE","Full papers; dates are tentative and subject to change"],["notification","2027-08-16","AoE","Full papers; dates are tentative and subject to change"],["conference","2027-11-15 00:00:00","UTC"]]],
["recsys",2026,"https://recsys.acm.org/recsys26","Minneapolis, Minnesota, USA","September 29 - October 1, 2026","A","2025: 18.8% (49/261)",[["abstract","2026-04-14","AoE"],["submission","2026-04-21","AoE"],["conference","2026-09-29 00:00:00","UTC"]]],
["recsys",2027,"https://recsys.acm.org/recsys27/","Honolulu, O‘ahu, Hawaii, USA","August 23-27, 2027","A","2025: 18.8% (49/261)",[["abstract","2027-04-01","AoE"],["submission","2027-04-08","AoE"],["rebuttal","2027-05-20","AoE"],["notification","2027-06-24","AoE"],["conference","2027-08-23 00:00:00","UTC"]]],
["iui",2026,"https://iui.acm.org/2026/","Limassol, Cyprus","July 13-16, 2026","A",null,[["abstract","2025-10-03","AoE"],["submission","2025-10-10","AoE"],["notification","2025-12-12","AoE"],["camera_ready","2026-01-23","AoE"],["conference","2026-07-13 00:00:00","UTC"]]],
["iui",2027,"https://iui.hosting.acm.org/2027/","Helsinki, Finland","February 8-11, 2027","A",null,[["abstract","2026-08-13","AoE"],["submission","2026-08-20","AoE"],["rebuttal","2026-11-05","AoE"],["notification","2026-11-23","AoE"],["conference","2027-02-08 00:00:00","UTC"]]],
["icwsm",2026,"https://www.icwsm.org/2026/index.html","Los Angeles, CA, USA","May 27-29, 2026","A",null,[["submission","2025-05-15","AoE","1st Full-paper Deadline"],["submission","2025-09-15","AoE","2nd Full-paper Deadline"],["submission","2026-01-15","AoE","3rd Full-paper Deadline"],["conference","2026-05-27 00:00:00","UTC"]]],
["icwsm",2027,"https://www.icwsm.org/2027/","Edinburgh, Scotland","TBD","A",null,[["submission","2026-05-15","AoE","1st Full-paper Deadline"],["submission","2026-09-15","AoE","2nd Full-paper Deadline"],["submission","2027-01-15","AoE","3rd Full-paper Deadline"]]],
["naacl",2027,"https://2027.naacl.org/","San Francisco, USA","June 1-5, 2027","A","2024: 23.2% (565/2,434)",[["submission","2026-10-12","UTC-12","ARR Submission"],["rebuttal","2026-11-30","UTC-12","ARR Submission"],["submission","2026-12-23","UTC-12","NAACL commitment after ARR meta-reviews; reviewed papers only"],["notification","2027-02-10","UTC-12","NAACL commitment after ARR meta-reviews; reviewed papers only"],["conference","2027-06-01 00:00:00","UTC"]]],
["coling",2027,"https://2027.coling-iccl.org/","Macau SAR, China / Online","May 9-14 (in-person) and 6-7 (virtual), 2027","B","2025: 27.9% (760/2,723)",[["submission","2026-10-12","UTC-12"],["rebuttal","2026-11-30","UTC-12"],["submission","2026-12-23","UTC-12","Commitment deadline for long research papers reviewed by ARR"],["notification","2027-02-10","UTC-12"],["conference","2027-05-09 00:00:00","UTC"]]],
["iccv",2027,"https://iccv.thecvf.com/Conferences/2027","Hong Kong, China","October 5-7, 2027","A*","2025: 24.0% (2,701/11,239)",[["conference","2027-10-05 00:00:00","UTC"]]],
["eccv",2026,"https://eccv.ecva.net/Conferences/2026","Malmö, Sweden","September 8-12, 2026","A*","2026: 27.1% (2,834/10,473)",[["submission","2026-02-15","AoE"],["abstract","2026-02-26 14:00:00","UTC-8"],["submission","2026-02-27","AoE"],["submission","2026-03-05 22:00:00","UTC"],["notification","2026-04-12 20:00:00","UTC"],["review_release","2026-05-02","UTC"],["rebuttal","2026-05-11 21:00:00","UTC"],["submission","2026-06-14","AoE"],["notification","2026-06-17","UTC"],["camera_ready","2026-06-26","AoE"],["notification","2026-06-29","AoE"],["conference","2026-09-08 00:00:00","UTC"]]],
["aied",2026,"https://aied-conference.org/2026/","Seoul, South Korea","June 29 – July 3, 2026",null,null,[["abstract","2026-01-26","AoE"],["submission","2026-02-02","AoE"],["notification","2026-03-23","AoE"],["camera_ready","2026-03-30","AoE"],["conference","2026-06-29 00:00:00","UTC"]]],
["aied",2027,"https://aied-conference.org/2027/","Adelaide, Australia","July 18–23, 2027",null,null,[["abstract","2027-01-22","AoE"],["submission","2027-02-01","AoE"],["notification","2027-03-31","AoE"],["camera_ready","2027-04-21","AoE"],["conference","2027-07-18 00:00:00","UTC"]]],
["edm",2026,"https://educationaldatamining.org/edm2026/","Seoul, South Korea","June 29 – July 3, 2026",null,null,[["abstract","2026-02-02","AoE"],["submission","2026-02-09","AoE"],["notification","2026-03-30","AoE"],["conference","2026-06-29 00:00:00","UTC"]]],
["edm",2027,"https://educationaldatamining.org/edm2027/","Adelaide, Australia","July 18–23, 2027",null,null,[["abstract","2027-02-08","AoE"],["submission","2027-02-15","AoE"],["rebuttal","2027-03-22","AoE"],["notification","2027-04-06","AoE"],["camera_ready","2027-05-03","AoE"],["conference","2027-07-18 00:00:00","UTC"]]],
["las",2026,"https://learningatscale.hosting.acm.org/las2026/","Seoul, South Korea","June 29 – July 3, 2026",null,null,[["abstract","2026-02-09","AoE"],["submission","2026-02-16","AoE"],["notification","2026-04-07","AoE"],["camera_ready","2026-04-21","AoE"],["conference","2026-06-29 00:00:00","UTC"]]],
["las",2027,"https://learningatscale.hosting.acm.org/las2027/","Adelaide, Australia","July 18–23, 2027",null,null,[["abstract","2027-01-30","AoE"],["submission","2027-02-06","AoE"],["notification","2027-03-31","AoE"],["camera_ready","2027-05-05","AoE"],["conference","2027-07-18 00:00:00","UTC"]]],
["icls",2026,"https://2026.isls.org/","Irvine, USA","June 15–19, 2026",null,null,[["conference","2026-06-15 00:00:00","UTC"]]],
["icls",2027,"https://2027.isls.org/","Mumbai, India","June 12–16, 2027",null,null,[["abstract","2026-10-09","AoE"],["submission","2026-10-21","AoE"],["conference","2027-06-12 00:00:00","UTC"]]],
["cscl",2026,"https://2026.isls.org/","Irvine, USA","June 15–19, 2026",null,null,[["conference","2026-06-15 00:00:00","UTC"]]],
["cscl",2027,"https://2027.isls.org/","Mumbai, India","June 12–16, 2027",null,null,[["abstract","2026-10-09","AoE"],["submission","2026-10-21","AoE"],["conference","2027-06-12 00:00:00","UTC"]]],
["lak",2026,"https://www.solaresearch.org/events/lak/lak26/","Bergen, Norway","April 27 – May 1, 2026",null,null,[["submission","2025-09-29","AoE"],["rebuttal","2025-11-10","AoE"],["notification","2025-12-04","AoE"],["camera_ready","2026-01-15","AoE"],["conference","2026-04-27 00:00:00","UTC"]]],
["lak",2027,"https://www.solaresearch.org/events/lak/lak27/","Recife, Brazil","March 8–12, 2027",null,null,[["abstract","2026-09-21","AoE"],["submission","2026-09-28","AoE"],["rebuttal","2026-11-06","AoE"],["notification","2026-11-24","AoE"],["camera_ready","2026-12-07","AoE"],["conference","2027-03-08 00:00:00","UTC"]]],
["neurips",2027,"https://neurips.cc/","Europe","TBD",null,null,[]],
["emnlp",2027,"https://sigdat.org/",null,"Early November 2027 (tentative)",null,null,[]]
];

export const bundledSnapshot = new Map<string, Edition>(
  rows.map(
    ([
      key,
      year,
      websiteUrl,
      place,
      dateText,
      coreRank,
      acceptRateSummary,
      dates,
    ]) => [
      key + "-" + year,
      {
        year,
        websiteUrl,
        place,
        dateText,
        coreRank,
        acceptRateSummary,
        milestones: dates.flatMap(([type, raw, tz, comment]) =>
          milestone(type, raw, tz, undefined, comment),
        ),
      },
    ],
  ),
);

// The official second cycle was published ahead of the upstream calendars.
// https://kdd2027.kdd.org/research-track-call-for-papers/
export function supplement(id: string, edition: Edition) {
  if (
    id !== "kdd-2027" ||
    edition.milestones.some(
      (m) => m.type === "submission" && m.rawDate.startsWith("2027"),
    )
  )
    return edition;
  const round: Row[7] = [
    ["abstract", "2027-01-18", "AoE"],
    ["submission", "2027-01-25", "AoE"],
    ["rebuttal", "2027-04-04", "AoE"],
    ["notification", "2027-05-03", "AoE"],
    ["camera_ready", "2027-05-17", "AoE"],
  ];
  return {
    ...edition,
    milestones: [
      ...edition.milestones,
      ...round.flatMap(([type, raw, tz]) =>
        milestone(type, raw, tz, undefined, "2nd round"),
      ),
    ].sort((a, b) => a.dateIso.localeCompare(b.dateIso)),
  };
}
