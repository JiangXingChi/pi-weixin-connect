import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(root, "bin", "pi-weixin-connect.mjs");

function dryRun(config) {
	const dir = mkdtempSync(path.join(tmpdir(), "wx-ext-"));
	try {
		const configFile = path.join(dir, "config.json");
		writeFileSync(configFile, JSON.stringify(config));
		const stdout = execFileSync(process.execPath, [bin, "--dry-run"], {
			env: { ...process.env, PIWXCONNECT_CONFIG: configFile },
			encoding: "utf8",
		});
		return JSON.parse(stdout).args;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("default config only loads self", () => {
	const args = dryRun({});
	assert.deepEqual(args.slice(0, 6), ["--mode", "rpc", "--session-id", "pi-weixin-connect-service", "--no-extensions", "--extension"]);
	assert.equal(args.length, 7);
});

test("extensions config adds existing paths and builtin names", () => {
	const dir = mkdtempSync(path.join(tmpdir(), "wx-ext-file-"));
	try {
		const ext = path.join(dir, "pi-status.ts");
		writeFileSync(ext, "export default function () {}\n");
		const args = dryRun({ extensions: [ext, "~/definitely-missing-extension.ts", "builtin:mcp"] });
		const flagIndexes = args.map((value, index) => (value === "--extension" ? index : -1)).filter((index) => index >= 0);
		assert.equal(flagIndexes.length, 3);
		assert.equal(args[flagIndexes[1] + 1], ext);
		assert.equal(args[flagIndexes[2] + 1], "builtin:mcp");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
