import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.166.1/build/three.module.js";

const canvas = document.querySelector("#worldCanvas");
const video = document.querySelector("#camera");
const landmarkCanvas = document.querySelector("#landmarkCanvas");
const landmarkContext = landmarkCanvas.getContext("2d");
const controlBtn = document.querySelector("#controlBtn");
const resetBtn = document.querySelector("#resetBtn");
const systemStatus = document.querySelector("#systemStatus");
const gestureText = document.querySelector("#gestureText");
const modeText = document.querySelector("#modeText");
const speedText = document.querySelector("#speedText");
const altitudeText = document.querySelector("#altitudeText");
const scoreText = document.querySelector("#scoreText");
const shieldText = document.querySelector("#shieldText");
const gameAlert = document.querySelector("#gameAlert");
const fingerChips = [...document.querySelectorAll(".finger-chip")];

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  powerPreference: "high-performance",
});
window.__flightDebug = { loaded: true, frames: 0 };
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x07131d);
scene.fog = new THREE.FogExp2(0x07131d, 0.032);

const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 500);
camera.position.set(0, 3.4, 10.5);
camera.lookAt(0, 1.1, -4);

const clock = new THREE.Clock();
const root = new THREE.Group();
scene.add(root);

const state = {
  active: false,
  mode: "Idle",
  speed: 0,
  targetSpeed: 0,
  x: 0,
  y: 0,
  targetX: 0,
  targetY: 0,
  roll: 0,
  pitch: 0,
  lastVideoTime: -1,
  lastLandmarksAt: 0,
  detectFrames: 0,
  noHandFrames: 0,
  score: 0,
  shield: 100,
  distance: 0,
  hitCooldown: 0,
};

const keys = {
  left: false,
  right: false,
  up: false,
  down: false,
};

let handLandmarker = null;
let legacyHands = null;
let stream = null;
let isModelLoading = false;
let mediaPipeTasks = null;
let detectorMode = null;
let legacyBusy = false;

const runwayLines = [];
const clouds = [];
const stars = [];
const obstacles = [];
let plane;
let propeller;

buildWorld();
resize();
renderer.setAnimationLoop(render);

async function startControl() {
  if (state.active || stream) {
    stopControl();
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    systemStatus.textContent = "Camera blocked";
    gestureText.textContent = "Use localhost, 127.0.0.1, or HTTPS in a modern browser.";
    return;
  }

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 960 },
        height: { ideal: 600 },
        facingMode: "user",
      },
      audio: false,
    });

    video.srcObject = stream;
    await video.play();
    controlBtn.textContent = "Stop camera";
    systemStatus.textContent = "Camera on";
    gestureText.textContent = "Camera ready. Loading hand model...";
  } catch (error) {
    showCameraError(error);
    return;
  }

  try {
    await ensureHandLandmarker();

    if (!handLandmarker && !legacyHands) {
      throw new Error("Hand model did not initialize");
    }

    state.active = true;
    controlBtn.textContent = "Stop camera";
    systemStatus.textContent = detectorMode === "legacy" ? "Tracking hand (fallback)" : "Tracking hand";
    gestureText.textContent = "Show one hand clearly";
    updateMode("Idle");
    requestAnimationFrame(trackHands);
  } catch (error) {
    systemStatus.textContent = "Hand model unavailable";
    gestureText.textContent = "Camera works, but both hand detectors failed to load. Check internet/CDN access and refresh.";
  }
}

function stopControl() {
  state.active = false;
  state.detectFrames = 0;
  state.noHandFrames = 0;
  controlBtn.textContent = "Start camera";
  systemStatus.textContent = "System ready";
  gestureText.textContent = "Camera off";
  updateMode("Idle");
  clearFingerChips();
  landmarkContext.clearRect(0, 0, landmarkCanvas.width, landmarkCanvas.height);

  stopCameraOnly();
}

function stopCameraOnly() {
  if (!stream) {
    return;
  }

  stream.getTracks().forEach((track) => track.stop());
  stream = null;
  video.srcObject = null;
}

