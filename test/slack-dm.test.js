import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const testDirectory = mkdtempSync(join(tmpdir(), "misfit-slack-dm-"));
const storePath = join(testDirectory, "sent-dms.json");
const botToken = "xoxb-test-token";
const hashSecret = "test-hash-secret-that-is-at-least-32-characters";

process.env.SLACK_BOT_TOKEN = botToken;
process.env.SLACK_DM_HASH_SECRET = hashSecret;
process.env.SLACK_DM_SENT_FILE = storePath;

const originalFetch = globalThis.fetch;
const { sendThankYouDm } = await import("../server.js");
let expectedUserId = "";
let failNextMessage = false;
let requestCount = 0;

globalThis.fetch = async (input, options = {}) => {
	const url = new URL(input);
	const body = new URLSearchParams(options.body);
	assert.equal(options.headers.Authorization, `Bearer ${botToken}`);
	requestCount += 1;

	if (url.pathname.endsWith("/conversations.open")) {
		assert.equal(body.get("users"), expectedUserId);
		return new Response(JSON.stringify({ ok: true, channel: { id: "D_TEST" } }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}

	if (url.pathname.endsWith("/chat.postMessage")) {
		assert.equal(body.get("channel"), "D_TEST");
		assert.equal(body.get("text"), "Thanks for your interest in Misfit! We're excited you're here.");
		if (failNextMessage) {
			failNextMessage = false;
			return new Response(JSON.stringify({ ok: false, error: "message_failed" }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}
		return new Response(JSON.stringify({ ok: true, ts: "1.0" }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}

	throw new Error(`Unexpected Slack API method: ${url.pathname}`);
};

after(() => {
	globalThis.fetch = originalFetch;
	rmSync(testDirectory, { recursive: true, force: true });
});

test("sends one thank-you DM per opted-in Slack member and persists only a keyed digest", async () => {
	expectedUserId = "U_TEST_MEMBER";
	assert.equal(await sendThankYouDm(expectedUserId), "sent");
	assert.equal(requestCount, 2);

	const sentKeys = JSON.parse(readFileSync(storePath, "utf8"));
	const expectedKey = createHmac("sha256", hashSecret).update(expectedUserId).digest("hex");
	assert.deepEqual(sentKeys, [expectedKey]);
	assert.equal(readFileSync(storePath, "utf8").includes(expectedUserId), false);

	assert.equal(await sendThankYouDm(expectedUserId), "already_sent");
	assert.equal(requestCount, 2);
});

test("does not mark a thank-you DM as sent when Slack rejects the message", async () => {
	expectedUserId = "U_RETRY_MEMBER";
	failNextMessage = true;
	await assert.rejects(sendThankYouDm(expectedUserId), /message_failed/);

	const failedKey = createHmac("sha256", hashSecret).update(expectedUserId).digest("hex");
	assert.equal(JSON.parse(readFileSync(storePath, "utf8")).includes(failedKey), false);
	assert.equal(await sendThankYouDm(expectedUserId), "sent");
	assert.equal(JSON.parse(readFileSync(storePath, "utf8")).includes(failedKey), true);
});
