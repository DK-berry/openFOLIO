import { Audience } from "@/components/desk/audience";
import { librarySession } from "@/server/library-session";

// The audience document has no workspace, reader, assistant or feedback region.
export default function PresentPage() {
  return <Audience session={librarySession} />;
}
