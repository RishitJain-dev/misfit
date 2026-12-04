// Token shop carousel: loops forever, drifts on its own, and pauses while
// someone is hovering or tabbing through it.
(() => {
	const AUTOPLAY_SPEED = 0.025; // pixels per millisecond
	const NORMALIZE_DELAY = 120; // ms to wait after scrolling stops

	const shop = document.querySelector(".shop");
	const track = shop?.querySelector(".shop-track");
	if (!shop || !track) return;

	const items = Array.from(track.querySelectorAll(".shop-item"));
	if (items.length === 0) return;

	const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

	let cycleWidth = 0;
	let normalizeTimer = null;
	let animationFrame = null;
	let previousFrameTime = 0;
	let scrollRemainder = 0;
	let pointerInside = false;
	let focusInside = false;

	// A hidden copy of the items on each side lets the track wrap around
	// without the user ever reaching an edge.
	function makeClones() {
		const fragment = document.createDocumentFragment();
		items.forEach((item) => {
			const clone = item.cloneNode(true);
			clone.setAttribute("aria-hidden", "true");
			clone.setAttribute("inert", "");
			clone.removeAttribute("role");
			fragment.append(clone);
		});
		return fragment;
	}

	// Distance between an item and its clone, i.e. one full loop.
	function measureCycleWidth() {
		const allItems = track.querySelectorAll(".shop-item");
		return allItems[items.length * 2].offsetLeft - allItems[items.length].offsetLeft;
	}

	// Jump back into the middle (real) set once we drift into the clones.
	function normalize() {
		if (cycleWidth <= 0) return;
		if (track.scrollLeft < cycleWidth) {
			track.scrollLeft += cycleWidth;
		} else if (track.scrollLeft >= cycleWidth * 2) {
			track.scrollLeft -= cycleWidth;
		}
	}

	function step(timestamp) {
		if (previousFrameTime !== 0) {
			const elapsed = Math.min(timestamp - previousFrameTime, 50);
			scrollRemainder += elapsed * AUTOPLAY_SPEED;

			// scrollLeft only moves in whole pixels, so the leftover fraction
			// is applied as a transform to keep the motion smooth.
			const wholePixels = Math.floor(scrollRemainder);
			if (wholePixels > 0) {
				track.scrollLeft += wholePixels;
				scrollRemainder -= wholePixels;
				normalize();
			}
			track.style.setProperty("--shop-auto-offset", `${-scrollRemainder}px`);
		}

		previousFrameTime = timestamp;
		animationFrame = window.requestAnimationFrame(step);
	}

	function updateAutoplay() {
		const paused = pointerInside || focusInside || document.hidden || reducedMotion.matches;

		if (paused && animationFrame !== null) {
			window.cancelAnimationFrame(animationFrame);
			animationFrame = null;
			previousFrameTime = 0;
		} else if (!paused && animationFrame === null) {
			animationFrame = window.requestAnimationFrame(step);
		}
	}

	track.prepend(makeClones());
	track.append(makeClones());
	cycleWidth = measureCycleWidth();
	track.scrollLeft = cycleWidth;

	track.addEventListener("scroll", () => {
		window.clearTimeout(normalizeTimer);
		normalizeTimer = window.setTimeout(normalize, NORMALIZE_DELAY);
	}, { passive: true });

	window.addEventListener("resize", () => {
		cycleWidth = measureCycleWidth();
		normalize();
	});

	shop.querySelectorAll(".shop-control").forEach((button) => {
		button.addEventListener("click", () => {
			track.scrollBy({
				left: Number(button.dataset.direction) * track.clientWidth * 0.8,
				behavior: reducedMotion.matches ? "auto" : "smooth",
			});
		});
	});

	shop.addEventListener("pointerenter", () => {
		pointerInside = true;
		updateAutoplay();
	});

	shop.addEventListener("pointerleave", () => {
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
})();
