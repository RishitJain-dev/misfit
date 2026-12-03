const shop = document.querySelector(".shop");
const track = shop.querySelector(".shop-track");
const lightbar = document.querySelector(".lightbar");
const controls = shop.querySelectorAll(".shop-control");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const items = Array.from(track.querySelectorAll(".shop-item"));

let normalizeTimer = null;
let animationFrame = null;
let previousFrameTime = 0;
let autoScrollRemainder = 0;
let lightbarScrollFrame = null;
let lightbarScrollTime = 0;
let lightbarScrollTarget = lightbar.scrollTop;
let cycleWidth = 0;
let pointerInside = false;
let focusInside = false;

function cloneItems() {
	const before = document.createDocumentFragment();
	const after = document.createDocumentFragment();

	items.forEach((item) => {
		const beforeClone = item.cloneNode(true);
		const afterClone = item.cloneNode(true);
		beforeClone.setAttribute("aria-hidden", "true");
		afterClone.setAttribute("aria-hidden", "true");
		beforeClone.setAttribute("inert", "");
		afterClone.setAttribute("inert", "");
		beforeClone.removeAttribute("role");
		afterClone.removeAttribute("role");
		before.append(beforeClone);
		after.append(afterClone);
	});

	track.insertBefore(before, items[0]);
	track.append(after);
}

function getCycleWidth() {
	const allItems = track.querySelectorAll(".shop-item");
	return allItems[items.length * 2].offsetLeft - allItems[items.length].offsetLeft;
}

function setScrollLeftImmediately(position) {
	const previousBehavior = track.style.scrollBehavior;
	track.style.scrollBehavior = "auto";
	track.scrollLeft = position;
	track.style.scrollBehavior = previousBehavior;
}

function normalizeCarousel() {
	if (track.scrollLeft < cycleWidth) {
		setScrollLeftImmediately(track.scrollLeft + cycleWidth);
	} else if (track.scrollLeft >= cycleWidth * 2) {
		setScrollLeftImmediately(track.scrollLeft - cycleWidth);
	}
}

function pauseAutoplay() {
	if (animationFrame !== null) {
		window.cancelAnimationFrame(animationFrame);
		animationFrame = null;
	}
	previousFrameTime = 0;
}

function animateCarousel(timestamp) {
	if (previousFrameTime !== 0) {
		const elapsed = Math.min(timestamp - previousFrameTime, 50);
		autoScrollRemainder += elapsed * 0.025;
		const pixelsToMove = Math.floor(autoScrollRemainder);
		if (pixelsToMove > 0) {
			track.scrollLeft += pixelsToMove;
			autoScrollRemainder -= pixelsToMove;
			normalizeCarousel();
		}
		track.style.setProperty("--shop-auto-offset", `${-autoScrollRemainder}px`);
	}

	previousFrameTime = timestamp;
	animationFrame = window.requestAnimationFrame(animateCarousel);
}

cloneItems();
cycleWidth = getCycleWidth();
setScrollLeftImmediately(cycleWidth);

track.addEventListener("scroll", () => {
	window.clearTimeout(normalizeTimer);
	normalizeTimer = window.setTimeout(normalizeCarousel, 120);
});

window.addEventListener("resize", () => {
	cycleWidth = getCycleWidth();
	normalizeCarousel();
});

function updateAutoplay() {
	if (pointerInside || focusInside || document.hidden || reducedMotion.matches) {
		pauseAutoplay();
		return;
	}

	if (animationFrame === null) {
		animationFrame = window.requestAnimationFrame(animateCarousel);
	}
}

function animateLightbarScroll(timestamp) {
	const elapsed = lightbarScrollTime === 0 ? 16 : Math.min(timestamp - lightbarScrollTime, 50);
	const remaining = lightbarScrollTarget - lightbar.scrollTop;
	lightbarScrollTime = timestamp;

	if (Math.abs(remaining) < 1) {
		lightbar.scrollTop = lightbarScrollTarget;
		lightbarScrollFrame = null;
		lightbarScrollTime = 0;
		return;
	}

	lightbar.scrollTop += remaining * (1 - Math.exp(-elapsed / 70));
	lightbarScrollFrame = window.requestAnimationFrame(animateLightbarScroll);
}

controls.forEach((button) => {
	button.addEventListener("click", () => {
		const direction = Number(button.dataset.direction);
		const behavior = reducedMotion.matches ? "auto" : "smooth";
		track.scrollBy({ left: direction * track.clientWidth * 0.8, behavior });
	});
});

shop.addEventListener("mouseenter", () => {
	pointerInside = true;
	updateAutoplay();
});

shop.addEventListener("mouseleave", () => {
	pointerInside = false;
	updateAutoplay();
});

