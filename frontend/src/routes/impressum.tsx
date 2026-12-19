import { createFileRoute } from "@tanstack/react-router";
import { Impressum } from "../welcome/Impressum";
import { publicHead } from "../welcome/publicHead";

export const Route = createFileRoute("/impressum")({
  head: () => publicHead("/impressum", "de"),
  component: Impressum,
});
