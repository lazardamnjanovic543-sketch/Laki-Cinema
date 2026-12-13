// DOM Elements
const videoPlayer = document.getElementById("videoPlayer");
const embedPlayer = document.getElementById("embedPlayer");
const screenOverlay = document.getElementById("screenOverlay");
const curtainTrack = document.getElementById("curtainTrack");
const playerControls = document.getElementById("playerControls");
const urlForm = document.getElementById("urlForm");
const urlInput = document.getElementById("urlInput");
const fileInput = document.getElementById("fileInput");
const stageContainer = document.getElementById("stageContainer");
const seatsRow = document.getElementById("seatsRow");
const ambientCanvas = document.getElementById("ambientCanvas");
const ctx = ambientCanvas.getContext("2d", { willReadFrequently: true });
const toast = document.getElementById("toast");

// Watch Party Elements
const partyDrawer = document.getElementById("partyDrawer");
const atmosphereDrawer = document.getElementById("atmosphereDrawer");
const partySetup = document.getElementById("partySetup");
const partyActive = document.getElementById("partyActive");
const connectionStatus = document.getElementById("connectionStatus");
const displayRoomCode = document.getElementById("displayRoomCode");
const chatMessages = document.getElementById("chatMessages");
const viewerBadge = document.getElementById("viewerBadge");
const syncNowBtn = document.getElementById("syncNowBtn");

let activeMode = null; // 'video' | 'embed'
let currentSource = null;
let curtainsOpen = false;
let lightsDimmed = false;
let uiTimeout = null;
let ambientLoopId = null;

// Watch Party State
let peer = null;
let isHost = false;
let hostConn = null;
let guestConns = [];
let myNickname = "Guest";
let currentRoomId = null;
let isRemoteAction = false;
let syncResetTimer = null;

// Web Audio Projector Hum
let audioCtx = null;
let humGain = null;

function showToast(msg) {
  toast.textContent = msg;
  toast.classList.add("show");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.remove("show"), 2800);
}

// Curtains & Lighting Controls
function setCurtains(open) {
  curtainsOpen = open;
  curtainTrack.classList.toggle("open", open);
}

function setLightsDimmed(dim) {
  lightsDimmed = dim;
  document.body.classList.toggle("lights-dimmed", dim);
}

function startShowAtmosphere() {
  screenOverlay.classList.add("faded");
  setLightsDimmed(true);
  setTimeout(() => setCurtains(true), 250);
}

document.getElementById("curtainBtn").addEventListener("click", () => {
  setCurtains(!curtainsOpen);
});

document.getElementById("lightsBtn").addEventListener("click", () => {
  setLightsDimmed(!lightsDimmed);
});

// URL Parsing (YouTube, Vimeo, or Direct Video)
function parseVideoUrl(url) {
  const trimmed = url.trim();
  const ytMatch = trimmed.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  if (ytMatch) {
    return {
      type: "embed",
      rawUrl: trimmed,
      src: `https://www.youtube.com/embed/${ytMatch[1]}?autoplay=1&rel=0&modestbranding=1`
    };
  }
  const vimeoMatch = trimmed.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (vimeoMatch) {
    return {
      type: "embed",
      rawUrl: trimmed,
      src: `https://player.vimeo.com/video/${vimeoMatch[1]}?autoplay=1`
    };
  }
  return { type: "video", rawUrl: trimmed, src: trimmed };
}

function loadSource(source, skipBroadcast = false) {
  stopAmbientSampling();
  currentSource = source;

  if (source.type === "embed") {
    activeMode = "embed";
    videoPlayer.pause();
    videoPlayer.removeAttribute("src");
    videoPlayer.classList.add("hidden");
    playerControls.classList.add("hidden");

    embedPlayer.src = source.src;
    embedPlayer.classList.remove("hidden");
    document.documentElement.style.setProperty("--ambient-rgb", "95, 115, 165");
  } else {
    activeMode = "video";
    embedPlayer.src = "";
    embedPlayer.classList.add("hidden");

    videoPlayer.src = source.src;
    videoPlayer.classList.remove("hidden");
    playerControls.classList.remove("hidden");
    videoPlayer.play().catch(() => {
      showToast("Click Play to start screening");
    });
    startAmbientSampling();
  }

  startShowAtmosphere();

  if (!skipBroadcast && !source.isLocalFile) {
    broadcastPartyMessage({
      type: "load",
      source: source
    });
  } else if (!skipBroadcast && source.isLocalFile && (isHost || hostConn)) {
    appendSystemMessage("Note: Local files only play on your screen unless your friends load the exact same file.");
  }
}

