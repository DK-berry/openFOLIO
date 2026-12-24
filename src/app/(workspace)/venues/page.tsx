import { Suspense } from "react";
import { VenuesView } from "@/components/venues/venues-view";
import { Loading } from "@/components/ui/feedback";

export default function Venues() {
  return (
    <Suspense fallback={<Loading />}>
      <VenuesView />
    </Suspense>
  );
}
