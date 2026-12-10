const app = document.querySelector("#app");
// Escape server-provided names, facts, and URLs before inserting them into HTML.
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
// All gameplay uses the JSON API. Admin requests automatically carry the login token.
async function api(path, data = {}) {
  const headers = { "Content-Type": "application/json" },
    token = sessionStorage.getItem("adminToken");
  if (token) headers["X-Admin-Token"] = token;
  const r = await fetch("/api/" + path, {
    method: "POST",
    headers,
    body: JSON.stringify(data),
  });
  return r.json();
}
function err(e) {
  const el =
    document.querySelector(".error:not(.address-error)") ||
    document.querySelector(".error");
  if (el) el.textContent = e;
}
// The host may enter a bare LAN IP (with an optional port) or a full URL for the QR.
function joinOrigin(value) {
  let address = (value || "").trim();
  if (!address) return null;
  if (!/^https?:\/\//i.test(address)) address = "http://" + address;
  try {
    const url = new URL(address);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}
function qrUrl(code, origin) {
  return `${origin}/?code=${encodeURIComponent(code)}`;
}
function joinPage() {
  app.innerHTML = `<div class="eyebrow">A game of intuition &amp; trivia</div><section class="hero"><h1>Computer Scientist<br><em>or Serial Killer?</em></h1><p>Twenty faces. One very unsettling game of “what did this person do for a living?” Make your call, learn the story, and see who knows their history.</p></section><form class="join-card" id="join"><div class="row"><div class="field"><label for="name">Your name</label><input id="name" maxlength="24" placeholder="What should we call you?" required></div><div class="field"><label for="code">Room code</label><input id="code" class="code" maxlength="5" placeholder="ABCDE" required></div></div><button class="button green wide">Join the game <span>→</span></button><p class="error"></p></form><div class="rule">NO DUPLICATE NAMES <b>·</b> NO SECOND-GUESSING <b>·</b> JUST VIBES</div>`;
  document.querySelector("#join").onsubmit = async (e) => {
    e.preventDefault();
    const name = document.querySelector("#name").value;
    const r = await api("join", {
      name,
      code: document.querySelector("#code").value.trim().toUpperCase(),
    });
    if (r.error) return err(r.error);
    sessionStorage.setItem("player", r.id);
    sessionStorage.setItem("code", r.code);
    sessionStorage.setItem("name", name.trim());
    location.href = "/play";
  };
}
// Host flow: authenticate, poll the room, and render the lobby/game/results view.
let adminTimer;
async function adminPage() {
  app.innerHTML =
    '<div class="eyebrow">Host control room</div><div class="admin-head"><div><h1>Set the stage.</h1><div class="room-meta">Share the code or scan the QR to get everyone in.</div></div></div><div id="admin-content"></div>';
  if (!sessionStorage.getItem("adminToken")) {
    adminLogin();
    return;
  }
  let code = sessionStorage.getItem("adminCode");
  if (!code) {
    let r = await api("room");
    if (r.error) {
      sessionStorage.removeItem("adminToken");
      adminLogin(r.error);
      return;
    }
    code = r.code;
    sessionStorage.setItem("adminCode", code);
  }
  renderAdmin(code);
}
function adminLogin(message = "") {
  document.querySelector("#admin-content").innerHTML =
    `<form class="join-card admin-login" id="admin-login"><div class="panel-title">Admin sign in</div><div class="field"><label for="admin-password">Admin password</label><input id="admin-password" type="password" autocomplete="current-password" required></div><button class="button green wide">Unlock host controls →</button><p class="error">${esc(message)}</p></form>`;
  document.querySelector("#admin-login").onsubmit = async (e) => {
    e.preventDefault();
    const r = await api("admin-login", {
      password: document.querySelector("#admin-password").value,
    });
    if (r.error) {
      err(r.error);
      return;
    }
    sessionStorage.setItem("adminToken", r.token);
    adminPage();
  };
}
async function renderAdmin(code) {
  const s = await api("state", { code, admin: "true" });
  if (s.error) {
    if (s.error.includes("Admin session")) {
      sessionStorage.removeItem("adminToken");
      adminLogin(s.error);
      return;
    }
    document.querySelector("#admin-content").innerHTML =
      `<div class="panel">${esc(s.error)} <button class="button" onclick="sessionStorage.removeItem('adminCode');location.reload()">Create room</button></div>`;
    return;
  }
  if (s.phase === "question" || s.phase === "answer" || s.phase === "ended") {
    adminGame(s, code);
    return;
  }
  const savedAddress = localStorage.getItem("joinAddress") || location.origin;
  const resolvedOrigin = joinOrigin(savedAddress) || location.origin;
  const joinUrl = qrUrl(s.code, resolvedOrigin);
  document.querySelector("#admin-content").innerHTML =
    `<div class="admin-head"><div></div><button id="new" class="button">＋ Create room</button></div><div class="admin-grid"><section class="panel"><div class="panel-title">Join this room</div><div class="room-panel"><div><div class="eyebrow">Room code</div><div class="roomcode">${esc(s.code)}</div><div class="room-meta">Players can enter this code at the join page.</div></div><img class="qr" id="qr-image" src="/api/qr?text=${encodeURIComponent(joinUrl)}" alt="QR code for room ${esc(s.code)}"></div><div class="field address-field"><label for="join-address">QR join address</label><input id="join-address" value="${esc(savedAddress)}" placeholder="192.168.1.42:8080" autocomplete="url"><span class="room-meta">Use this server’s reachable IP address and port, for example 192.168.1.42:8080.</span><p class="error address-error"></p></div><div class="join-url" id="join-url">${esc(joinUrl)}</div><label class="timer-setting"><input type="checkbox" id="timed-answers" ${s.timedAnswers ? "checked" : ""}><span><strong>Timed answer screens</strong><small>Automatically move on after 7 seconds. Off by default.</small></span></label><div class="admin-controls"><button class="button green" id="start">Start game →</button></div><p class="error"></p></section><section class="panel"><div class="panel-title">Players in the room <span style="float:right">${s.players.length}</span></div><ul class="players">${s.players.map((p) => `<li><span class="dot"></span>${esc(p.name)}</li>`).join("") || '<li class="empty">Waiting for the first player…</li>'}</ul></section></div>`;
  document.querySelector("#join-address").oninput = (e) => {
    const origin = joinOrigin(e.target.value);
    const error = document.querySelector(".address-error");
    if (!origin) {
      error.textContent = "Enter an IP address or host, with an optional port.";
      return;
    }
    error.textContent = "";
    localStorage.setItem("joinAddress", e.target.value.trim());
    const destination = qrUrl(s.code, origin);
    document.querySelector("#qr-image").src =
      "/api/qr?text=" + encodeURIComponent(destination);
    document.querySelector("#join-url").textContent = destination;
  };
  document.querySelector("#timed-answers").onchange = async (e) => {
    await api("settings", { code, timedAnswers: String(e.target.checked) });
    renderAdmin(code);
  };
  document.querySelector("#start").onclick = async () => {
    const r = await api("start", { code });
    if (r.error) err(r.error);
    else renderAdmin(code);
  };
  scheduleAdmin(code);
  document.querySelector("#new").onclick = async () => {
    let r = await api("room");
    sessionStorage.setItem("adminCode", r.code);
    renderAdmin(r.code);
  };
}
// Shared score table and top-three display used by live and final admin views.
function leaderboard(players, scrollable = false) {
  return `<div class="leaderboard-wrap ${scrollable ? "final-others" : ""}"><table class="leaderboard"><thead><tr><th>Rank</th><th>Player</th><th>Score</th><th>Correct</th><th>Answered</th><th>Accuracy</th></tr></thead><tbody>${players.map((p) => `<tr><td><span class="rank">${p.rank}</span></td><td class="leader-name">${esc(p.name)}</td><td><b>${p.score}</b></td><td>${p.correct}</td><td>${p.answers}</td><td><div class="accuracy"><span>${p.accuracy}%</span><i><b style="width:${p.accuracy}%"></b></i></div></td></tr>`).join("") || '<tr><td colspan="6" class="empty">No players joined.</td></tr>'}</tbody></table></div>`;
}
function topThree(players) {
  return `<div class="podium">${players.slice(0, 3).map((p) => `<article class="podium-card place-${p.rank}"><span class="podium-place">#${p.rank} ${p.rank === 1 ? "Champion" : p.rank === 2 ? "Runner-up" : "Third place"}</span><h2>${esc(p.name)}</h2><strong class="podium-score">${p.score}</strong><span class="podium-label">correct answers</span><p>${p.accuracy}% accuracy · ${p.answers} answered</p></article>`).join("") || '<div class="empty">No players joined.</div>'}</div>`;
}
function answerChart(counts, playerCount) {
  counts = counts || {};
  const cs = Number(counts.computerScientists || 0),
    sk = Number(counts.serialKillers || 0),
    total = cs + sk,
    csWidth = total ? Math.round((cs / total) * 100) : 0,
    skWidth = total ? 100 - csWidth : 0;
  return `<section class="panel answer-chart"><div class="panel-title">Answer selections <span class="subtle">${total} / ${playerCount} submitted</span></div><div class="answer-bar-row"><span>Computer Scientist</span><b>${cs}</b></div><div class="answer-bar-track"><i class="computer-bar" style="width:${csWidth}%"></i></div><div class="answer-bar-row"><span>Serial Killer</span><b>${sk}</b></div><div class="answer-bar-track"><i class="killer-bar" style="width:${skWidth}%"></i></div></section>`;
}
// Polling refreshes this view; preserve window/table scroll while replacing its markup.
function adminGame(s, code) {
  const ended = s.phase === "ended",
    scrollX = window.scrollX,
    scrollY = window.scrollY,
    tableScroll = document.querySelector(".leaderboard-wrap")?.scrollLeft || 0;
  document.querySelector("#admin-content").innerHTML = ended
    ? `<div class="panel end-card"><div class="eyebrow">Game complete · ${s.total} rounds</div><h1>Top three players</h1>${topThree(s.players)}<div class="stats"><div><b>${s.players.length}</b><span>players</span></div><div><b>${s.correct}</b><span>correct calls</span></div><div><b>${s.total}</b><span>faces</span></div><div><b>${s.players.length ? Math.round((s.correct / s.players.reduce((a, p) => a + p.answers, 0)) * 100) || 0 : 0}%</b><span>group accuracy</span></div></div><section class="panel leaderboard-panel"><div class="panel-title">All other players <span class="subtle">${Math.max(0, s.players.length - 3)} players</span></div>${leaderboard(s.players.slice(3), true)}</section><button class="button" id="new">＋ New game</button></div>`
    : `<div class="admin-game"><section class="panel"><div class="game-head"><span class="pill">${s.phase === "question" ? "Make your call" : "The reveal"} · ${s.round}/${s.total}</span><span class="timer ${s.seconds < 6 ? "low" : ""}">${s.phase === "question" ? "00:" + String(s.seconds).padStart(2, "0") : s.timedAnswers ? s.seconds + "s" : "NO TIMER"}</span></div>${s.person ? `<h2 class="question-title">Computer Scientist or Serial Killer?</h2><div class="photo-wrap"><img src="${esc(s.person.image)}"><span class="photo-number">${s.round} / ${s.total}</span></div>` : ""}${s.phase === "answer" && s.person ? `<div class="reveal"><span class="badge ${s.person.category === "Computer Scientists" ? "computer-scientist" : "serial-killer"}">${s.person.category === "Computer Scientists" ? "Computer Scientist" : "Serial Killer"}</span><div><strong>${esc(s.person.name)}</strong><p>${esc(s.person.fact)}</p></div></div>` : ""}</section><aside class="side">${answerChart(s.answerCounts, s.players.length)}<section class="panel"><div class="panel-title">Live leaderboard · ${s.players.length}</div>${leaderboard(s.players)}</section><section class="panel"><div class="panel-title">Round control</div><div class="room-meta">${s.phase === "question" ? "Answers in: " + s.players.filter((p) => p.answered).length + " / " + s.players.length : "Showing answer"}</div><label class="timer-setting compact"><input type="checkbox" id="timed-answers" ${s.timedAnswers ? "checked" : ""}><span><strong>Timed answer screens</strong><small>Auto advance after 7 seconds</small></span></label><button class="button orange wide section-space" id="advance">${s.phase === "question" ? "Finish question early →" : "Next question →"}</button><button class="button wide section-space" id="end">End game</button></section></aside></div>`;
  requestAnimationFrame(() => {
    window.scrollTo(scrollX, scrollY);
    const table = document.querySelector(".leaderboard-wrap");
    if (table) table.scrollLeft = tableScroll;
  });
  if (ended) {
    document.querySelector("#new").onclick = async () => {
      let r = await api("room");
      sessionStorage.setItem("adminCode", r.code);
      renderAdmin(r.code);
    };
    return;
  }
  document.querySelector("#timed-answers").onchange = async (e) => {
    await api("settings", { code, timedAnswers: String(e.target.checked) });
    renderAdmin(code);
  };
  document.querySelector("#advance").onclick = async () => {
    await api("next", { code });
    renderAdmin(code);
  };
  document.querySelector("#end").onclick = async () => {
    await api("end", { code });
    renderAdmin(code);
  };
  clearTimeout(adminTimer);
  adminTimer = setTimeout(() => renderAdmin(code), 1000);
}
// Player flow: poll state, submit one answer per round, and render the reveal/result.
let playTimer, playRenderKey;
async function playPage() {
  const id = sessionStorage.getItem("player"),
    code = sessionStorage.getItem("code");
  if (!id || !code) {
    location.href = "/";
    return;
  }
  let s = await api("state", { id, code });
  if (s.error) {
    playRenderKey = null;
    app.innerHTML = `<div class="panel">${esc(s.error)} <a href="/">Back to join</a></div>`;
    return;
  }
  const gotIt = !!s.myAnswer && s.myAnswer === s.person?.category;
  document.body.classList.toggle(
    "answer-correct",
    s.phase === "answer" && gotIt,
  );
  document.body.classList.toggle(
    "answer-incorrect",
    s.phase === "answer" && !!s.myAnswer && !gotIt,
  );
  const renderKey = JSON.stringify({ ...s, seconds: undefined });
  if (renderKey === playRenderKey) {
    updatePlayTimer(s);
    schedulePlay(id, code);
    return;
  }
  playRenderKey = renderKey;
  if (s.phase === "lobby") {
    app.innerHTML = `<div class="eyebrow">Room ${esc(code)}</div><div class="panel lobby-wait"><div class="spinner"></div><h2>You’re in, ${esc(sessionStorage.getItem("name") || "player")}.</h2><p>Keep this page open. The host will start the game shortly.</p><div class="pill">${s.players.length} players in the room</div></div>`;
    schedulePlay(id, code);
    return;
  }
  if (s.phase === "ended") {
    app.innerHTML = `<div class="panel end-card"><div class="eyebrow">Game complete</div><h1>${(s.winner || []).includes(sessionStorage.getItem("name")) ? "You know your stuff." : "The case is closed."}</h1><p>${(s.winner || []).map(esc).join(", ") || "No winner"} ${s.winner?.length === 1 ? "takes the crown." : "tie for the top score."}</p><div class="stats"><div><b>${s.correct}</b><span>correct calls</span></div><div><b>${s.total}</b><span>faces</span></div><div><b>${s.players.find((p) => p.name === sessionStorage.getItem("name"))?.score || 0}</b><span>your score</span></div></div></div>`;
    return;
  }
  const reveal = s.phase === "answer";
  app.innerHTML = `<div class="game-head"><span class="pill">Round ${s.round} of ${s.total}</span><span class="timer ${s.seconds < 6 ? "low" : ""}">${reveal ? (s.timedAnswers ? s.seconds + "s" : "") : `00:${String(s.seconds).padStart(2, "0")}`}</span></div><h1 class="question-title">Computer Scientist or Serial Killer?</h1>${!reveal ? `<div class="choices user-choices"><button class="choice ${s.myAnswer === "Computer Scientists" ? "selected" : ""}" data-answer="Computer Scientists" ${s.myAnswer ? "disabled" : ""}>⌘ &nbsp; Computer Scientist</button><button class="choice ${s.myAnswer === "Serial Killers" ? "selected" : ""}" data-answer="Serial Killers" ${s.myAnswer ? "disabled" : ""}>✳ &nbsp; Serial Killer</button></div>${s.myAnswer ? '<p class="rule" style="text-align:center">Call locked in. Waiting for everyone…</p>' : ""}` : `<div class="reveal user-reveal ${s.myAnswer === s.person.category ? "is-correct" : "is-incorrect"}"><span class="badge ${s.person.category === "Computer Scientists" ? "computer-scientist" : "serial-killer"} ${s.myAnswer === s.person.category ? "" : "bad"}">${s.person.category === "Computer Scientists" ? "Computer Scientist" : "Serial Killer"}</span><div><strong>${esc(s.person.name)} ${s.myAnswer === s.person.category ? "· You got it!" : "· Not quite"}</strong><p>${esc(s.person.fact)}</p></div></div>`}`;
  document.querySelectorAll(".choice").forEach(
    (b) =>
      (b.onclick = async () => {
        await api("answer", { id, code, answer: b.dataset.answer });
        playPage();
      }),
  );
  schedulePlay(id, code);
}
function schedulePlay(id, code) {
  clearTimeout(playTimer);
  playTimer = setTimeout(() => playPage(), 800);
}
function updatePlayTimer(s) {
  const timer = document.querySelector(".game-head .timer");
  if (!timer) return;
  const reveal = s.phase === "answer";
  timer.classList.toggle("low", s.seconds < 6);
  timer.textContent = reveal
    ? s.timedAnswers
      ? `${s.seconds}s`
      : ""
    : `00:${String(s.seconds).padStart(2, "0")}`;
}
function scheduleAdmin(code, delay = 1800) {
  clearTimeout(adminTimer);
  adminTimer = setTimeout(() => {
    if (document.activeElement?.id === "join-address")
      scheduleAdmin(code, delay);
    else renderAdmin(code);
  }, delay);
}
if (location.pathname === "/admin") adminPage();
else if (location.pathname === "/play") playPage();
else {
  joinPage();
  const scanned = new URLSearchParams(location.search).get("code");
  if (scanned) document.querySelector("#code").value = scanned.toUpperCase();
}
