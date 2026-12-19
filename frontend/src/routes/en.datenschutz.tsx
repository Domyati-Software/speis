import { createFileRoute } from "@tanstack/react-router";
import { Datenschutz } from "../welcome/Datenschutz";
import { publicHead } from "../welcome/publicHead";

export const Route = createFileRoute("/en/datenschutz")({
  head: () => publicHead("/datenschutz", "en"),
  component: Datenschutz,
});
