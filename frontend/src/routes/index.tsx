import { createFileRoute } from "@tanstack/react-router";
import { Home } from "../welcome/Home";
import { leaveSignedIn } from "../welcome/leaveHomepage";
import { publicHead } from "../welcome/publicHead";

export const Route = createFileRoute("/")({
  head: () => publicHead("/", "de"),
  beforeLoad: leaveSignedIn,
  component: Home,
});