urlForm.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!urlInput.value.trim()) return;
  const parsed = parseVideoUrl(urlInput.value);
  loadSource(parsed);
  showToast("Loading feature presentation...");
});

function handleFile(file) {
  if (!file) return;
  const blobUrl = URL.createObjectURL(file);
  loadSource({ type: "video", src: blobUrl, isLocalFile: true });
  showToast(`Now playing: ${file.name}`);
}

document.getElementById("openFileBtn").addEventListener("click", () => fileInput.click());
document.getElementById("overlayFileBtn").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", (e) => handleFile(e.target.files[0]));

document.getElementById("demoBtn").addEventListener("click", () => {
  loadSource({
    type: "video",
    rawUrl: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4",
    src: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4"
  });
  showToast("Screening: Tears of Steel (Demo)");
});

window.addEventListener("dragover", (e) => {
  e.preventDefault();
  document.body.classList.add("dragging");
});

window.addEventListener("dragleave", (e) => {
  if (e.relatedTarget === null) {
    document.body.classList.remove("dragging");
  }
});

window.addEventListener("drop", (e) => {
  e.preventDefault();
  document.body.classList.remove("dragging");
  if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
    handleFile(e.dataTransfer.files[0]);
  } else {
    const droppedText = e.dataTransfer.getData("text");
    if (droppedText) {
      urlInput.value = droppedText;
      loadSource(parseVideoUrl(droppedText));
    }
  }
});

// ==========================================
// WATCH PARTY (P2P WEBRTC WITH PEERJS)
// ==========================================

function generateShortId() {
  return "lumiere-" + Math.random().toString(36).substring(2, 7).toUpperCase();
}

function updateViewerCount() {
  const count = isHost ? guestConns.length + 1 : hostConn ? 2 : 1;
  viewerBadge.textContent = count;
  viewerBadge.classList.remove("hidden");
}

