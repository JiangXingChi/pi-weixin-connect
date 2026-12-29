/**
 * 本地 HTTP 发送入口：让外部进程（如 /root/work 的调度循环）能主动发微信消息。
 *
 * 只监听 127.0.0.1，且需要 ~/.pi/agent/.pi-weixin/send.token（600）里的 token。
 * 真正发送仍走 WeixinBridge.sendProactive()：必须已有该用户的 context_token
 * 且在 sessionWindowHours 窗口内（否则返回明确错误，不会绕过协议限制）。
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { randomBytes } from "node:crypto";

export function ensureSendToken(tokenPath) {
	try {
		const existing = fs.readFileSync(tokenPath, "utf8").trim();
		if (existing.length >= 32) return existing;
	} catch {
		// create below
	}
	const token = randomBytes(24).toString("hex");
	fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
	fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
	try {
		fs.chmodSync(tokenPath, 0o600);
	} catch {
		// ignore
	}
	return token;
}

function sendJson(res, status, payload) {
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": Buffer.byteLength(body),
	});
	res.end(body);
}

function readJson(req, limit = 128 * 1024) {
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks = [];
		req.on("data", (chunk) => {
			size += chunk.length;
			if (size > limit) {
				reject(new Error("request body too large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8").trim();
			if (!raw) return resolve({});
			try {
				resolve(JSON.parse(raw));
			} catch (err) {
				reject(new Error(`invalid json: ${err?.message ?? err}`));
			}
		});
		req.on("error", reject);
	});
}

const CODE_STATUS = Object.freeze({
	invalid: 400,
	no_target: 409,
	no_token: 409,
	window_expired: 409,
	not_sent: 502,
	send_failed: 502,
	stopped: 503,
});

export function startProactiveServer(bridge, { host = "127.0.0.1", port = 18790, tokenPath, log } = {}) {
	const token = tokenPath ? ensureSendToken(tokenPath) : "";
	const server = http.createServer(async (req, res) => {
		try {
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			if (req.method === "GET" && url.pathname === "/health") {
				return sendJson(res, 200, { ok: true, service: "pi-weixin-connect-proactive" });
			}
			const auth = String(req.headers.authorization ?? "");
			if (token && auth !== `Bearer ${token}`) {
				return sendJson(res, 401, { ok: false, error: "unauthorized" });
			}
			if (req.method === "GET" && url.pathname === "/status") {
				return sendJson(res, 200, {
					ok: true,
					targets: bridge.listProactiveTargets?.(),
					stats: bridge.status?.stats,
				});
			}
			if (req.method === "POST" && url.pathname === "/send") {
				let payload;
				try {
					payload = await readJson(req);
				} catch (err) {
					return sendJson(res, 400, { ok: false, code: "invalid", error: err?.message ?? String(err) });
				}
				const text = typeof payload?.text === "string" ? payload.text : payload?.message;
				const to = typeof payload?.to === "string" && payload.to.trim() ? payload.to.trim() : undefined;
				if (typeof text !== "string" || !text.trim()) {
					return sendJson(res, 400, { ok: false, code: "invalid", error: "text is required" });
				}
				const result = await bridge.sendProactive(text, { to });
				const status = result.ok ? 200 : CODE_STATUS[result.code] ?? 502;
				log?.info?.(`主动发送 ${result.ok ? "成功" : "失败"}(${result.code ?? "?"}) sent=${result.sent}`);
				return sendJson(res, status, result);
			}
			return sendJson(res, 404, { ok: false, error: "not found" });
		} catch (err) {
			log?.error?.(`主动发送服务内部错误：${err?.stack ?? err}`);
			if (!res.headersSent) return sendJson(res, 500, { ok: false, error: err?.message ?? String(err) });
			try {
				res.end();
			} catch {
				// ignore
			}
		}
	});
	server.on("error", (err) => {
		log?.warn?.(`本地发送入口启动失败 (${host}:${port})：${err?.message ?? err}`);
	});
	server.listen(port, host, () => {
		log?.info?.(`本地发送入口监听 http://${host}:${port}（token: ${tokenPath}）`);
	});
	server.unref?.();
	return server;
}

export function stopProactiveServer(server) {
	if (!server) return;
	try {
		server.closeAllConnections?.();
		server.close();
	} catch {
		// ignore
	}
}
