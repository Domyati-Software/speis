import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { lastHousehold, welcomeStep } from "../data/device";
import { useMe } from "../data/queries";
import { Landing } from "./Landing";

/** Only the browser has a session. The prerendered homepage is always public. */
export function Home() {
  const { data: me } = useMe();
  const navigate = useNavigate();
  useEffect(() => {
    if (!me) return;
    const step = welcomeStep(me);
    if (step) {
      void navigate({ to: "/welcome", search: { step }, replace: true });
      return;
    }
    const last = lastHousehold();
    const householdId =
      me.households.some((h) => h.id === last) && last ? last : me.mainHouseholdId;
    void navigate({ to: "/h/$householdId", params: { householdId }, replace: true });
  }, [me, navigate]);
  return <Landing />;
}