function showCameraError(error) {
  systemStatus.textContent = "Camera unavailable";

  const messages = {
    NotAllowedError: "Camera permission is blocked. Click the icon near the address bar and allow camera.",
    NotFoundError: "No camera found. Connect or enable a webcam.",
    NotReadableError: "Camera is already used by another app. Close WhatsApp/Meet/Zoom or another browser tab and try again.",
    OverconstrainedError: "Camera settings failed. Try another camera or refresh the page.",
    SecurityError: "Camera requires localhost, 127.0.0.1, or HTTPS.",
  };

  gestureText.textContent =
    messages[error?.name] || `Camera failed: ${error?.name || "unknown error"}. Refresh and try again.`;
}

async function ensureHandLandmarker() {
  if (handLandmarker || legacyHands) {
    return;
  }

  if (isModelLoading) {
    throw new Error("Hand model is still loading");
  }

  isModelLoading = true;
  systemStatus.textContent = "Loading hand model";

  try {
    try {
      mediaPipeTasks ||= await import(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/+esm"
      );

      const vision = await mediaPipeTasks.FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm"
      );

      handLandmarker = await createHandLandmarker(vision, "GPU").catch(() =>
        createHandLandmarker(vision, "CPU")
      );
      detectorMode = "tasks";
    } catch (error) {
      await setupLegacyHands();
      detectorMode = "legacy";
    }
  } finally {
    isModelLoading = false;
  }
}

function setupLegacyHands() {
  return new Promise((resolve, reject) => {
    if (!window.Hands) {
      reject(new Error("Legacy MediaPipe Hands unavailable"));
      return;
    }

    legacyHands = new window.Hands({
      locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
    });

    legacyHands.setOptions({
      maxNumHands: 1,
      modelComplexity: 1,
      minDetectionConfidence: 0.3,
      minTrackingConfidence: 0.3,
    });

    legacyHands.onResults((result) => {
      legacyBusy = false;
      handleHandResult({
        landmarks: result.multiHandLandmarks || [],
        worldLandmarks: result.multiHandWorldLandmarks || [],
      });
    });

    resolve();
  });
}

function createHandLandmarker(vision, delegate) {
  return mediaPipeTasks.HandLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath:
        "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task",
      delegate,
    },
    runningMode: "VIDEO",
    numHands: 1,
    minHandDetectionConfidence: 0.28,
    minHandPresenceConfidence: 0.28,
    minTrackingConfidence: 0.28,
  });
}

function trackHands() {
  if (!state.active) {
    return;
  }

  if (video.readyState >= 2 && video.currentTime !== state.lastVideoTime) {
    try {
      state.lastVideoTime = video.currentTime;
      state.detectFrames += 1;

      if (detectorMode === "legacy") {
        scanLegacyHands().catch((error) => {
          systemStatus.textContent = "Tracking error";
          gestureText.textContent = `Fallback tracking failed: ${error?.name || "model error"}. Refresh and start again.`;
          state.active = false;
        });
      } else {
        const result = handLandmarker.detectForVideo(video, performance.now());
        handleHandResult(result);
      }
    } catch (error) {
      systemStatus.textContent = "Tracking error";
      gestureText.textContent = `Tracking failed: ${error?.name || "model error"}. Refresh and start again.`;
      state.active = false;
      return;
    }
  }

  requestAnimationFrame(trackHands);
}

async function scanLegacyHands() {
  if (!legacyHands || legacyBusy) {
    return;
  }

  legacyBusy = true;
  try {
    await legacyHands.send({ image: video });
  } catch (error) {
    legacyBusy = false;
    throw error;
  }
}