function appendChatMessage(sender, text) {
  const div = document.createElement("div");
  div.className = "chat-msg";
  div.innerHTML = `<strong>${escapeHtml(sender)}:</strong> ${escapeHtml(text)}`;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function appendSystemMessage(text) {
  const div = document.createElement("div");
  div.className = "chat-sys";
  div.textContent = text;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function escapeHtml(str) {
  const p = document.createElement("p");
  p.textContent = str;
  return p.innerHTML;
}

function spawnFloatingEmoji(emoji) {
  const container = document.getElementById("floatingReactions");
  const el = document.createElement("div");
  el.className = "float-emoji";
  el.textContent = emoji;
  el.style.left = `${15 + Math.random() * 70}%`;
  container.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function runRemoteVideoAction(fn) {
  isRemoteAction = true;
  clearTimeout(syncResetTimer);
  try {
    fn();
  } finally {
    syncResetTimer = setTimeout(() => {
      isRemoteAction = false;
    }, 450);
  }
}

function broadcastPartyMessage(payload, excludeConn = null) {
  if (isHost) {
    guestConns.forEach((conn) => {
      if (conn && conn.open && conn !== excludeConn) {
        conn.send(payload);
      }
    });
  } else if (hostConn && hostConn.open) {
    hostConn.send(payload);
  }
}

function applyVideoState({ paused, currentTime, actor, toastText }) {
  if (activeMode !== "video") return;

  runRemoteVideoAction(() => {
    if (typeof currentTime === "number" && Number.isFinite(currentTime)) {
      if (Math.abs(videoPlayer.currentTime - currentTime) > 0.35) {
        videoPlayer.currentTime = currentTime;
      }
    }

    if (paused) {
      if (!videoPlayer.paused) {
        videoPlayer.pause();
      }
      playPauseBtn.textContent = "▶ Play";
      if (toastText) showToast(toastText);
    } else {
      if (videoPlayer.paused) {
        videoPlayer.play().catch(() => {
          showToast("Click anywhere to allow autoplay");
        });
      }
      playPauseBtn.textContent = "⏸ Pause";
      if (toastText) showToast(toastText);
    }
  });
}

function handlePartyData(data, senderConn) {
  if (isHost) {
    broadcastPartyMessage(data, senderConn);
  }

  switch (data.type) {
    case "join":
      appendSystemMessage(`${data.nickname} entered the theater.`);
      showToast(`${data.nickname} joined the Watch Party!`);
      updateViewerCount();
      if (isHost && currentSource && !currentSource.isLocalFile && senderConn && senderConn.open) {
        senderConn.send({
          type: "sync_state",
          source: currentSource,
          currentTime: activeMode === "video" ? videoPlayer.currentTime : 0,
          paused: activeMode === "video" ? videoPlayer.paused : false
        });
      }
      break;

    case "sync_state":
      loadSource(data.source, true);
      if (data.source.type === "video") {
        const onReady = () => {
          applyVideoState({
            paused: Boolean(data.paused),
            currentTime: data.currentTime || 0
          });
        };
        if (videoPlayer.readyState >= 1) {
          onReady();
        } else {
          videoPlayer.addEventListener("loadedmetadata", onReady, { once: true });
        }
      }
      break;

    case "load":
      appendSystemMessage("Changed screening to a new video.");
      loadSource(data.source, true);
      break;

    case "play":
      applyVideoState({
        paused: false,
        currentTime: data.currentTime,
        toastText: `${data.actor || "Someone"} resumed playback`
      });
      break;

    case "pause":
      applyVideoState({
        paused: true,
        currentTime: data.currentTime,
        toastText: `${data.actor || "Someone"} paused the video`
      });
      break;

    case "seek":
      if (activeMode === "video" && typeof data.currentTime === "number") {
        runRemoteVideoAction(() => {
          videoPlayer.currentTime = data.currentTime;
        });
      }
      break;

    case "chat":
      appendChatMessage(data.nickname, data.text);
      break;

    case "reaction":
      spawnFloatingEmoji(data.emoji);
      break;
  }
}

document.getElementById("createRoomBtn").addEventListener("click", () => {
  myNickname = document.getElementById("nicknameInput").value.trim() || "Host";
  const roomId = generateShortId();

  connectionStatus.textContent = "Connecting...";
  peer = new Peer(roomId);

  peer.on("open", (id) => {
    isHost = true;
    currentRoomId = id;
    connectionStatus.textContent = "● Live (Host)";
    connectionStatus.classList.add("online");
    displayRoomCode.textContent = id;

    partySetup.classList.add("hidden");
    partyActive.classList.remove("hidden");
    syncNowBtn.classList.remove("hidden");
    updateViewerCount();
    appendSystemMessage(`Room created! Share code: ${id}`);
  });

  peer.on("connection", (conn) => {
    guestConns.push(conn);
    conn.on("data", (data) => handlePartyData(data, conn));
    conn.on("close", () => {
      guestConns = guestConns.filter((c) => c !== conn);
      updateViewerCount();
      appendSystemMessage("A viewer left the theater.");
    });
  });

  peer.on("error", (err) => {
    showToast("Connection error: " + err.type);
    connectionStatus.textContent = "Error";
  });
});

function joinRoom(targetRoomId) {
  if (!targetRoomId) return showToast("Enter a valid Room Code");
  myNickname = document.getElementById("nicknameInput").value.trim() || "Guest";

  connectionStatus.textContent = "Joining...";
  peer = new Peer();

  peer.on("open", () => {
    hostConn = peer.connect(targetRoomId);

    hostConn.on("open", () => {
      isHost = false;
      currentRoomId = targetRoomId;
      connectionStatus.textContent = "● Connected";
      connectionStatus.classList.add("online");
      displayRoomCode.textContent = targetRoomId;

      partySetup.classList.add("hidden");
      partyActive.classList.remove("hidden");
      updateViewerCount();

      hostConn.send({ type: "join", nickname: myNickname });
      appendSystemMessage(`Joined room ${targetRoomId}!`);
    });

    hostConn.on("data", (data) => handlePartyData(data, hostConn));

    hostConn.on("close", () => {
      connectionStatus.textContent = "Disconnected";
      connectionStatus.classList.remove("online");
      appendSystemMessage("Host ended the Watch Party.");
    });
  });

  peer.on("error", () => {
    showToast("Could not find room. Check the code and try again.");
    connectionStatus.textContent = "Offline";
  });
}

document.getElementById("joinRoomBtn").addEventListener("click", () => {
  const code = document.getElementById("joinCodeInput").value.trim();
  joinRoom(code);
});

document.getElementById("copyInviteBtn").addEventListener("click", () => {
  let inviteText = currentRoomId;
  if (window.location.protocol.startsWith("http")) {
    const url = new URL(window.location.href);
    url.searchParams.set("room", currentRoomId);
    inviteText = url.toString();
  }
  navigator.clipboard.writeText(inviteText).then(() => {
    showToast("Invite copied to clipboard!");
  });
});

window.addEventListener("DOMContentLoaded", () => {
  const params = new URLSearchParams(window.location.search);
  const roomFromUrl = params.get("room");
  if (roomFromUrl) {
    document.getElementById("joinCodeInput").value = roomFromUrl;
    partyDrawer.classList.remove("closed");
    showToast("Room code detected! Enter your nickname and click Join.");
  }
});

document.getElementById("chatForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("chatInput");
  const text = input.value.trim();
  if (!text) return;

  appendChatMessage(myNickname, text);
  broadcastPartyMessage({ type: "chat", nickname: myNickname, text });
  input.value = "";
});

document.querySelectorAll(".react-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const emoji = btn.dataset.emoji;
    spawnFloatingEmoji(emoji);
    broadcastPartyMessage({ type: "reaction", emoji });
  });
});

