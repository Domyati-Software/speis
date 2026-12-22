import { WELCOME_STEPS, type WelcomeStep } from "../data/device";

/** Whether each welcome step is shown to this person. */
export type OfferedSteps = Record<WelcomeStep, boolean>;

/**
 * The steps someone goes through from where they started: the one to show for the step asked
 * for, the ones before and after it, and its place for the progress dots. A step that is not
 * offered is passed over, forwards and back, and asking for one shows the next that is. Null when
 * no step from there on is offered, so the steps are done.
 */
export function welcomePath(
  start: WelcomeStep,
  asked: WelcomeStep | undefined,
  offered: OfferedSteps,
) {
  const from = (first: WelcomeStep) => WELCOME_STEPS.slice(WELCOME_STEPS.indexOf(first));
  const later = from(start);
  const step = from(asked ?? start).find((s) => offered[s]);
  if (!step) return null;
  const steps = later.filter((s) => s === step || offered[s]);
  const index = Math.max(0, steps.indexOf(step));
  return {
    step,
    next: steps[index + 1],
    prev: index > 0 ? steps[index - 1] : undefined,
    progress: { step: index + 1, of: steps.length },
  };
}
