// Сборка плагина: src/main.ts → main.js. `node esbuild.config.mjs production` — один раз, без карт кода.
import esbuild from "esbuild";
import { builtinModules } from "node:module";

const production = process.argv[2] === "production";

const context = await esbuild.context({
	entryPoints: ["src/main.ts"],
	bundle: true,
	external: ["obsidian", "electron", ...builtinModules],
	format: "cjs",
	target: "es2021",
	// styles.css внутри main.js: если на устройстве остался старый файл стилей, плагин поставит свои
	loader: { ".css": "text" },
	logLevel: "info",
	sourcemap: production ? false : "inline",
	treeShaking: true,
	minify: false,
	outfile: "main.js",
	banner: { js: "/* Ars Sync — синхронизация без серверов для Obsidian. NOEASY, лицензия MIT. Собрано из src/, правьте исходники. */" },
});

if (production) {
	await context.rebuild();
	await context.dispose();
} else {
	await context.watch();
}