syncNowBtn.addEventListener("click", () => {
  if (!isHost || !currentSource) return;
  broadcastPartyMessage({
    type: "sync_state",
    source: currentSource,
    currentTime: videoPlayer.currentTime,
    paused: videoPlayer.paused
  });
  showToast("Synced all guests to your timestamp!");
});

// ==========================================
// VIDEO CONTROLS & SYNC HOOKS
// ==========================================

const playPauseBtn = document.getElementById("playPauseBtn");
const progressBar = document.getElementById("progressBar");
const progressFill = document.getElementById("progressFill");
const timeDisplay = document.getElementById("timeDisplay");
const volumeSlider = document.getElementById("volumeSlider");

function formatTime(sec) {
  if (!isFinite(sec)) return "00:00";
  const m = Math.floor(sec / 60).toString().padStart(2, "0");
  const s = Math.floor(sec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

playPauseBtn.addEventListener("click", () => {
  videoPlayer.paused ? videoPlayer.play() : videoPlayer.pause();
});

videoPlayer.addEventListener("click", () => {
  videoPlayer.paused ? videoPlayer.play() : videoPlayer.pause();
});

videoPlayer.addEventListener("play", () => {
  playPauseBtn.textContent = "⏸ Pause";
  if (!isRemoteAction) {
    broadcastPartyMessage({
      type: "play",
      currentTime: videoPlayer.currentTime,
      actor: myNickname
    });
  }
});

videoPlayer.addEventListener("pause", () => {
  playPauseBtn.textContent = "▶ Play";
  if (!isRemoteAction) {
    broadcastPartyMessage({
      type: "pause",
      currentTime: videoPlayer.currentTime,
      actor: myNickname
    });
  }
});

videoPlayer.addEventListener("seeked", () => {
  if (!isRemoteAction) {
    broadcastPartyMessage({
      type: "seek",
      currentTime: videoPlayer.currentTime,
      actor: myNickname
    });
  }
});

videoPlayer.addEventListener("timeupdate", () => {
  const pct = (videoPlayer.currentTime / videoPlayer.duration) * 100 || 0;
  progressFill.style.width = `${pct}%`;
  timeDisplay.textContent = `${formatTime(videoPlayer.currentTime)} / ${formatTime(videoPlayer.duration)}`;
});

progressBar.addEventListener("click", (e) => {
  const rect = progressBar.getBoundingClientRect();
  const pos = (e.clientX - rect.left) / rect.width;
  videoPlayer.currentTime = pos * videoPlayer.duration;
});

document.getElementById("rewindBtn").addEventListener("click", () => {
  videoPlayer.currentTime = Math.max(0, videoPlayer.currentTime - 10);
});

document.getElementById("forwardBtn").addEventListener("click", () => {
  videoPlayer.currentTime = Math.min(videoPlayer.duration || 0, videoPlayer.currentTime + 10);
});

volumeSlider.addEventListener("input", (e) => {
  videoPlayer.volume = e.target.value;
});

document.getElementById("fullscreenBtn").addEventListener("click", () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen();
  } else {
    document.exitFullscreen();
  }
});

// ==========================================
// ATMOSPHERE, AMBIENT GLOW & DRAWER TOGGLES
// ==========================================

