import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { START_COOKIE, TODAY_PATH } from "@/shared/today";

export default async function Home() {
  const start = (await cookies()).get(START_COOKIE)?.value;
  redirect(start === "today" ? TODAY_PATH : "/triage");
}
