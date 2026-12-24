import { Workspace } from "@/components/layout/workspace";
export default function Layout({ children }: { children: React.ReactNode }) {
  return <Workspace>{children}</Workspace>;
}
