import { projectScene, Viewport } from "./viewport.js";

const HOME_YAW = 0.48;
const HOME_PITCH = 0.28;
const STEP_MS = 720;
const clampPitch = (pitch) => Math.max(-1.35, Math.min(1.35, pitch));

function approach(value, target, elapsed, duration) {
  const next = target + (value - target) * Math.exp(-elapsed / duration);
  return Math.abs(target - next) < 0.001 ? target : next;
}

export function createObservatory(stage) {
  const find = (id) => document.getElementById(id);
  const panes = ["baseline", "optimized"].map((key) =>
    new Viewport(find(key + "Canvas"), find(key + "Round"), find(key + "LiveStat"))
  );
  const viewButtons = [...stage.querySelectorAll("[data-view]")];
  const play = find("playIterBtn"), slider = find("iterSlider"), readout = find("iterReadout");
  const speed = find("playRate"), trails = find("showTrails"), reset = find("resetOrbitBtn");
  const hint = find("viewHint"), track = slider.parentElement;
  const tip = find("canvasTooltip");
  const [tipName, tipCluster, tipDomain, tipTags] = tip.children;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  let data, scene, sizeDirty = true, paintDirty = true;
  let yaw = HOME_YAW, pitch = HOME_PITCH, sphere = 1;
  let targetYaw = yaw, targetPitch = pitch, targetSphere = sphere;
  let position = 0, lastStep = 0, seek = null, lastDrawn = -1;
  let playing = false, playTime = 0, rate = Number(speed.value);
  let raf = 0, wake = 0, lastMotionTime = null;
  let drag = null, pointer = null, hoveredSample = null, hoveredCluster = -1;

  function requestDraw() {
    clearTimeout(wake);
    if (!raf && data && !document.hidden) raf = requestAnimationFrame(tick);
  }

  function clearHover() {
    for (const pane of panes) pane.focus.hidden = true;
    hoveredSample = null;
    tip.hidden = true;
  }

  function updateHover() {
    const { pane, clientX, clientY } = pointer;
    const rect = pane.canvas.getBoundingClientRect();
    const dot = pane.hit(clientX - rect.left, clientY - rect.top);
    if (!dot) {
      if (hoveredSample) clearHover();
      return;
    }
    const sample = data.projection.points[dot.index];
    const cluster = pane.frame.assignments[dot.index];
    if (sample !== hoveredSample || cluster !== hoveredCluster || pane.focus.hidden) {
      clearHover();
      hoveredSample = sample;
      hoveredCluster = cluster;
      tipName.textContent = sample.id;
      tipCluster.textContent = `当前归属　direction-${String(cluster + 1).padStart(2, "0")}`;
      tipDomain.textContent = sample.trueDomain ? `真实领域　${sample.trueDomain}` : "";
      tipTags.textContent = sample.topTags.join(" / ");
      pane.focus.hidden = false;
      tip.hidden = false;
    }
    pane.focus.style.transform = `translate3d(${dot.x}px, ${dot.y}px, 0)`;
    const left = Math.max(8, Math.min(clientX + 14, innerWidth - tip.offsetWidth - 8));
    const top = Math.max(8, Math.min(clientY + 14, innerHeight - tip.offsetHeight - 8));
    tip.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  }

  function pause() {
    playing = false;
    clearTimeout(wake);
    play.textContent = "播放演化";
    play.setAttribute("aria-pressed", "false");
  }

  function tick(now) {
    raf = 0;
    const dt = lastMotionTime === null ? 16 : Math.min(48, now - lastMotionTime);
    const settle = (current, target, duration) =>
      reduced.matches ? target : approach(current, target, dt, duration);
    if (playing) {
      position = Math.min(lastStep, position + Math.max(0, now - playTime) * rate / STEP_MS);
      playTime = now;
      if (position === lastStep) pause();
    } else if (seek !== null) {
      position = settle(position, seek, 42);
      if (position === seek) seek = null;
    }

    const newYaw = settle(yaw, targetYaw, 38), newPitch = settle(pitch, targetPitch, 38);
    const newSphere = settle(sphere, targetSphere, 68);
    const cameraChanged = !scene || newYaw !== yaw || newPitch !== pitch;
    const layoutChanged = cameraChanged || sphere !== newSphere || sizeDirty;
    yaw = newYaw;
    pitch = newPitch;
    sphere = newSphere;
    if (cameraChanged) scene = projectScene(data.projection.points, yaw, pitch);
    if (layoutChanged) {
      for (const pane of panes) pane.layout(scene, sphere);
      sizeDirty = false;
    }
    const visual = reduced.matches ? Math.floor(position) : position;
    if (layoutChanged || paintDirty || lastDrawn !== visual) {
      for (const pane of panes) pane.draw(visual, trails.checked);
      paintDirty = false;
    }
    if (lastDrawn !== visual) {
      const step = Math.floor(visual);
      track.style.setProperty("--progress", `${lastStep ? 100 * visual / lastStep : 0}%`);
      if (seek === null) slider.value = String(step);
      if (Math.floor(lastDrawn) !== step) readout.textContent = `第 ${step} / ${lastStep} 轮`;
      lastDrawn = visual;
    }
    if (pointer) updateHover();

    const moving = yaw !== targetYaw || pitch !== targetPitch || sphere !== targetSphere || seek !== null;
    lastMotionTime = moving || playing ? now : null;
    if (playing && reduced.matches) {
      wake = setTimeout(requestDraw, Math.ceil((1 - position % 1) * STEP_MS / rate));
    } else if (playing || moving) {
      requestDraw();
    }
  }

  play.addEventListener("click", () => {
    if (playing) {
      pause();
      return;
    }
    if (position >= lastStep) position = 0;
    seek = null;
    playing = true;
    playTime = performance.now();
    play.textContent = "暂停回放";
    play.setAttribute("aria-pressed", "true");
    requestDraw();
  });
  speed.addEventListener("change", () => {
    if (playing) {
      const now = performance.now();
      position = Math.min(lastStep, position + (now - playTime) * rate / STEP_MS);
      playTime = now;
    }
    rate = Number(speed.value);
    requestDraw();
  });
  slider.addEventListener("input", () => {
    pause();
    seek = Number(slider.value);
    requestDraw();
  });
  trails.addEventListener("change", () => {
    paintDirty = true;
    stage.classList.toggle("trails-hidden", !trails.checked);
    requestDraw();
  });
  for (const button of viewButtons) {
    button.addEventListener("click", () => {
      for (const option of viewButtons) {
        option.classList.toggle("active", option === button);
        option.setAttribute("aria-pressed", String(option === button));
      }
      targetSphere = Number(button.dataset.view === "3d");
      stage.classList.toggle("plane-view", !targetSphere);
      reset.disabled = !targetSphere;
      hint.textContent = targetSphere ? "拖动任一球面同步旋转，悬停查看样本" : "悬停查看样本及其当前归属";
      requestDraw();
    });
  }
  reset.addEventListener("click", () => {
    const angle = HOME_YAW - yaw;
    targetYaw = yaw + Math.atan2(Math.sin(angle), Math.cos(angle));
    targetPitch = HOME_PITCH;
    requestDraw();
  });

  for (const pane of panes) {
    const canvas = pane.canvas;
    canvas.addEventListener("pointerdown", (e) => {
      if (!data || !targetSphere || !e.isPrimary || e.button !== 0) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp, vx: 0, vy: 0 };
      pointer = null;
      clearHover();
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!e.isPrimary) return;
      if (drag && drag.id === e.pointerId) {
        const dx = (e.clientX - drag.x) * 0.008, dy = (e.clientY - drag.y) * 0.008;
        const dt = Math.max(8, e.timeStamp - drag.time);
        targetYaw += dx;
        targetPitch = clampPitch(targetPitch + dy);
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp, vx: dx / dt, vy: dy / dt };
      } else if (e.pointerType !== "touch") {
        pointer = { pane, clientX: e.clientX, clientY: e.clientY };
      }
      requestDraw();
    });
    canvas.addEventListener("pointerup", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!reduced.matches && e.timeStamp - drag.time < 65) {
        const coast = (v) => Math.max(-0.42, Math.min(0.42, v * 55));
        targetYaw += coast(drag.vx);
        targetPitch = clampPitch(targetPitch + coast(drag.vy));
      }
      drag = null;
      requestDraw();
    });
    canvas.addEventListener("lostpointercapture", (e) => {
      if (drag?.id === e.pointerId) drag = null;
    });
    canvas.addEventListener("pointerleave", () => {
      pointer = null;
      clearHover();
    });
  }

  const resize = new ResizeObserver(() => {
    sizeDirty = true;
    requestDraw();
  });
  for (const pane of panes) resize.observe(pane.canvas);
  reduced.addEventListener("change", requestDraw);
  document.addEventListener("scroll", () => {
    if (pointer) {
      pointer = null;
      clearHover();
    }
  }, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      pause();
      cancelAnimationFrame(raf);
      raf = 0;
      lastMotionTime = null;
      pointer = null;
      clearHover();
    } else {
      requestDraw();
    }
  });

  function setData(result) {
    pause();
    data = result;
    panes[0].model = result.baseline;
    panes[1].model = result.optimized;
    lastStep = Math.max(...panes.map((pane) => pane.model.history.length)) - 1;
    position = lastStep;
    seek = null;
    lastDrawn = -1;
    scene = null;
    pointer = null;
    clearHover();
    slider.max = String(lastStep);
    slider.disabled = play.disabled = lastStep === 0;
    track.style.setProperty("--tick-step", `${100 / Math.max(1, lastStep)}%`);
    stage.classList.add("has-data");
    for (const pane of panes) {
      if (!reduced.matches) pane.canvas.animate([{ opacity: 0.45 }, { opacity: 1 }], { duration: 320, easing: "ease-out" });
    }
    requestDraw();
  }
  return { setData, pause };
}
