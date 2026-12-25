import { useState } from "react";

export const questions = ["dinner", "stock", "list"] as const;
export type Question = (typeof questions)[number];
type ItemState = "needed" | "other" | "you";
export type DemoList = {
  apples: ItemState;
  bread: ItemState;
  basil: ItemState;
  milk?: ItemState;
  parmesan?: ItemState;
};

export function useDemoList() {
  const [list, setList] = useState<DemoList>({ apples: "other", bread: "needed", basil: "needed" });
  const [question, setQuestion] = useState<Question>("dinner");

  function pack(id: keyof DemoList, checked: boolean) {
    setList({ ...list, [id]: checked ? "you" : "needed" });
  }

  function toggleMilk() {
    setList({ ...list, milk: list.milk ? undefined : "needed" });
  }

  function toggleParmesan() {
    if (question === "list") setQuestion("dinner");
    setList({ ...list, parmesan: list.parmesan ? undefined : "needed" });
  }

  function ask(next: Question) {
    if (next === "list" && !list.parmesan) setList({ ...list, parmesan: "needed" });
    setQuestion(next);
  }

  return { list, pack, toggleMilk, toggleParmesan, question, ask };
}