function handleHandResult(result) {
  const landmarks = result.landmarks?.[0];
  const worldLandmarks = result.worldLandmarks?.[0] || landmarks;

  drawLandmarks(landmarks);

  if (!landmarks) {
    state.noHandFrames += 1;
    state.targetSpeed = 0;
    updateMode("No hand");
    clearFingerChips();
    gestureText.textContent = `No hand found (${state.detectFrames}). Move hand closer, palm facing camera.`;
    return;
  }

  state.noHandFrames = 0;
  state.lastLandmarksAt = performance.now();

  const fingers = getFingerState(landmarks, worldLandmarks);
  const gesture = classifyFingerState(fingers);

  updateFingerChips(fingers);

  const indexTip = landmarks[8];
  const steerX = clamp((0.5 - indexTip.x) * 2.8, -1, 1);
  const steerY = clamp((0.54 - indexTip.y) * 2.5, -1, 1);

  if (gesture.type === "steer") {
    state.targetX = steerX * 4.2;
    state.targetY = steerY * 2.7;
    state.targetSpeed = approach(state.targetSpeed, 0.48, 0.04);
    updateMode("Index steer");
    gestureText.textContent = "Index finger detected: steering";
  } else if (gesture.type === "forward") {
    state.targetX *= 0.92;
    state.targetY *= 0.92;
    state.targetSpeed = 1;
    updateMode("Forward");
    gestureText.textContent = "Open hand detected: moving forward";
  } else if (gesture.type === "back") {
    state.targetX *= 0.9;
    state.targetY *= 0.9;
    state.targetSpeed = -0.72;
    updateMode("Back");
    gestureText.textContent = "Closed hand detected: moving back";
  } else {
    state.targetX = steerX * 1.4;
    state.targetY = steerY * 0.9;
    state.targetSpeed = approach(state.targetSpeed, 0.12, 0.04);
    updateMode("Tracking");
    gestureText.textContent = `${gesture.longOpenCount} fingers open`;
  }
}

function classifyFingerState(fingers) {
  const longOpenCount = ["index", "middle", "ring", "pinky"].filter((name) => fingers[name]).length;

  if (fingers.index && !fingers.middle && !fingers.ring && !fingers.pinky) {
    return { type: "steer", longOpenCount };
  }

  if (longOpenCount === 4) {
    return { type: "forward", longOpenCount };
  }

  if (longOpenCount === 0) {
    return { type: "back", longOpenCount };
  }

  return { type: "tracking", longOpenCount };
}

function getFingerState(landmarks, worldLandmarks) {
  const thumbOpen = isThumbOpen(worldLandmarks);

  return {
    thumb: thumbOpen,
    index: isLongFingerOpen(worldLandmarks, 5, 6, 8),
    middle: isLongFingerOpen(worldLandmarks, 9, 10, 12),
    ring: isLongFingerOpen(worldLandmarks, 13, 14, 16),
    pinky: isLongFingerOpen(worldLandmarks, 17, 18, 20),
  };
}

function isLongFingerOpen(points, mcpIndex, pipIndex, tipIndex) {
  const wrist = points[0];
  const mcp = points[mcpIndex];
  const pip = points[pipIndex];
  const tip = points[tipIndex];
  const tipReach = distance3(tip, wrist);
  const pipReach = distance3(pip, wrist);
  const mcpReach = distance3(mcp, wrist);
  const straightness = angleBetween(mcp, pip, tip);

  return tipReach > pipReach * 1.08 && tipReach > mcpReach * 1.34 && straightness > 136;
}

function isThumbOpen(points) {
  const wrist = points[0];
  const thumbMcp = points[2];
  const thumbIp = points[3];
  const thumbTip = points[4];
  const indexMcp = points[5];
  const reach = distance3(thumbTip, wrist);
  const foldedReach = distance3(thumbIp, wrist);
  const spread = distance3(thumbTip, indexMcp);
  const palmSize = Math.max(distance3(wrist, indexMcp), 0.001);
  const straightness = angleBetween(thumbMcp, thumbIp, thumbTip);

  return reach > foldedReach * 1.03 && spread > palmSize * 0.68 && straightness > 118;
}

