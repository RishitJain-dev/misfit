import "dotenv/config";
import express from "express";
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRemoteJWKSet, jwtVerify } from "jose";

const app = express();
const port = Number(process.env.PORT) || 3000;
const siteUrl = new URL(process.env.SITE_URL || "https://rishitjain-dev.github.io/misfit/");
const siteOrigin = process.env.SITE_ORIGIN || siteUrl.origin;
const slackClientId = process.env.SLACK_CLIENT_ID || "";
const slackClientSecret = process.env.SLACK_CLIENT_SECRET || "";
const slackTeamId = process.env.SLACK_TEAM_ID || "";
const slackRedirectUri = process.env.SLACK_REDIRECT_URI || "";
const slackBotToken = process.env.SLACK_BOT_TOKEN || "";
const slackDmHashSecret = process.env.SLACK_DM_HASH_SECRET || "";
const thankYouDmStorePath = process.env.SLACK_DM_SENT_FILE
	? resolve(process.env.SLACK_DM_SENT_FILE)
	: "";
const oauthStateTtlMs = 10 * 60 * 1000;
const authCodeTtlMs = 60 * 1000;
const sessionTtlMs = 12 * 60 * 60 * 1000;
const onlineWindowMs = 90 * 1000;
const oauthJwks = createRemoteJWKSet(new URL("https://slack.com/openid/connect/keys"));
const pendingStates = new Map();
const pendingAuthCodes = new Map();
const sessions = new Map();
const sentThankYouDmKeys = new Set();
const pendingThankYouDms = new Map();

app.disable("x-powered-by");
app.use(express.json({ limit: "8kb" }));
app.use(express.urlencoded({ extended: false, limit: "8kb" }));

app.use((req, res, next) => {
	const origin = req.get("Origin");
	if (origin === siteOrigin) {
		res.setHeader("Access-Control-Allow-Origin", siteOrigin);
		res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
		res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
		res.setHeader("Access-Control-Max-Age", "600");
		res.setHeader("Vary", "Origin");
	}

	if (req.method === "OPTIONS") {
		if (origin !== siteOrigin) {
			return res.sendStatus(403);
		}
		return res.sendStatus(204);
	}

	next();
});

function isSlackConfigured() {
	return Boolean(slackClientId && slackClientSecret && slackTeamId && slackRedirectUri);
}

function isThankYouDmConfigured() {
	return Boolean(slackBotToken && slackDmHashSecret.length >= 32 && thankYouDmStorePath);
}

function loadThankYouDmRecords() {
	if (!thankYouDmStorePath) {
		return;
	}

	let records;
	try {
		records = JSON.parse(readFileSync(thankYouDmStorePath, "utf8"));
	} catch (error) {
		if (error.code !== "ENOENT") {
			throw error;
		}
		mkdirSync(dirname(thankYouDmStorePath), { recursive: true });
		writeFileSync(thankYouDmStorePath, "[]\n", { flag: "wx", mode: 0o600 });
		return;
	}

	if (!Array.isArray(records) || records.some((key) => (
		typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)
	))) {
		throw new Error("The thank-you DM record file must contain an array of SHA-256 HMAC keys.");
	}

	records.forEach((key) => sentThankYouDmKeys.add(key));
}

function persistThankYouDmRecords() {
	const temporaryPath = `${thankYouDmStorePath}.${process.pid}.tmp`;
	writeFileSync(temporaryPath, `${JSON.stringify(Array.from(sentThankYouDmKeys))}\n`, { mode: 0o600 });
	renameSync(temporaryPath, thankYouDmStorePath);
}

loadThankYouDmRecords();

function randomToken() {
	return randomBytes(32).toString("base64url");
}

