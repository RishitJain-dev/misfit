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