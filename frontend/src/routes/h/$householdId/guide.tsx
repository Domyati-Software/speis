import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useFoods, useHousehold } from "../../../data/queries";
import type { Household } from "../../../ui/model";
import { useLanguage } from "../../../ui/parts";
import { Demo } from "../../../welcome/Demo";
import { demoReceipt } from "../../../welcome/demoReceipt";
import { InviteStep } from "../../../welcome/InviteStep";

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
  const household = useHousehold(householdId).data;
  const navigate = useNavigate();
  const home = () =>
    void navigate({ to: "/h/$householdId", params: { householdId }, replace: true });
  if (!household) return null;
  if (topic === "invite" && household.role === "owner") {
    return <InviteStep householdId={householdId} progress={progress} onBack={home} onDone={home} />;
  }
  return <ReceiptPractice household={household} home={home} />;
}

function ReceiptPractice({ household, home }: { household: Household; home: () => void }) {
  const language = useLanguage();
  const foods = useFoods(household.id).data;
  const sample = foods && demoReceipt(foods, language);
  return (
    <Demo
      householdId={household.id}
      sample={sample ?? undefined}
      locations={household.locations}
      progress={progress}
      onBack={home}
      onDone={home}
    />
  );
}