function getCookie(req, name) {
	const cookies = req.headers.cookie?.split(";") || [];
	for (const cookie of cookies) {
		const separator = cookie.indexOf("=");
		if (separator < 0 || cookie.slice(0, separator).trim() !== name) {
			continue;
		}

		try {
			return decodeURIComponent(cookie.slice(separator + 1).trim());
		} catch {
			return "";
		}
	}
	return "";
}

function setOAuthCookie(res, name, value, maxAge) {
	res.append(
		"Set-Cookie",
		`${name}=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/auth/slack/callback; HttpOnly; Secure; SameSite=None`,
	);
}

function clearOAuthCookies(res) {
	for (const name of ["misfit_oauth_state", "misfit_oauth_nonce"]) {
		res.append(
			"Set-Cookie",
			`${name}=; Max-Age=0; Path=/auth/slack/callback; HttpOnly; Secure; SameSite=None`,
		);
	}
}

function redirectToSite(res, values) {
	const destination = new URL(siteUrl);
	destination.hash = new URLSearchParams(values).toString();
	res.redirect(303, destination.toString());
}

function requireSiteOrigin(req, res, next) {
	if (req.get("Origin") !== siteOrigin) {
		return res.status(403).json({ error: "origin_not_allowed" });
	}
	next();
}

function requireSession(req, res, next) {
	const authorization = req.get("Authorization") || "";
	const match = authorization.match(/^Bearer ([A-Za-z0-9_-]+)$/);
	const token = match?.[1];
	const session = token ? sessions.get(token) : null;

	if (!session || session.expiresAt <= Date.now()) {
		if (token) {
			sessions.delete(token);
		}
		return res.status(401).json({ error: "session_expired" });
	}

	req.sessionToken = token;
	req.session = session;
	next();
}

async function postForm(url, values) {
	const response = await fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(values),
	});

	if (!response.ok) {
		throw new Error(`Slack returned HTTP ${response.status}`);
	}

	return response.json();
}