function startAmbientSampling() {
  function sampleFrame() {
    if (activeMode === "video" && !videoPlayer.paused && !videoPlayer.ended) {
      try {
        ctx.drawImage(videoPlayer, 0, 0, 32, 18);
        const data = ctx.getImageData(0, 0, 32, 18).data;
        let r = 0, g = 0, b = 0, count = 0;
        for (let i = 0; i < data.length; i += 16) {
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          count++;
        }
        r = Math.round(r / count);
        g = Math.round(g / count);
        b = Math.round(b / count);
        document.documentElement.style.setProperty("--ambient-rgb", `${r}, ${g}, ${b}`);
      } catch (err) {}
    }
    ambientLoopId = requestAnimationFrame(sampleFrame);
  }
  ambientLoopId = requestAnimationFrame(sampleFrame);
}

function stopAmbientSampling() {
  if (ambientLoopId) cancelAnimationFrame(ambientLoopId);
}

document.getElementById("partyToggleBtn").addEventListener("click", () => {
  atmosphereDrawer.classList.add("closed");
  partyDrawer.classList.toggle("closed");
});

document.getElementById("drawerToggleBtn").addEventListener("click", () => {
  partyDrawer.classList.add("closed");
  atmosphereDrawer.classList.toggle("closed");
});

document.querySelectorAll("#themeGroup .pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#themeGroup .pill").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    document.body.classList.remove("theme-imax", "theme-indie", "theme-drivein");
    if (btn.dataset.theme) {
      document.body.classList.add(btn.dataset.theme);
    }
  });
});

document.querySelectorAll("#seatGroup .pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#seatGroup .pill").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    document.documentElement.style.setProperty("--screen-scale", btn.dataset.scale);
    const seatScale = parseFloat(btn.dataset.seats);
    if (seatScale === 0) {
      seatsRow.style.opacity = "0";
    } else {
      seatsRow.style.opacity = "1";
      document.documentElement.style.setProperty("--seat-scale", seatScale);
    }
  });
});

const glowSlider = document.getElementById("glowSlider");
const glowVal = document.getElementById("glowVal");
glowSlider.addEventListener("input", (e) => {
  const val = e.target.value;
  glowVal.textContent = `${val}%`;
  document.documentElement.style.setProperty("--ambient-intensity", val / 100);
});

document.getElementById("scopeToggle").addEventListener("change", (e) => {
  stageContainer.classList.toggle("cinemascope", e.target.checked);
});

document.getElementById("humToggle").addEventListener("change", (e) => {
  if (e.target.checked) {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const bufferSize = 2 * audioCtx.sampleRate;
      const noiseBuffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
      const output = noiseBuffer.getChannelData(0);
      let lastOut = 0.0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        output[i] = (lastOut + 0.02 * white) / 1.02;
        lastOut = output[i];
        output[i] *= 0.15;
      }
      const whiteNoise = audioCtx.createBufferSource();
      whiteNoise.buffer = noiseBuffer;
      whiteNoise.loop = true;

      const filter = audioCtx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 140;

      humGain = audioCtx.createGain();
      humGain.gain.value = 0.18;

      whiteNoise.connect(filter);
      filter.connect(humGain);
      humGain.connect(audioCtx.destination);
      whiteNoise.start(0);
    }
    if (audioCtx.state === "suspended") audioCtx.resume();
    humGain.gain.setTargetAtTime(0.18, audioCtx.currentTime, 0.3);
  } else if (humGain) {
    humGain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.3);
  }
});

window.addEventListener("keydown", (e) => {
  if (["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) return;
  if (e.code === "Space" && activeMode === "video") {
    e.preventDefault();
    videoPlayer.paused ? videoPlayer.play() : videoPlayer.pause();
  } else if (e.code === "ArrowLeft" && activeMode === "video") {
    videoPlayer.currentTime -= 5;
  } else if (e.code === "ArrowRight" && activeMode === "video") {
    videoPlayer.currentTime += 5;
  } else if (e.key.toLowerCase() === "f") {
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  }
});

function resetUiTimer() {
  document.body.classList.remove("ui-hidden");
  clearTimeout(uiTimeout);
  const anyDrawerOpen = !atmosphereDrawer.classList.contains("closed") || !partyDrawer.classList.contains("closed");
  if (curtainsOpen && !anyDrawerOpen) {
    uiTimeout = setTimeout(() => {
      document.body.classList.add("ui-hidden");
    }, 3000);
  }
}

window.addEventListener("mousemove", resetUiTimer);
window.addEventListener("click", resetUiTimer);