import { createFileRoute } from "@tanstack/react-router";
import { Home } from "../welcome/Home";
import { publicHead } from "../welcome/publicHead";

export const Route = createFileRoute("/en/")({
  head: () => publicHead("/", "en"),
  component: Home,
});
