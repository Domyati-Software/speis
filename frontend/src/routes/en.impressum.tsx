import { createFileRoute } from "@tanstack/react-router";
import { Impressum } from "../welcome/Impressum";
import { publicHead } from "../welcome/publicHead";

export const Route = createFileRoute("/en/impressum")({
  head: () => publicHead("/impressum", "en"),
  component: Impressum,
});
