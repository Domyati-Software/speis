import { ScriptOnce, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useMe } from "../data/queries";
import { Landing } from "./Landing";
import { LEAVE_SIGNED_IN, OPEN_HOME } from "./leaveHomepage";

export function Home() {
  // A session whose account this device does not keep, such as after Safari cleared its storage.
  const { data: me } = useMe();
  const navigate = useNavigate();
  useEffect(() => {
    if (me) void navigate(OPEN_HOME);
  }, [me, navigate]);
  return (
    <>
      <ScriptOnce>{LEAVE_SIGNED_IN}</ScriptOnce>
      <Landing />
    </>
  );
}