async function postSlackApi(method, values) {
	const response = await fetch(`https://slack.com/api/${method}`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${slackBotToken}`,
			"Content-Type": "application/x-www-form-urlencoded",
		},
		body: new URLSearchParams(values),
	});

	if (!response.ok) {
		throw new Error(`Slack ${method} returned HTTP ${response.status}`);
	}

	const result = await response.json();
	if (!result.ok) {
		throw new Error(`Slack ${method} failed: ${result.error || "invalid_response"}`);
	}
	return result;
}

async function sendThankYouDm(userId) {
	if (!isThankYouDmConfigured()) {
		return "not_configured";
	}

	const recipientKey = createHmac("sha256", slackDmHashSecret).update(userId).digest("hex");
	if (sentThankYouDmKeys.has(recipientKey)) {
		return "already_sent";
	}

	const pending = pendingThankYouDms.get(recipientKey);
	if (pending) {
		return pending;
	}

	const request = (async () => {
		const conversation = await postSlackApi("conversations.open", { users: userId });
		const channelId = conversation.channel?.id;
		if (typeof channelId !== "string") {
			throw new Error("Slack did not return a DM conversation ID.");
		}

		await postSlackApi("chat.postMessage", {
			channel: channelId,
			text: "Thanks for your interest in Misfit! We're excited you're here.",
		});

		sentThankYouDmKeys.add(recipientKey);
		try {
			persistThankYouDmRecords();
		} catch (error) {
			console.error(
				"Thank-you DM was sent, but its one-time record could not be saved:",
				error instanceof Error ? error.message : "Unknown error",
			);
			return "sent_unrecorded";
		}
		return "sent";
	})();

	pendingThankYouDms.set(recipientKey, request);
	try {
		return await request;
	} finally {
		pendingThankYouDms.delete(recipientKey);
	}
}

function getCallbackParameters(req) {
	return req.method === "POST" ? req.body : req.query;
}

function pruneExpiredRecords() {
	const now = Date.now();
	for (const [state, record] of pendingStates) {
		if (record.expiresAt <= now) pendingStates.delete(state);
	}
	for (const [code, record] of pendingAuthCodes) {
		if (record.expiresAt <= now) pendingAuthCodes.delete(code);
	}
	for (const [token, record] of sessions) {
		if (record.expiresAt <= now) sessions.delete(token);
	}
}

app.get("/health", (_req, res) => {
	res.json({
		ok: true,
		slackConfigured: isSlackConfigured(),
		thankYouDmConfigured: isThankYouDmConfigured(),
	});
});

app.post("/auth/slack", requireSiteOrigin, (req, res) => {
	if (!isSlackConfigured()) {
		return res.status(503).send("Slack sign-in has not been configured on this server.");
	}

	pruneExpiredRecords();
	const state = randomToken();
	const nonce = randomToken();
	pendingStates.set(state, {
		nonce,
		thankYouDmConsent: req.body.thank_you_dm_consent === "1",
		expiresAt: Date.now() + oauthStateTtlMs,
	});
	setOAuthCookie(res, "misfit_oauth_state", state, Math.floor(oauthStateTtlMs / 1000));
	setOAuthCookie(res, "misfit_oauth_nonce", nonce, Math.floor(oauthStateTtlMs / 1000));

	const authorizeUrl = new URL("https://slack.com/openid/connect/authorize");
	authorizeUrl.search = new URLSearchParams({
		client_id: slackClientId,
		scope: "openid profile",
		response_type: "code",
		response_mode: "form_post",
		redirect_uri: slackRedirectUri,
		state,
		nonce,
		team: slackTeamId,
	}).toString();

	res.redirect(302, authorizeUrl.toString());
});

async function handleSlackCallback(req, res) {
	const parameters = getCallbackParameters(req);
	const state = typeof parameters.state === "string" ? parameters.state : "";
	const cookieState = getCookie(req, "misfit_oauth_state");
	const cookieNonce = getCookie(req, "misfit_oauth_nonce");
	clearOAuthCookies(res);

	if (parameters.error) {
		return redirectToSite(res, { slack_error: "access_denied" });
	}

	const stateRecord = pendingStates.get(state);
	pendingStates.delete(state);
	if (!state || state !== cookieState || !stateRecord || stateRecord.expiresAt <= Date.now()) {
		return redirectToSite(res, { slack_error: "invalid_state" });
	}
	if (!cookieNonce || cookieNonce !== stateRecord.nonce) {
		return redirectToSite(res, { slack_error: "invalid_state" });
	}

	const code = typeof parameters.code === "string" ? parameters.code : "";
	if (!code || !isSlackConfigured()) {
		return redirectToSite(res, { slack_error: "sign_in_failed" });
	}

	try {
		const tokenResponse = await postForm("https://slack.com/api/openid.connect.token", {
			client_id: slackClientId,
			client_secret: slackClientSecret,
			code,
			grant_type: "authorization_code",
			redirect_uri: slackRedirectUri,
		});
		if (!tokenResponse.ok || !tokenResponse.id_token || !tokenResponse.access_token) {
			throw new Error(`Slack token exchange failed: ${tokenResponse.error || "invalid_response"}`);
		}

		const { payload } = await jwtVerify(tokenResponse.id_token, oauthJwks, {
			issuer: "https://slack.com",
			audience: slackClientId,
			algorithms: ["RS256"],
			requiredClaims: ["sub", "nonce", "https://slack.com/team_id"],
		});
		if (payload.nonce !== stateRecord.nonce) {
			return redirectToSite(res, { slack_error: "invalid_state" });
		}
		if (
			payload["https://slack.com/team_id"] !== slackTeamId
			|| typeof payload.sub !== "string"
		) {
			return redirectToSite(res, { slack_error: "wrong_workspace" });
		}

		const profileResponse = await fetch("https://slack.com/api/openid.connect.userInfo", {
			method: "POST",
			headers: { Authorization: `Bearer ${tokenResponse.access_token}` },
		});
		if (!profileResponse.ok) {
			throw new Error(`Slack profile lookup returned HTTP ${profileResponse.status}`);
		}

		const profile = await profileResponse.json();
		if (!profile.ok) {
			throw new Error(`Slack profile lookup failed: ${profile.error || "invalid_response"}`);
		}
		if (
			profile.sub !== payload.sub
			|| profile["https://slack.com/team_id"] !== slackTeamId
		) {
			return redirectToSite(res, { slack_error: "wrong_workspace" });
		}

		const avatarUrl = profile["https://slack.com/user_image_192"] || profile.picture || "";
		const authCode = randomToken();
		pendingAuthCodes.set(authCode, {
			expiresAt: Date.now() + authCodeTtlMs,
			thankYouDmConsent: stateRecord.thankYouDmConsent,
			user: {
				id: payload.sub,
				name: typeof profile.name === "string" && profile.name.trim()
					? profile.name.trim()
					: "Hack Club member",
				avatarUrl: typeof avatarUrl === "string" && avatarUrl.startsWith("https://")
					? avatarUrl
					: "",
			},
		});

		redirectToSite(res, { slack_code: authCode });
	} catch (error) {
		console.error("Slack sign-in failed:", error instanceof Error ? error.message : "Unknown error");
		redirectToSite(res, { slack_error: "sign_in_failed" });
	}
}

app.get("/auth/slack/callback", handleSlackCallback);
app.post("/auth/slack/callback", handleSlackCallback);

app.post("/auth/exchange", requireSiteOrigin, async (req, res) => {
	pruneExpiredRecords();
	const code = typeof req.body?.code === "string" ? req.body.code : "";
	const pending = pendingAuthCodes.get(code);
	pendingAuthCodes.delete(code);

	if (!pending || pending.expiresAt <= Date.now()) {
		return res.status(400).json({ error: "invalid_or_expired_code" });
	}

	const token = randomToken();
	const now = Date.now();
	sessions.set(token, {
		...pending.user,
		lastSeenAt: now,
		expiresAt: now + sessionTtlMs,
	});

	let thankYouDmStatus = "not_requested";
	if (pending.thankYouDmConsent) {
		try {
			thankYouDmStatus = await sendThankYouDm(pending.user.id);
		} catch (error) {
			console.error("Slack thank-you DM failed:", error instanceof Error ? error.message : "Unknown error");
			thankYouDmStatus = "failed";
		}
	}

	res.setHeader("Cache-Control", "no-store");
	res.json({
		token,
		user: { id: pending.user.id, name: pending.user.name, avatarUrl: pending.user.avatarUrl },
		thankYouDmStatus,
	});
});

app.get("/api/presence", (req, res) => {
	pruneExpiredRecords();
	const now = Date.now();
	const onlineUsers = new Map();

	for (const session of sessions.values()) {
		if (now - session.lastSeenAt <= onlineWindowMs) {
			onlineUsers.set(session.id, {
				id: session.id,
				name: session.name,
				avatarUrl: session.avatarUrl,
			});
		}
	}

	res.setHeader("Cache-Control", "no-store");
	res.json({ users: Array.from(onlineUsers.values()) });
});

app.post("/api/heartbeat", requireSiteOrigin, requireSession, (req, res) => {
	req.session.lastSeenAt = Date.now();
	res.json({ ok: true, user: { id: req.session.id, name: req.session.name } });
});

app.post("/api/logout", requireSiteOrigin, requireSession, (req, res) => {
	sessions.delete(req.sessionToken);
	res.json({ ok: true });
});

app.use((error, _req, res, _next) => {
	console.error("API request failed:", error instanceof Error ? error.message : "Unknown error");
	res.status(500).json({ error: "internal_error" });
});

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	app.listen(port, () => {
		console.log(`Misfit Slack API listening on port ${port}`);
	});
}

export { sendThankYouDm };
