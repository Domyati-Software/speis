import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { useHousehold } from "../../../data/queries";
import { InviteStep } from "../../../welcome/InviteStep";
import { Practice, usePractice } from "../../../welcome/Practice";

export const Route = createFileRoute("/h/$householdId/guide")({
  validateSearch: (search: Record<string, unknown>) => ({
    topic: search.topic === "invite" ? ("invite" as const) : ("receipt" as const),
  }),
  component: HouseholdGuide,
});

const progress = { step: 1, of: 1 };

function HouseholdGuide() {
  const { householdId } = Route.useParams();
  const { topic } = Route.useSearch();
  const household = useHousehold(householdId);
  const navigate = useNavigate();
  const home = () =>
    void navigate({ to: "/h/$householdId", params: { householdId }, replace: true });
  if (topic === "invite" && household.data?.role === "owner") {
    return <InviteStep householdId={householdId} progress={progress} onBack={home} onDone={home} />;
  }
  return <ReceiptPractice householdId={householdId} household={household} home={home} />;
}

function ReceiptPractice({
  householdId,
  household,
  home,
}: {
  householdId: string;
  household: ReturnType<typeof useHousehold>;
  home: () => void;
}) {
  const practice = usePractice(householdId, household);
  if (practice.kind === "omitted")
    return <Navigate to="/h/$householdId" params={{ householdId }} replace />;
  return <Practice state={practice} progress={progress} onBack={home} onDone={home} />;
}
