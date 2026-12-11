// «История слияний» — обычная заметка `Ars Sync/История слияний.md`, ездит как все. Пишется так же, как
// у Mappa: дата и ссылка, «Осталось» и «Было на …». Записи можно удалять.

import type { MergeConflict } from "./merge3";
import { linkTo } from "./paths";

export const HISTORY_INTRO =
	"Ars Sync пишет сюда, когда одно и то же место поправили по-разному на двух устройствах, пока они не видели друг друга: в заметке остаётся более поздняя правка, а другая — здесь. Записи можно удалять.";

export type HistoryItem =
	| { type: "lines"; path: string; kept: string; other: string; conflicts: MergeConflict[] }
	| { type: "copy"; path: string; kept: string; other: string; copy: string }
	| { type: "text"; path: string; kept: string; other: string; text: string }
	| { type: "kept"; path: string; deletedOn: string }
	| { type: "renamed"; path: string; other: string }
	| { type: "aside"; dir: string; paths: string[] };

export function when(ms: number): string {
	const d = new Date(ms);
	return `${d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" })}, ${d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
}

const shown = (lines: string[]) => (lines.length ? lines.map((l) => `\t${l.replace(/^\s+/, "") || "(пустая строка)"}`) : ["\t(убрано)"]);

export function historyBlock(items: HistoryItem[], now: number): string {
	const out: string[] = [];
	for (const it of items) {
		if (it.type === "aside") {
			out.push(`## ${when(now)} · Первая сверка`, "", `Отложено в «${it.dir}» (${it.paths.length}):`);
			for (const p of it.paths.slice(0, 200)) out.push(`- ${p}`);
			if (it.paths.length > 200) out.push(`- … и ещё ${it.paths.length - 200}`);
			out.push("");
			continue;
		}
		out.push(`## ${when(now)} · ${linkTo(it.path)}`, "");
		if (it.type === "lines") {
			for (const c of it.conflicts) out.push(`- Осталось (${it.kept}):`, ...shown(c.ours), `- Было на ${it.other}:`, ...shown(c.theirs));
		} else if (it.type === "copy") {
			out.push(`- Изменён на обоих устройствах. На месте — версия с ${it.kept}, версия с ${it.other} — рядом: ${linkTo(it.copy)}`);
		} else if (it.type === "text") {
			const fence = it.text.includes("```") ? "~~~~" : "```";
			out.push(`- Изменён на обоих устройствах. На месте — версия с ${it.kept}, версия с ${it.other}:`, "", fence, it.text, fence);
		} else if (it.type === "kept") {
			out.push(`- Удалён на ${it.deletedOn}, но поправлен на другом устройстве — оставлен.`);
		} else if (it.type === "renamed") {
			out.push(`- Переименован на обоих устройствах по-разному. Осталось это имя, другое было: «${it.other}».`);
		}
		out.push("");
	}
	return out.join("\n");
}
