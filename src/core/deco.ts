// Из Mappa (src/core/deco.ts) — только пигменты, которые нужны листу (sheet.ts).
export type Tone = "red" | "orange" | "ochre" | "green" | "blue" | "purple" | "brown" | "gray";

export const TONES: { id: Tone; name: string; aliases: string[] }[] = [
	{ id: "red", name: "киноварь", aliases: ["красный"] },
	{ id: "orange", name: "сурик", aliases: ["оранжевый"] },
	{ id: "ochre", name: "охра", aliases: ["жёлтый", "желтый", "золото"] },
	{ id: "green", name: "ярь", aliases: ["ярь-медянка", "зелёный", "зеленый"] },
	{ id: "blue", name: "лазурь", aliases: ["лазурит", "синий"] },
	{ id: "purple", name: "пурпур", aliases: ["фиолетовый"] },
	{ id: "brown", name: "сепия", aliases: ["коричневый"] },
	{ id: "gray", name: "сажа", aliases: ["серый", "чёрный", "черный"] },
];