function drawLandmarks(landmarks) {
  const width = video.videoWidth || 320;
  const height = video.videoHeight || 200;

  if (landmarkCanvas.width !== width || landmarkCanvas.height !== height) {
    landmarkCanvas.width = width;
    landmarkCanvas.height = height;
  }

  landmarkContext.clearRect(0, 0, width, height);

  if (!landmarks) {
    return;
  }

  landmarkContext.save();
  landmarkContext.strokeStyle = "rgba(81, 231, 255, 0.9)";
  landmarkContext.fillStyle = "rgba(156, 255, 106, 0.95)";
  landmarkContext.lineWidth = 4;

  const chains = [
    [0, 1, 2, 3, 4],
    [0, 5, 6, 7, 8],
    [0, 9, 10, 11, 12],
    [0, 13, 14, 15, 16],
    [0, 17, 18, 19, 20],
    [5, 9, 13, 17],
  ];

  chains.forEach((chain) => {
    landmarkContext.beginPath();
    chain.forEach((index, pointIndex) => {
      const x = landmarks[index].x * width;
      const y = landmarks[index].y * height;
      if (pointIndex === 0) {
        landmarkContext.moveTo(x, y);
      } else {
        landmarkContext.lineTo(x, y);
      }
    });
    landmarkContext.stroke();
  });

  landmarks.forEach((point) => {
    landmarkContext.beginPath();
    landmarkContext.arc(point.x * width, point.y * height, 5, 0, Math.PI * 2);
    landmarkContext.fill();
  });

  landmarkContext.restore();
}

function updateFingerChips(fingers) {
  fingerChips.forEach((chip) => {
    chip.classList.toggle("is-open", Boolean(fingers[chip.dataset.finger]));
  });
}

function clearFingerChips() {
  fingerChips.forEach((chip) => chip.classList.remove("is-open"));
}

function updateMode(mode) {
  state.mode = mode;
  modeText.textContent = mode;
  document.body.classList.toggle("is-forward", mode === "Forward");
  document.body.classList.toggle("is-back", mode === "Back");
  document.body.classList.toggle("is-steer", mode === "Index steer");
}

function resetFlight() {
  state.speed = 0;
  state.targetSpeed = 0;
  state.x = 0;
  state.y = 0;
  state.targetX = 0;
  state.targetY = 0;
  state.roll = 0;
  state.pitch = 0;
  state.score = 0;
  state.shield = 100;
  state.distance = 0;
  state.hitCooldown = 0;
  obstacles.forEach((obstacle, index) => resetObstacle(obstacle, index));
  updateGameAlert("Clear runway", "Dodge the gates", false);
  updateMode(state.active ? "Tracking" : "Idle");
}

function buildWorld() {
  const hemi = new THREE.HemisphereLight(0xc9f2ff, 0x16220f, 2.6);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffffff, 2.8);
  sun.position.set(-7, 12, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  scene.add(sun);

  const runway = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 240),
    new THREE.MeshStandardMaterial({
      color: 0x172025,
      roughness: 0.72,
      metalness: 0.12,
    })
  );
  runway.rotation.x = -Math.PI / 2;
  runway.position.set(0, -1.05, -72);
  runway.receiveShadow = true;
  root.add(runway);

  const edgeMaterial = new THREE.MeshBasicMaterial({ color: 0x69f0ff });
  for (let side = -1; side <= 1; side += 2) {
    const edge = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 240), edgeMaterial);
    edge.position.set(side * 7.1, -1.01, -72);
    root.add(edge);
  }

  for (let i = 0; i < 34; i += 1) {
    const line = new THREE.Mesh(
      new THREE.BoxGeometry(0.36, 0.035, 3.4),
      new THREE.MeshBasicMaterial({ color: 0xfff3bf })
    );
    line.position.set(0, -0.98, -i * 7.2 - 3);
    runwayLines.push(line);
    root.add(line);
  }

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(260, 260),
    new THREE.MeshStandardMaterial({
      color: 0x0d241c,
      roughness: 1,
    })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, -1.16, -78);
  ground.receiveShadow = true;
  root.add(ground);

  createPlane();
  createObstacles();
  createClouds();
  createStars();
}