shop.addEventListener("focusin", () => {
	focusInside = true;
	updateAutoplay();
});

shop.addEventListener("focusout", (event) => {
	if (!shop.contains(event.relatedTarget)) {
		focusInside = false;
		updateAutoplay();
	}
});

document.addEventListener("visibilitychange", updateAutoplay);
reducedMotion.addEventListener("change", updateAutoplay);
updateAutoplay();

document.addEventListener("wheel", (event) => {
	if (event.ctrlKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
		return;
	}

	const multiplier = event.deltaMode === WheelEvent.DOM_DELTA_LINE
		? 16
		: event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? lightbar.clientHeight : 1;
	const maximumScroll = lightbar.scrollHeight - lightbar.clientHeight;
	lightbarScrollTarget = Math.max(
		0,
		Math.min(maximumScroll, (lightbarScrollFrame === null ? lightbar.scrollTop : lightbarScrollTarget) + event.deltaY * multiplier),
	);
	if (reducedMotion.matches) {
		lightbar.scrollTop = lightbarScrollTarget;
	} else if (lightbarScrollFrame === null) {
		lightbarScrollFrame = window.requestAnimationFrame(animateLightbarScroll);
	}
	event.preventDefault();
}, { passive: false });

const slackPresence = document.querySelector(".slack-presence");

