const RANKS = ['7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUITS = ['♠', '♥', '♦', '♣'];
const isRed = (s) => s === '♥' || s === '♦';
const cardPts = (c) => (c.rank === '10' || c.rank === 'A') ? 10 : 0;

let role = 'solo'; // 'solo' | 'host' | 'client'
let mySeat = 0;
let peer = null;
let guestConns = [];
let hostConn = null;
let aiTimer = null;

let G = null; // Authoritative game state on host/solo, or sanitized view on client

function buildDeck(numPlayers) {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      if (numPlayers === 3 && rank === '8' && (suit === '♠' || suit === '♣')) continue;
      deck.push({ rank, suit, id: rank + suit });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function initAuthoritativeGame(numPlayers, humanSeats) {
  const deck = buildDeck(numPlayers);
  const players = [];
  for (let i = 0; i < numPlayers; i++) {
    const h = humanSeats.find(x => x.seat === i);
    players.push({
      seat: i,
      name: h ? h.name : `AI ${i + 1}`,
      isAI: !h,
      team: numPlayers === 4 ? (i % 2 === 0 ? 'A' : 'B') : String(i),
      hand: deck.splice(0, 4),
      points: 0
    });
  }
  G = {
    numPlayers,
    deck,
    players,
    turn: 0,
    trick: [],
    leadSeat: 0,
    leadRank: null,
    winnerSeat: 0,
    awaitingLeadDecision: false,
    roundOver: false,
    winMessage: ''
  };
  syncAndRender();
}

function hasLustik(hand) {
  return hand.length === 4 && hand.every(c => c.rank === hand[0].rank);
}

function canBeatLead(card, leadRank) {
  return card.rank === '7' || card.rank === leadRank;
}

function handleAction(seat, action) {
  if (!G || G.roundOver) return;
  if (action.type === 'COLLECT' && G.resolvingTrick) { collectTrickNow(); return; }
  if (G.resolvingTrick) return;
  const p = G.players[seat];
  if (!p) return;

  if (action.type === 'LUSTIK' && hasLustik(p.hand)) {
    G.roundOver = true;
    G.winMessage = `LUŠTIK! ${p.name} ima 4× ${p.hand[0].rank} (90 : 0)!`;
    p.points = 90;
    syncAndRender();
    return;
  }

  if (G.turn !== seat) return;

  if (action.type === 'PASS' && G.awaitingLeadDecision && seat === G.leadSeat) {
    finishTrick(true);
    return;
  }

  if (action.type === 'PLAY') {
    const idx = p.hand.findIndex(c => c.id === action.cardId);
    if (idx === -1) return;
    const card = p.hand[idx];

    if (G.awaitingLeadDecision) {
      if (!canBeatLead(card, G.leadRank)) return;
      G.awaitingLeadDecision = false;
    }

    p.hand.splice(idx, 1);
    if (G.trick.length === 0) {
      G.leadSeat = seat;
      G.leadRank = card.rank;
      G.winnerSeat = seat;
    } else if (canBeatLead(card, G.leadRank)) {
      G.winnerSeat = seat;
    }
    G.trick.push({ seat, name: p.name, card });

    const nextSeat = (seat + 1) % G.numPlayers;
    if (nextSeat === G.leadSeat) {
      // Completed a full rotation around the table
      const leadPlayer = G.players[G.leadSeat];
      const leadCanContinue = leadPlayer.hand.some(c => canBeatLead(c, G.leadRank));
      if (leadCanContinue) {
        G.awaitingLeadDecision = true;
        G.turn = G.leadSeat;
      } else {
        finishTrick();
        return;
      }
    } else {
      G.turn = nextSeat;
    }
    syncAndRender();
  }
}

function finishTrick(immediate = false) {
  const pts = G.trick.reduce((sum, item) => sum + cardPts(item.card), 0);
  const isFinalTrick = G.deck.length === 0 && G.players.every(pl => pl.hand.length === 0);
  const totalPts = pts + (isFinalTrick ? 10 : 0);
  G.players[G.winnerSeat].points += totalPts;
  G.awaitingLeadDecision = false;
  G.resolvingTrick = true;
  G.trickSummary = `Štih pobere: ${G.players[G.winnerSeat].name}${totalPts ? ` (+${totalPts} t.)` : ""}`;
  syncAndRender();

  if (immediate || (G.players[G.winnerSeat].isAI && role !== 'solo' && G.players.every(p => p.isAI))) {
    collectTrickNow();
  }
}

function collectTrickNow() {
  if (!G || !G.resolvingTrick) return;
  G.trick = [];
  G.leadRank = null;
  G.resolvingTrick = false;
  G.trickSummary = "";
  G.leadSeat = G.winnerSeat;
  G.turn = G.winnerSeat;

  while (G.deck.length > 0 && G.players.some(pl => pl.hand.length < 4)) {
    for (let offset = 0; offset < G.numPlayers; offset++) {
      const pl = G.players[(G.winnerSeat + offset) % G.numPlayers];
      if (pl.hand.length < 4 && G.deck.length > 0) pl.hand.push(G.deck.pop());
    }
  }

  if (G.players.every(pl => pl.hand.length === 0)) {
    G.roundOver = true;
    G.winMessage = "Konec runde!";
  }
  syncAndRender();
}

function runAITurnIfNeeded() {
  clearTimeout(aiTimer);
  if (!G || G.roundOver || G.resolvingTrick || role === 'client') return;
  const cur = G.players[G.turn];
  if (!cur || !cur.isAI) return;

  aiTimer = setTimeout(() => {
    if (hasLustik(cur.hand)) { handleAction(cur.seat, { type: 'LUSTIK' }); return; }
    const trickPts = G.trick.reduce((s, x) => s + cardPts(x.card), 0);
    const isLast = G.deck.length === 0 && cur.hand.length === 1;

    if (G.awaitingLeadDecision) {
      const hitters = cur.hand.filter(c => canBeatLead(c, G.leadRank));
      if (hitters.length > 0 && (trickPts >= 10 || isLast)) {
        const pick = hitters.find(c => c.rank !== '7') || hitters[0];
        handleAction(cur.seat, { type: 'PLAY', cardId: pick.id });
      } else {
        handleAction(cur.seat, { type: 'PASS' });
      }
      return;
    }

    if (G.trick.length === 0) {
      const nonPoints = cur.hand.filter(c => cardPts(c) === 0 && c.rank !== '7');
      const pick = nonPoints[0] || cur.hand.find(c => c.rank !== '7') || cur.hand[0];
      handleAction(cur.seat, { type: 'PLAY', cardId: pick.id });
      return;
    }

    const sameRank = cur.hand.filter(c => c.rank === G.leadRank);
    const sevens = cur.hand.filter(c => c.rank === '7');
    if (sameRank.length > 0 && (trickPts >= 10 || isLast || cardPts(sameRank[0]) === 0)) {
      handleAction(cur.seat, { type: 'PLAY', cardId: sameRank[0].id });
    } else if (sevens.length > 0 && (trickPts >= 10 || isLast)) {
      handleAction(cur.seat, { type: 'PLAY', cardId: sevens[0].id });
    } else {
      const dump = cur.hand.filter(c => cardPts(c) === 0 && c.rank !== '7')[0] || cur.hand.find(c => c.rank !== '7') || cur.hand[0];
      handleAction(cur.seat, { type: 'PLAY', cardId: dump.id });
    }
  }, 650);
}

function sanitizeForSeat(seat) {
  return {
    ...G,
    deckCount: G.deck.length,
    deck: undefined,
    players: G.players.map(p => ({
      seat: p.seat, name: p.name, isAI: p.isAI, team: p.team, points: p.points,
      handCount: p.hand.length,
      hand: (p.seat === seat || G.roundOver) ? p.hand : []
    }))
  };
}

function syncAndRender() {
  if (role === 'host') {
    guestConns.forEach(g => {
      if (g.conn.open) g.conn.send({ type: 'STATE', state: sanitizeForSeat(g.seat) });
    });
  }
  renderView(role === 'client' ? G : sanitizeForSeat(mySeat));
  if (role !== 'client') runAITurnIfNeeded();
}

function renderCardHTML(c, extraClass = '') {
  const red = isRed(c.suit) ? 'red' : '';
  const pts = cardPts(c);
  return `<div class="card ${red} ${extraClass}" data-id="${c.id}">
    <div class="top">${c.rank}${c.suit}</div>
    <div class="mid">${c.suit}</div>
    <div class="bot">${pts ? '+10' : ''}</div>
  </div>`;
}

function renderView(V) {
  if (!V) return;
  document.getElementById('lobbyScreen').hidden = true;
  document.getElementById('gameScreen').hidden = false;

  if (V.numPlayers === 4) {
    const ptsA = V.players.filter(p => p.team === 'A').reduce((s, p) => s + p.points, 0);
    const ptsB = V.players.filter(p => p.team === 'B').reduce((s, p) => s + p.points, 0);
    document.getElementById('scoreBar').innerHTML = `<span>Ekipa A: ${ptsA} t.</span><span>Karta: ${V.deckCount}</span><span>Ekipa B: ${ptsB} t.</span>`;
  } else {
    const scores = V.players.map(p => `${p.name}: ${p.points}`).join(' | ');
    document.getElementById('scoreBar').innerHTML = `<span>${scores}</span><span>Kup: ${V.deckCount}</span>`;
  }

  const opps = V.players.filter(p => p.seat !== mySeat);
  document.getElementById('opponentsArea').innerHTML = opps.map(p => {
    const teamTag = V.numPlayers === 4 ? ` [Ekipa ${p.team}]` : '';
    return `<div class="opp-box seat-${p.seat} ${V.turn === p.seat ? 'active' : ''}">
      <div><strong>${p.name}</strong>${teamTag}</div>
      <div>Kart: ${p.handCount} • ${p.points} t.</div>
    </div>`;
  }).join('');

  document.getElementById('leadRankBadge').textContent = V.leadRank ? `Vodilna: ${V.leadRank} (ali 7)` : 'Začetek štiha';
  document.getElementById('trickCards').innerHTML = V.trick.map((t, idx) =>
    `<div class="trick-item seat-${t.seat}" style="z-index:${idx + 1};">${renderCardHTML(t.card)}<div class="player-tag">${t.name}</div></div>`
  ).join('');
  document.getElementById('trickWinnerInfo').textContent = V.trickSummary || (V.trick.length > 0 ? `Trenutno pobira: ${V.players[V.winnerSeat]?.name}` : '');

  const isMyTurn = !V.roundOver && !V.resolvingTrick && V.turn === mySeat;
  const passBtn = document.getElementById('passTrickBtn');
  if (V.resolvingTrick && (role === 'solo' || V.winnerSeat === mySeat || G.players[V.winnerSeat]?.isAI)) {
    passBtn.hidden = false;
    passBtn.textContent = 'Naprej (poberi štih)';
    passBtn.onclick = () => dispatchAction({ type: 'COLLECT' });
  } else if (isMyTurn && V.awaitingLeadDecision) {
    passBtn.hidden = false;
    const myTeam = V.players[mySeat]?.team;
    const winTeam = V.players[V.winnerSeat]?.team;
    passBtn.textContent = (V.winnerSeat === mySeat || (V.numPlayers === 4 && myTeam === winTeam)) ? 'Poberi štih' : 'Prepusti štih';
    passBtn.onclick = () => dispatchAction({ type: 'PASS' });
  } else {
    passBtn.hidden = true;
  }

  const me = V.players[mySeat];
  document.getElementById('lustikBtn').hidden = !(!V.roundOver && me && hasLustik(me.hand));
  document.getElementById('turnStatus').textContent = V.roundOver ? '' :
    (isMyTurn ? (V.awaitingLeadDecision ? 'Tvoja poteza: Nadaljuj s karto ali poberi štih!' : 'Ti si na vrsti!') : `Na vrsti: ${V.players[V.turn]?.name}`);

  const handEl = document.getElementById('playerHand');
  handEl.innerHTML = (me?.hand || []).map(c => {
    const playable = isMyTurn && (!V.awaitingLeadDecision || canBeatLead(c, V.leadRank));
    return renderCardHTML(c, playable ? 'playable' : '');
  }).join('');

  handEl.querySelectorAll('.card.playable').forEach(el => {
    el.onclick = () => dispatchAction({ type: 'PLAY', cardId: el.dataset.id });
  });

  const banner = document.getElementById('roundOverBanner');
  banner.hidden = !V.roundOver;
  if (V.roundOver) {
    document.getElementById('winnerTitle').textContent = V.winMessage || 'Konec runde!';
    document.getElementById('finalScoresText').textContent = V.numPlayers === 4
      ? `Ekipa A: ${V.players.filter(p => p.team === 'A').reduce((s, p) => s + p.points, 0)} t.  |  Ekipa B: ${V.players.filter(p => p.team === 'B').reduce((s, p) => s + p.points, 0)} t.`
      : V.players.map(p => `${p.name}: ${p.points} t.`).join('  |  ');
  }
}

function dispatchAction(action) {
  if (role === 'client' && hostConn?.open) hostConn.send({ type: 'ACTION', action });
  else handleAction(mySeat, action);
}

function randomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

function updateSeatList() {
  const n = parseInt(document.getElementById('modeSelect').value);
  const myName = document.getElementById('playerName').value.trim() || 'Gostitelj';
  const lines = [`<div>1. ${myName} (Gostitelj)</div>`];
  for (let s = 1; s < n; s++) {
    const g = guestConns.find(x => x.seat === s);
    lines.push(`<div>${s + 1}. ${g ? g.name + ' (Povezan)' : 'Prosto (AI bot)'}</div>`);
  }
  document.getElementById('seatList').innerHTML = lines.join('');
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('soloBtn').onclick = () => {
    role = 'solo'; mySeat = 0;
    const n = parseInt(document.getElementById('modeSelect').value);
    const name = document.getElementById('playerName').value.trim() || 'Igralec 1';
    initAuthoritativeGame(n, [{ seat: 0, name }]);
  };

  const PeerCtor = () => window.Peer || window.peerjs?.Peer;
  const peerCfg = {
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
        { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
      ]
    }
  };

  document.getElementById('hostBtn').onclick = () => {
    const P = PeerCtor();
    if (typeof P !== 'function') { document.getElementById('lobbyStatus').textContent = 'PeerJS ni dosegljiv.'; return; }
    if (peer) { try { peer.destroy(); } catch (e) {} }
    role = 'host'; mySeat = 0; guestConns = [];
    const code = randomCode();
    document.getElementById('roomCodeDisplay').textContent = '...';
    document.getElementById('lobbyStatus').textContent = 'Registracija sobe...';
    document.getElementById('hostPanel').hidden = false;
    updateSeatList();

    peer = new P('lustik-' + code, peerCfg);
    peer.on('open', () => {
      document.getElementById('roomCodeDisplay').textContent = code;
      document.getElementById('lobbyStatus').textContent = 'Soba pripravljena! Deli kodo.';
    });
    peer.on('error', (err) => {
      document.getElementById('lobbyStatus').textContent = 'Napaka sobe: ' + err.type;
    });
    peer.on('connection', (conn) => {
      conn.on('open', () => {
        conn.on('data', (msg) => {
          if (msg.type === 'HELLO') {
            const maxSeats = parseInt(document.getElementById('modeSelect').value);
            const taken = new Set([0, ...guestConns.map(g => g.seat)]);
            let seat = -1;
            for (let s = 1; s < maxSeats; s++) if (!taken.has(s)) { seat = s; break; }
            if (seat === -1) { conn.close(); return; }
            guestConns.push({ seat, name: msg.name || `Igralec ${seat + 1}`, conn });
            conn.send({ type: 'WELCOME', seat });
            updateSeatList();
          } else if (msg.type === 'ACTION') {
            const g = guestConns.find(x => x.conn === conn);
            if (g) handleAction(g.seat, msg.action);
          }
        });
      });
    });
  };

  document.getElementById('startMultiBtn').onclick = () => {
    const n = parseInt(document.getElementById('modeSelect').value);
    const myName = document.getElementById('playerName').value.trim() || 'Gostitelj';
    initAuthoritativeGame(n, [{ seat: 0, name: myName }, ...guestConns.map(g => ({ seat: g.seat, name: g.name }))]);
  };

  document.getElementById('joinBtn').onclick = () => {
    const P = PeerCtor();
    const code = document.getElementById('joinCodeInput').value.trim().toUpperCase();
    if (code.length !== 4 || typeof P !== 'function') {
      document.getElementById('lobbyStatus').textContent = 'Vpiši 4-črkovno kodo sobe.';
      return;
    }
    if (peer) { try { peer.destroy(); } catch (e) {} }
    role = 'client';
    document.getElementById('lobbyStatus').textContent = `Povezovanje v sobo ${code}...`;
    peer = new P(undefined, peerCfg);
    peer.on('open', () => {
      hostConn = peer.connect('lustik-' + code, { reliable: true, serialization: 'json' });
      hostConn.on('iceStateChanged', (st) => { document.getElementById('lobbyStatus').textContent = 'Stanje povezave: ' + st; });
      hostConn.on('open', () => {
        document.getElementById('lobbyStatus').textContent = 'Povezan! Pošiljam ime...';
        hostConn.send({ type: 'HELLO', name: document.getElementById('playerName').value.trim() || 'Gost' });
      });
      hostConn.on('data', (msg) => {
        if (msg.type === 'WELCOME') { mySeat = msg.seat; document.getElementById('lobbyStatus').textContent = 'Povezan! Čakam gostitelja...'; }
        else if (msg.type === 'STATE') { G = msg.state; renderView(G); }
      });
      hostConn.on('error', (err) => {
        document.getElementById('lobbyStatus').textContent = 'Napaka povezave: ' + err.type;
      });
    });
    peer.on('error', (err) => {
      document.getElementById('lobbyStatus').textContent = 'Soba ni najdena (' + err.type + ')';
    });
  };

  document.getElementById('passTrickBtn').onclick = () => dispatchAction({ type: 'PASS' });
  document.getElementById('lustikBtn').onclick = () => dispatchAction({ type: 'LUSTIK' });
  document.getElementById('newRoundBtn').onclick = () => {
    if (role === 'client') return;
    initAuthoritativeGame(G.numPlayers, G.players.filter(p => !p.isAI).map(p => ({ seat: p.seat, name: p.name })));
  };
  document.getElementById('exitBtn').onclick = () => location.reload();

  let deferredPrompt = null;
  const installBtn = document.getElementById('installBtn');
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; installBtn.hidden = false; });
  installBtn.onclick = async () => { if (!deferredPrompt) return; deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; installBtn.hidden = true; };
});
