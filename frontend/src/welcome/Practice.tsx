import { useTranslation } from "react-i18next";
import { useFoods, type useHousehold } from "../data/queries";
import type { Household } from "../ui/model";
import { PrimaryButton, useLanguage } from "../ui/parts";
import { Demo, type PracticeOutcome } from "./Demo";
import { demoReceipt, type Sample } from "./demoReceipt";
import { Page, type Progress, Quiet } from "./WelcomePage";

type PracticeState =
  | { kind: "loading" }
  | { kind: "failed"; retry: () => void }
  | { kind: "omitted" }
  | { kind: "ready"; sample: Sample; household: Household };

export function usePractice(
  householdId: string,
  household: ReturnType<typeof useHousehold>,
): PracticeState {
  const foods = useFoods(householdId);
  const language = useLanguage();
  const sample = foods.data && demoReceipt(foods.data, language);
  if (sample === null) return { kind: "omitted" };
  if (sample && household.data) return { kind: "ready", sample, household: household.data };

  const failed = [household, foods.query].filter((query) => !query.data && !query.isFetching);
  if (failed.length) {
    return {
      kind: "failed",
      retry: () => {
        for (const query of failed) void query.refetch();
      },
    };
  }
  return { kind: "loading" };
}

export function Practice({
  state,
  progress,
  onBack,
  onDone,
}: {
  state: Exclude<PracticeState, { kind: "omitted" }>;
  progress: Progress;
  onBack?: () => void;
  onDone: (outcome: PracticeOutcome) => void;
}) {
  const { t } = useTranslation();
  if (state.kind === "ready") {
    return (
      <Demo
        householdId={state.household.id}
        sample={state.sample}
        locations={state.household.locations}
        progress={progress}
        onDone={onDone}
        onBack={onBack}
      />
    );
  }
  return (
    <Page
      progress={progress}
      onBack={onBack}
      headerAction={<Quiet onClick={() => onDone("skipped")}>{t("flows.welcome.demo.skip")}</Quiet>}
      footer={
        state.kind === "failed" && (
          <PrimaryButton onClick={state.retry}>{t("flows.welcome.retry")}</PrimaryButton>
        )
      }
    >
      <p role="status" className="my-auto text-center font-bold">
        {t(
          state.kind === "loading" ? "flows.welcome.demo.loading" : "flows.welcome.demo.loadFailed",
        )}
      </p>
    </Page>
  );
}
