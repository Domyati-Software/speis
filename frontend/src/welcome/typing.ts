export const groceries = {
  en: [
    "Milk",
    "Bread",
    "Apples",
    "Spinach",
    "Eggs",
    "Yogurt",
    "Rice",
    "Pasta",
    "Carrots",
    "Butter",
    "Cheese",
    "Onions",
    "Tomatoes",
    "Coffee",
    "Oats",
    "Potatoes",
    "Ham",
    "Bananas",
    "Garlic",
    "Peppers",
    "Grapes",
    "Flour",
    "Beans",
    "Lemons",
    "Cucumber",
    "Feta",
    "Honey",
    "Olive oil",
    "Oranges",
    "Pears",
  ],
  de: [
    "Milch",
    "Brot",
    "Äpfel",
    "Spinat",
    "Eier",
    "Joghurt",
    "Reis",
    "Nudeln",
    "Karotten",
    "Butter",
    "Käse",
    "Zwiebeln",
    "Tomaten",
    "Kaffee",
    "Hafer",
    "Kartoffeln",
    "Schinken",
    "Bananen",
    "Knoblauch",
    "Paprika",
    "Trauben",
    "Mehl",
    "Bohnen",
    "Zitronen",
    "Gurke",
    "Feta",
    "Honig",
    "Olivenöl",
    "Orangen",
    "Birnen",
  ],
};

const slips: Record<string, string> = {
  Bread: "Breda",
  Brot: "Brto",
  Carrots: "Carots",
  Karotten: "Karoten",
  Bananas: "Banananas",
  Bananen: "Bananenen",
  Spinach: "Speis",
  Spinat: "Speis",
  Honey: "Honye",
  Honig: "Hongi",
};

export function typingFrames(words: string[]) {
  const frames: { text: string; completed: number; duration: number; error: boolean }[] = [];
  words.forEach((word, index) => {
    const type = (text: string, duration = 100, error = false) =>
      frames.push({ text, completed: index, duration, error });
    type("", 120);
    const slip = slips[word];
    let length = 0;
    if (slip) {
      for (let i = 1; i < slip.length; i++) type(slip.slice(0, i));
      type(slip, slip === "Speis" ? 1700 : 950, slip !== "Speis");
      length = slip.length;
      while (!word.startsWith(slip.slice(0, length))) {
        length--;
        type(slip.slice(0, length), 130);
      }
    }
    for (let i = length + 1; i < word.length; i++) type(word.slice(0, i));
    type(word, 180);
    frames.push({
      text: word,
      completed: index + 1,
      duration: index === words.length - 1 ? 1600 : 400,
      error: false,
    });
  });
  return frames;
}