function createPlane() {
  plane = new THREE.Group();
  plane.position.set(0, 1.15, 0);
  root.add(plane);

  const white = new THREE.MeshStandardMaterial({
    color: 0xf4fbff,
    roughness: 0.38,
    metalness: 0.18,
  });
  const blue = new THREE.MeshStandardMaterial({
    color: 0x52dfff,
    roughness: 0.3,
    metalness: 0.22,
    transparent: true,
    opacity: 0.88,
  });
  const red = new THREE.MeshStandardMaterial({
    color: 0xff4f7d,
    roughness: 0.45,
    metalness: 0.08,
  });
  const dark = new THREE.MeshStandardMaterial({
    color: 0x2a343d,
    roughness: 0.55,
    metalness: 0.26,
  });

  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.42, 2.8, 12, 24), white);
  body.rotation.x = Math.PI / 2;
  body.castShadow = true;
  plane.add(body);

  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.43, 0.9, 32), white);
  nose.rotation.x = Math.PI / 2;
  nose.position.z = -1.85;
  nose.castShadow = true;
  plane.add(nose);

  const cockpit = new THREE.Mesh(new THREE.SphereGeometry(0.34, 24, 12), blue);
  cockpit.scale.set(1, 0.58, 1.28);
  cockpit.position.set(0, 0.38, -0.62);
  cockpit.castShadow = true;
  plane.add(cockpit);

  const wing = new THREE.Mesh(new THREE.BoxGeometry(4.9, 0.12, 0.72), white);
  wing.position.set(0, -0.04, -0.05);
  wing.castShadow = true;
  plane.add(wing);

  const tailWing = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.1, 0.46), white);
  tailWing.position.set(0, 0.02, 1.42);
  tailWing.castShadow = true;
  plane.add(tailWing);

  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.9, 0.6), red);
  tail.position.set(0, 0.45, 1.48);
  tail.rotation.x = -0.22;
  tail.castShadow = true;
  plane.add(tail);

  for (let side = -1; side <= 1; side += 2) {
    const engine = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.21, 0.44, 20), dark);
    engine.rotation.x = Math.PI / 2;
    engine.position.set(side * 1.25, -0.18, -0.34);
    engine.castShadow = true;
    plane.add(engine);
  }

  propeller = new THREE.Mesh(
    new THREE.BoxGeometry(0.1, 1.28, 0.055),
    new THREE.MeshBasicMaterial({ color: 0xeefaff })
  );
  propeller.position.z = -2.36;
  plane.add(propeller);

  const glow = new THREE.PointLight(0x91fff2, 3, 7);
  glow.position.set(0, 0.2, -1.7);
  plane.add(glow);
}

function createClouds() {
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1,
    transparent: true,
    opacity: 0.76,
  });

  for (let i = 0; i < 30; i += 1) {
    const cloud = new THREE.Group();
    const parts = 3 + (i % 3);
    for (let p = 0; p < parts; p += 1) {
      const puff = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), material);
      puff.scale.set(1.7 + p * 0.3, 0.42 + p * 0.05, 0.72);
      puff.position.x = p * 1.1;
      cloud.add(puff);
    }
    cloud.position.set((Math.random() - 0.5) * 52, 6 + Math.random() * 12, -12 - i * 8);
    cloud.userData.speed = 3 + Math.random() * 4;
    clouds.push(cloud);
    root.add(cloud);
  }
}

function createObstacles() {
  const lanes = [-4.4, 0, 4.4];

  for (let i = 0; i < 8; i += 1) {
    const group = new THREE.Group();
    const material = new THREE.MeshStandardMaterial({
      color: i % 2 ? 0xff5c7a : 0xffd166,
      emissive: i % 2 ? 0x4a0814 : 0x3a2600,
      roughness: 0.38,
      metalness: 0.16,
    });
    const glowMaterial = new THREE.MeshBasicMaterial({
      color: i % 2 ? 0xff5c7a : 0xffd166,
      transparent: true,
      opacity: 0.32,
    });

    const towerLeft = new THREE.Mesh(new THREE.BoxGeometry(0.38, 2.4, 0.38), material);
    const towerRight = towerLeft.clone();
    towerLeft.position.set(-1.35, 0.2, 0);
    towerRight.position.set(1.35, 0.2, 0);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.22, 0.32), material);
    bar.position.set(0, 1.46, 0);
    const warning = new THREE.Mesh(new THREE.TorusGeometry(1.35, 0.035, 8, 32), glowMaterial);
    warning.rotation.x = Math.PI / 2;
    warning.position.y = 0.46;

    group.add(towerLeft, towerRight, bar, warning);
    group.userData = {
      lane: lanes[i % lanes.length],
      passed: false,
      baseZ: -38 - i * 24,
    };
    resetObstacle(group, i);
    obstacles.push(group);
    root.add(group);
  }
}