if (slackPresence) {
	const apiUrlMeta = document.querySelector('meta[name="misfit-api-url"]');
	const apiBaseUrl = apiUrlMeta?.content.trim().replace(/\/+$/, "") || "";
	const signInButton = document.querySelector("#slack-sign-in");
	const signOutButton = document.querySelector("#slack-sign-out");
	const thankYouDmConsent = document.querySelector("#slack-dm-consent");
	const authStatus = document.querySelector("#slack-auth-status");
	const onlineStatus = document.querySelector("#slack-online-status");
	const bubbles = document.querySelector("#slack-bubbles");
	const presenceInterval = 30_000;
	const tokenStorageKey = "misfitSlackSession";
	let sessionToken = window.sessionStorage.getItem(tokenStorageKey) || "";
	let callbackMessage = "";

	async function apiRequest(path, options = {}) {
		const response = await fetch(`${apiBaseUrl}${path}`, options);
		let result = {};
		try {
			result = await response.json();
		} catch {
			result = {};
		}

		if (!response.ok) {
			const error = new Error(result.error || `Request failed (${response.status})`);
			error.status = response.status;
			throw error;
		}
		return result;
	}

	function setSignedInUi(signedIn) {
		signInButton.hidden = signedIn;
		signOutButton.hidden = !signedIn;
	}

	function getSlackErrorMessage(error) {
		const messages = {
			access_denied: "Slack sign-in was cancelled.",
			invalid_state: "The sign-in expired. Please try again.",
			wrong_workspace: "Sign in with a Hack Club workspace account.",
			sign_in_failed: "Slack sign-in failed. Please try again.",
		};
		return messages[error] || messages.sign_in_failed;
	}

	function renderPresence(users) {
		const fragment = document.createDocumentFragment();
		const shownUsers = new Set();

		users.forEach((user) => {
			if (!user || typeof user.id !== "string" || shownUsers.has(user.id)) {
				return;
			}
			shownUsers.add(user.id);

			const name = typeof user.name === "string" && user.name.trim()
				? user.name.trim()
				: "Hack Club member";
			const bubble = document.createElement("span");
			bubble.className = "slack-bubble";
			bubble.setAttribute("role", "listitem");
			bubble.setAttribute("aria-label", `${name} is signed in`);
			bubble.title = name;

			if (typeof user.avatarUrl === "string" && user.avatarUrl.startsWith("https://")) {
				const image = document.createElement("img");
				image.src = user.avatarUrl;
				image.alt = name;
				image.loading = "lazy";
				image.addEventListener("error", () => {
					bubble.textContent = name.charAt(0).toUpperCase();
				}, { once: true });
				bubble.append(image);
			} else {
				bubble.textContent = name.charAt(0).toUpperCase();
			}

			fragment.append(bubble);
		});

		bubbles.replaceChildren(fragment);
		const count = shownUsers.size;
		onlineStatus.textContent = count === 0
			? "No signed-in members online right now."
			: `${count} Hack Club member${count === 1 ? "" : "s"} online`;
	}

	async function refreshPresence() {
		try {
			const result = await apiRequest("/api/presence");
			renderPresence(Array.isArray(result.users) ? result.users : []);
		} catch {
			onlineStatus.textContent = "Could not load online members.";
		}
	}

	async function refreshSession() {
		if (!sessionToken) {
			return false;
		}

		try {
			const result = await apiRequest("/api/heartbeat", {
				method: "POST",
				headers: { Authorization: `Bearer ${sessionToken}` },
			});
			authStatus.textContent = `Signed in as ${result.user.name}.`;
			setSignedInUi(true);
			return true;
		} catch (error) {
			if (error.status === 401) {
				window.sessionStorage.removeItem(tokenStorageKey);
				sessionToken = "";
				setSignedInUi(false);
				authStatus.textContent = "Your Slack sign-in expired. Please sign in again.";
			} else {
				authStatus.textContent = "Could not refresh your Slack sign-in.";
			}
			return false;
		}
	}

	async function processSlackCallback() {
		const parameters = new URLSearchParams(window.location.hash.slice(1));
		const code = parameters.get("slack_code");
		const error = parameters.get("slack_error");
		if (!code && !error) {
			return;
		}

		window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
		if (error) {
			callbackMessage = getSlackErrorMessage(error);
			authStatus.textContent = callbackMessage;
			return;
		}
		if (!apiBaseUrl) {
			callbackMessage = "Slack sign-in needs a configured API server.";
			authStatus.textContent = callbackMessage;
			return;
		}

		authStatus.textContent = "Finishing Slack sign-in…";
		try {
			const result = await apiRequest("/auth/exchange", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code }),
			});
			sessionToken = result.token;
			window.sessionStorage.setItem(tokenStorageKey, sessionToken);
			const signInStatus = `Signed in as ${result.user.name}.`;
			const dmMessages = {
				sent: " The Misfit bot sent you a thank-you DM.",
				already_sent: " Your thank-you DM was already sent.",
				not_configured: " Thank-you DMs are not configured yet.",
				failed: " The Misfit bot could not send your thank-you DM.",
				sent_unrecorded: " Your thank-you DM was sent, but the repeat-prevention record could not be saved.",
			};
			authStatus.textContent = signInStatus + (dmMessages[result.thankYouDmStatus] || "");
			thankYouDmConsent.checked = false;
			setSignedInUi(true);
		} catch {
			callbackMessage = "Could not finish Slack sign-in. Please try again.";
			authStatus.textContent = callbackMessage;
		}
	}

	async function initializeSlackPresence() {
		await processSlackCallback();

		if (!apiBaseUrl) {
			signInButton.disabled = true;
			authStatus.textContent = "Slack sign-in is being set up.";
			onlineStatus.textContent = "Online bubbles will appear here once Slack is connected.";
			return;
		}

		try {
			const health = await apiRequest("/health");
			signInButton.disabled = !health.slackConfigured;
			if (!health.slackConfigured) {
				authStatus.textContent = "The Slack app is not configured on the API server yet.";
			} else if (!callbackMessage && !sessionToken) {
				authStatus.textContent = "Sign in with Hack Club Slack to add your bubble; visitors can see it while you're online.";
			}
		} catch {
			signInButton.disabled = true;
			authStatus.textContent = "Could not reach the Slack sign-in server.";
		}

		setSignedInUi(Boolean(sessionToken));
		if (sessionToken) {
			await refreshSession();
		}
		await refreshPresence();
	}

	signInButton.addEventListener("click", () => {
		if (apiBaseUrl && !signInButton.disabled) {
			const signInForm = document.createElement("form");
			signInForm.method = "POST";
			signInForm.action = `${apiBaseUrl}/auth/slack`;

			const consent = document.createElement("input");
			consent.type = "hidden";
			consent.name = "thank_you_dm_consent";
			consent.value = thankYouDmConsent.checked ? "1" : "0";
			signInForm.append(consent);
			document.body.append(signInForm);
			signInForm.submit();
		}
	});

	signOutButton.addEventListener("click", async () => {
		signOutButton.disabled = true;
		let logoutMessage = "Signed out.";
		try {
			await apiRequest("/api/logout", {
				method: "POST",
				headers: { Authorization: `Bearer ${sessionToken}` },
			});
		} catch {
			logoutMessage = "Signed out here; your bubble may take a moment to disappear.";
		}
		window.sessionStorage.removeItem(tokenStorageKey);
		sessionToken = "";
		setSignedInUi(false);
		authStatus.textContent = logoutMessage;
		signOutButton.disabled = false;
		await refreshPresence();
	});

	window.setInterval(() => {
		if (document.hidden) {
			return;
		}
		void refreshPresence();
		if (sessionToken) {
			void refreshSession();
		}
	}, presenceInterval);

	document.addEventListener("visibilitychange", () => {
		if (!document.hidden) {
			void refreshPresence();
			if (sessionToken) {
				void refreshSession();
			}
		}
	});

	void initializeSlackPresence();
}