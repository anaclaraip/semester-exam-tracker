/* Realm — scroll-driven intro.
 *
 * Scrolling through an invisible track moves a progress value p from 0 to 1,
 * eased towards the scroll position every frame for smooth, inertial motion.
 * Only transforms and opacity change, so everything stays on the GPU.
 *
 *   0.00–0.26  The brain comes alive: regions light up from inside the linework.
 *   0.18–0.92  The camera moves into the brain: exponential zoom towards a focal
 *              point in the cortex, glow intensifying.
 *   0.60–0.88  Light burst: a bloom core, an expanding ring and particles rush
 *              towards the viewer until the screen overexposes to white.
 *   0.86–1.00  The light dissolves into the dashboard, which has been waiting,
 *              fixed, underneath. At 1 it drops back into normal page flow at the
 *              same position, so there is no jump.
 *
 * The dashboard is never blocked: "Enter Realm" plays the sequence quickly,
 * Escape enters at once, it doesn't play again in the same tab, and it can be
 * turned off in Settings. With reduced motion it is a short crossfade.
 */
(function () {
  "use strict";

  const root = document.documentElement;
  const intro = document.getElementById("intro");
  const app = document.getElementById("app");
  if (!intro) return;
  if (!root.classList.contains("intro-active")) {
    intro.remove();
    return;
  }

  const $ = (id) => document.getElementById(id);
  const track = $("intro-track");
  const stage = $("intro-stage");
  const scene = $("intro-scene");
  const halo = $("intro-halo");
  const brain = $("intro-brain");
  const litA = $("intro-lit-a");
  const litB = $("intro-lit-b");
  const litC = $("intro-lit-c");
  const wordmark = $("intro-wordmark");
  const ambient = $("intro-ambient");
  const burst = $("intro-burst");
  const ring = $("intro-ring");
  const particles = $("intro-particles");
  const flash = $("intro-flash");
  const ui = $("intro-ui");
  const hint = ui.querySelector(".intro-hint");
  const enterBtn = $("intro-enter");

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced) root.classList.add("intro-reduced");

  // Where the camera flies to, as a fraction of the brain image: the upper cortex,
  // clear of the wordmark, so the frame fills with engraved folds as it zooms.
  const FOCUS = { x: 0.6, y: 0.14 };
  const ZOOM = 18;

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const seg = (p, a, b) => clamp01((p - a) / (b - a));
  const smooth = (t) => t * t * (3 - 2 * t);
  const easeIn = (t) => t * t * t;
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);

  /* ---------- Setup ---------- */

  app.inert = true;
  window.scrollTo(0, 0);
  scene.style.transformOrigin = `${FOCUS.x * 100}% ${FOCUS.y * 100}%`;

  if (!reduced) {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 44; i++) {
      const dot = document.createElement("span");
      dot.style.setProperty("--a", `${(i * 137.508) % 360}deg`); // golden-angle spread
      dot.style.setProperty("--d", `${16 + ((i * 53) % 72)}vmax`);
      dot.style.setProperty("--s", `${2 + ((i * 7) % 5)}px`);
      dot.style.setProperty("--t", ((i % 6) * 0.035).toFixed(3));
      frag.appendChild(dot);
    }
    particles.appendChild(frag);
  }

  // Offset that brings the focal point to the centre of the screen.
  let pan = { x: 0, y: 0 };
  function measure() {
    const w = scene.offsetWidth;
    const h = scene.offsetHeight;
    pan = {
      x: window.innerWidth / 2 - ((window.innerWidth - w) / 2 + FOCUS.x * w),
      y: window.innerHeight / 2 - ((window.innerHeight - h) / 2 + FOCUS.y * h),
    };
  }

  /* ---------- One frame of the sequence ---------- */

  function render(p) {
    if (reduced) {
      stage.style.opacity = String(1 - smooth(seg(p, 0.1, 0.75)));
      app.style.opacity = String(smooth(seg(p, 0.3, 1)));
      ui.style.opacity = String(1 - smooth(seg(p, 0, 0.35)));
      return;
    }

    // Camera: a gentle approach, then a constant-rate dolly into the focal point.
    const approach = 1 + 0.1 * smooth(seg(p, 0, 0.22));
    const dolly = Math.pow(ZOOM, Math.pow(seg(p, 0.18, 0.92), 1.6));
    const centre = smooth(seg(p, 0.12, 0.6));
    scene.style.transform = `translate3d(${(pan.x * centre).toFixed(2)}px, ${(pan.y * centre).toFixed(2)}px, 0) scale(${(approach * dolly).toFixed(4)})`;

    // Phase 1: regions light up one after another, from inside the strokes.
    litA.style.opacity = smooth(seg(p, 0.03, 0.14)).toFixed(3);
    litB.style.opacity = smooth(seg(p, 0.08, 0.19)).toFixed(3);
    litC.style.opacity = smooth(seg(p, 0.13, 0.26)).toFixed(3);
    // The halo stays restrained so the engraved detail remains readable as we fly in;
    // the ambient wash carries the growing light.
    halo.style.opacity = (0.12 + 0.22 * smooth(seg(p, 0.02, 0.22)) + 0.24 * smooth(seg(p, 0.32, 0.7))).toFixed(3);
    ambient.style.opacity = smooth(seg(p, 0.1, 0.75)).toFixed(3);
    brain.style.opacity = (1 - 0.55 * smooth(seg(p, 0.74, 0.9))).toFixed(3);
    wordmark.style.opacity = (1 - smooth(seg(p, 0.2, 0.33))).toFixed(3);

    // Phase 3: the burst. Bloom core, ring and particles expand towards the viewer.
    burst.style.opacity = smooth(seg(p, 0.6, 0.68)).toFixed(3);
    burst.style.transform = `translate(-50%, -50%) scale(${(0.06 + 5 * easeIn(seg(p, 0.6, 0.86))).toFixed(4)})`;
    ring.style.opacity = (smooth(seg(p, 0.64, 0.7)) * (1 - smooth(seg(p, 0.78, 0.88)))).toFixed(3);
    ring.style.transform = `translate(-50%, -50%) scale(${(0.1 + 6 * easeOut(seg(p, 0.64, 0.88))).toFixed(4)})`;
    particles.style.setProperty("--k", easeOut(seg(p, 0.62, 0.95)).toFixed(4));
    particles.style.opacity = (smooth(seg(p, 0.62, 0.68)) * (1 - smooth(seg(p, 0.86, 0.97)))).toFixed(3);

    // Overexposure, then phase 4: the light dissolves into the dashboard.
    flash.style.opacity = (smooth(seg(p, 0.74, 0.87)) * (1 - smooth(seg(p, 0.89, 1)))).toFixed(3);
    stage.style.opacity = (1 - smooth(seg(p, 0.86, 0.93))).toFixed(3);
    const reveal = smooth(seg(p, 0.86, 1));
    app.style.opacity = reveal.toFixed(3);
    app.style.transform = reveal < 1 ? `scale(${(1.04 - 0.04 * reveal).toFixed(4)})` : "";

    hint.style.opacity = (1 - smooth(seg(p, 0, 0.06))).toFixed(3);
    ui.style.opacity = (1 - smooth(seg(p, 0.55, 0.7))).toFixed(3);
  }

  /* ---------- Scroll → eased progress ---------- */

  let target = 0;
  let current = 0;
  let rafId = 0;
  let last = 0;
  let auto = null; // { from, start, dur } while "Enter Realm" plays the sequence
  let done = false;

  const maxScroll = () => Math.max(1, track.offsetHeight - window.innerHeight);

  function kick() {
    if (!rafId && !done) {
      last = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  function tick(now) {
    rafId = 0;
    const dt = Math.min(64, now - last);
    last = now;
    if (auto) {
      const t = clamp01((now - auto.start) / auto.dur);
      target = auto.from + (1 - auto.from) * smooth(t);
      window.scrollTo(0, target * maxScroll());
      if (t >= 1) auto = null;
    }
    const ease = 1 - Math.pow(1 - 0.14, dt / 16.7); // frame-rate independent smoothing
    current += (target - current) * ease;
    if (Math.abs(target - current) < 0.0004) current = target;
    render(current);
    if (current >= 0.999 && target >= 0.999) {
      finish();
      return;
    }
    if (current !== target || auto) kick();
  }

  function onScroll() {
    target = clamp01(window.scrollY / maxScroll());
    kick();
  }

  function play() {
    auto = { from: current, start: performance.now(), dur: reduced ? 600 : 1500 };
    kick();
  }

  function finish() {
    if (done) return;
    done = true;
    cancelAnimationFrame(rafId);
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("wheel", onWheel);
    try {
      sessionStorage.setItem("realm.entered", "1");
    } catch (e) {}
    app.inert = false;
    app.style.opacity = "";
    app.style.transform = "";
    root.classList.remove("intro-active", "intro-reduced");
    intro.remove();
    window.scrollTo(0, 0);
    const main = document.getElementById("view");
    if (main) main.focus({ preventScroll: true });
  }

  function onResize() {
    measure();
    target = clamp01(window.scrollY / maxScroll());
    render(current);
  }

  function onKey(e) {
    if (e.key === "Escape") finish();
  }

  const cancelAuto = () => {
    auto = null;
  };

  // Mouse wheel is inverted during the intro: rolling it up moves into Realm.
  // Touch and keyboard scrolling keep their normal direction.
  function onWheel(e) {
    cancelAuto();
    if (e.ctrlKey) return; // pinch / browser zoom
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? window.innerHeight : 1;
    window.scrollBy(0, -e.deltaY * unit);
  }

  if (window.matchMedia("(pointer: fine)").matches) {
    const label = hint.querySelector("span");
    if (label) label.textContent = "Scroll up to enter";
  }

  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onResize);
  window.addEventListener("keydown", onKey);
  window.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("touchstart", cancelAuto, { passive: true });
  enterBtn.addEventListener("click", play);

  measure();
  render(0);
})();