function resetObstacle(obstacle, index = 0) {
  const lanes = [-4.6, -2.3, 0, 2.3, 4.6];
  obstacle.userData.lane = lanes[Math.floor(Math.random() * lanes.length)];
  obstacle.userData.passed = false;
  obstacle.position.set(obstacle.userData.lane, -0.08, -70 - index * 24 - Math.random() * 20);
  obstacle.rotation.y = (Math.random() - 0.5) * 0.18;
}

function createStars() {
  const material = new THREE.MeshBasicMaterial({ color: 0xdffcff });
  for (let i = 0; i < 100; i += 1) {
    const star = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 6), material);
    star.position.set((Math.random() - 0.5) * 80, 4 + Math.random() * 36, -30 - Math.random() * 150);
    stars.push(star);
    root.add(star);
  }
}

function render() {
  const delta = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.elapsedTime;
  window.__flightDebug.frames += 1;

  applyKeyboardControls(delta);

  state.speed = approach(state.speed, state.targetSpeed, delta * 1.55);
  state.distance += delta * (26 + Math.max(state.speed, 0) * 50);
  state.hitCooldown = Math.max(0, state.hitCooldown - delta);
  state.x = approach(state.x, state.targetX, delta * 4.5);
  state.y = approach(state.y, state.targetY, delta * 4.2);
  state.roll = approach(state.roll, -state.x * 0.2, delta * 4.5);
  state.pitch = approach(state.pitch, state.y * 0.14 + state.speed * 0.06, delta * 4.2);

  plane.position.x = state.x;
  plane.position.y = 1.1 + state.y + Math.sin(elapsed * 1.6) * 0.04;
  plane.position.z = -4.2 - state.speed * 3.6;
  plane.rotation.z = state.roll;
  plane.rotation.x = state.pitch;
  plane.rotation.y = state.x * -0.045;

  propeller.rotation.z += delta * (16 + Math.abs(state.speed) * 44);

  const runwaySpeed = (6 + state.speed * 18) * delta;
  runwayLines.forEach((line) => {
    line.position.z += runwaySpeed;
    if (line.position.z > 8) {
      line.position.z -= 244;
    }
  });

  clouds.forEach((cloud) => {
    cloud.position.z += delta * (cloud.userData.speed + state.speed * 10);
    cloud.position.x += Math.sin(elapsed * 0.25 + cloud.position.z) * delta * 0.08;
    if (cloud.position.z > 16) {
      cloud.position.z = -220 - Math.random() * 60;
      cloud.position.x = (Math.random() - 0.5) * 52;
      cloud.position.y = 6 + Math.random() * 12;
    }
  });

  updateObstacles(delta, elapsed);

  stars.forEach((star) => {
    star.position.z += delta * (2 + state.speed * 7);
    if (star.position.z > 12) {
      star.position.z = -170;
    }
  });

  camera.position.x = state.x * 0.22;
  camera.position.y = 3.4 + state.y * 0.12;
  camera.lookAt(state.x * 0.36, 1.1 + state.y * 0.28, -4.2);

  speedText.textContent = `${Math.round(Math.abs(state.speed) * 100)}%`;
  altitudeText.textContent = `${Math.round((plane.position.y + 1.1) * 100)}`;
  scoreText.textContent = String(Math.floor(state.score));
  shieldText.textContent = `${Math.max(0, Math.round(state.shield))}%`;

  renderer.render(scene, camera);
}

function applyKeyboardControls(delta) {
  const keyboardActive = keys.left || keys.right || keys.up || keys.down;

  if (!keyboardActive) {
    return;
  }

  const horizontal = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
  const vertical = (keys.up ? 1 : 0) - (keys.down ? 1 : 0);
  state.targetX = clamp(state.targetX + horizontal * delta * 7.4, -5.2, 5.2);
  state.targetY = clamp(state.targetY + vertical * delta * 4.8, -1.3, 3.2);
  state.targetSpeed = Math.max(state.targetSpeed, 0.62);
  updateMode("Index steer");
}

function updateObstacles(delta, elapsed) {
  const forwardSpeed = 9 + Math.max(state.speed, 0) * 28;

  obstacles.forEach((obstacle, index) => {
    obstacle.position.z += forwardSpeed * delta;
    obstacle.rotation.z = Math.sin(elapsed * 2 + index) * 0.035;

    const dz = Math.abs(obstacle.position.z - plane.position.z);
    const dx = Math.abs(obstacle.position.x - plane.position.x);
    const dy = Math.abs(obstacle.position.y + 0.8 - plane.position.y);

    if (!obstacle.userData.passed && obstacle.position.z > plane.position.z + 1.7) {
      obstacle.userData.passed = true;
      state.score += 10;
      updateGameAlert("Clean pass", "+10 score", false);
    }

    if (dz < 1.35 && dx < 1.65 && dy < 1.75 && state.hitCooldown <= 0) {
      state.shield -= 18;
      state.score = Math.max(0, state.score - 6);
      state.hitCooldown = 0.9;
      updateGameAlert("Hit warning", "Move away from gates", true);
    }

    if (obstacle.position.z > 22) {
      resetObstacle(obstacle, index);
    }
  });

  if (state.shield <= 0) {
    updateGameAlert("Shield down", "Reset to restart", true);
    state.targetSpeed = -0.4;
  }
}

function updateGameAlert(title, detail, danger) {
  gameAlert.querySelector("strong").textContent = title;
  gameAlert.querySelector("span").textContent = detail;
  gameAlert.classList.toggle("is-danger", danger);
}

function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

function distance3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
}

function angleBetween(a, b, c) {
  const ab = {
    x: a.x - b.x,
    y: a.y - b.y,
    z: (a.z || 0) - (b.z || 0),
  };
  const cb = {
    x: c.x - b.x,
    y: c.y - b.y,
    z: (c.z || 0) - (b.z || 0),
  };
  const dot = ab.x * cb.x + ab.y * cb.y + ab.z * cb.z;
  const magA = Math.hypot(ab.x, ab.y, ab.z);
  const magC = Math.hypot(cb.x, cb.y, cb.z);
  return (Math.acos(clamp(dot / Math.max(magA * magC, 0.0001), -1, 1)) * 180) / Math.PI;
}

function approach(current, target, amount) {
  return current + (target - current) * clamp(amount, 0, 1);
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

controlBtn.addEventListener("click", startControl);
resetBtn.addEventListener("click", resetFlight);
window.addEventListener("resize", resize);
window.addEventListener("beforeunload", stopControl);
window.addEventListener("keydown", (event) => {
  if (event.key === "ArrowLeft" || event.key.toLowerCase() === "a") {
    keys.left = true;
  }
  if (event.key === "ArrowRight" || event.key.toLowerCase() === "d") {
    keys.right = true;
  }
  if (event.key === "ArrowUp" || event.key.toLowerCase() === "w") {
    keys.up = true;
  }
  if (event.key === "ArrowDown" || event.key.toLowerCase() === "s") {
    keys.down = true;
  }
});
window.addEventListener("keyup", (event) => {
  if (event.key === "ArrowLeft" || event.key.toLowerCase() === "a") {
    keys.left = false;
  }
  if (event.key === "ArrowRight" || event.key.toLowerCase() === "d") {
    keys.right = false;
  }
  if (event.key === "ArrowUp" || event.key.toLowerCase() === "w") {
    keys.up = false;
  }
  if (event.key === "ArrowDown" || event.key.toLowerCase() === "s") {
    keys.down = false;
  }
});

window.__flightGestureTest = {
  classifyFingerState,
};
