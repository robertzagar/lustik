const RANKS = ['7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUITS = ['♠', '♥', '♦', '♣'];
const isRed = (s) => s === '♥' || s === '♦';
const cardPts = (c) => (c.rank === '10' || c.rank === 'A') ? 10 : 0;

let role = 'solo'; // 'solo' | 'host' | 'client'
let mySeat = 0;
let mqttClient = null;
let roomTopic = '';
let myClientId = 'p_' + Math.random().toString(36).slice(2, 9);
let guestList = [];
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
      name: h ? h.name : (numPlayers === 2 ? 'Računalnik' : `Računalnik ${i + 1}`),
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
    winMessage: '',
    seenCards: []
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
    G.lustikWinnerName = p.name;
    G.lustikCards = p.hand.map(c => ({ ...c }));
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
  if (!G.seenCards) G.seenCards = [];
  G.trick.forEach(item => { if (!G.seenCards.includes(item.card.id)) G.seenCards.push(item.card.id); });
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

function probOpponentHasTarget(unknownTotal, targetCount, oppHandCount) {
  if (targetCount <= 0 || oppHandCount <= 0 || unknownTotal <= 0) return 0;
  if (targetCount > unknownTotal - oppHandCount) return 1;
  // Hipergeometrična verjetnost: P(vsaj 1 ciljna karta v nasprotnikovi roki)
  let pNone = 1.0;
  for (let i = 0; i < oppHandCount; i++) {
    pNone *= (unknownTotal - targetCount - i) / (unknownTotal - i);
  }
  return Math.max(0, Math.min(1, 1 - pNone));
}

function runAITurnIfNeeded() {
  clearTimeout(aiTimer);
  if (!G || G.roundOver || G.resolvingTrick || role === 'client') return;
  const cur = G.players[G.turn];
  if (!cur || !cur.isAI) return;

  aiTimer = setTimeout(() => {
    if (hasLustik(cur.hand)) { handleAction(cur.seat, { type: 'LUSTIK' }); return; }

    // Zberi vse znane karte (odigrane v prejšnjih štihih + na mizi + v AI roki)
    const known = new Set(G.seenCards || []);
    G.trick.forEach(x => known.add(x.card.id));
    cur.hand.forEach(c => known.add(c.id));

    const totalCards = G.numPlayers === 3 ? 30 : 32;
    const unknownTotal = Math.max(1, totalCards - known.size);
    const opp = G.players.find(p => p.seat !== cur.seat);
    const oppHandCount = opp ? opp.hand.length : 4;

    // Preštej nepoznane sedmice (7) in nepoznane karte vsake vrednosti
    const unseenSevens = SUITS.filter(s => !known.has('7' + s)).length;
    const unseenByRank = {};
    for (const r of RANKS) {
      let cnt = 0;
      for (const s of SUITS) {
        if (G.numPlayers === 3 && r === '8' && (s === '♠' || s === '♣')) continue;
        if (!known.has(r + s)) cnt++;
      }
      unseenByRank[r] = cnt;
    }

    const trickPts = G.trick.reduce((s, x) => s + cardPts(x.card), 0);
    const isLast = G.deck.length === 0 && cur.hand.length === 1;
    const effectivePts = trickPts + (isLast ? 10 : 0);
    // Majhen človeški faktor (~16 %): AI občasno tvega ali rahlo podceni verjetnost, da ni robotsko nezmotljiv
    const humanSlip = Math.random() < 0.16;

    // --- FAZA 1: AI odloča, ali bo nadaljeval štih (awaitingLeadDecision) ---
    if (G.awaitingLeadDecision) {
      const hitters = cur.hand.filter(c => canBeatLead(c, G.leadRank));
      const oppWinning = G.winnerSeat !== cur.seat;
      if (hitters.length > 0 && oppWinning && (effectivePts >= 10 || (humanSlip && Math.random() < 0.35))) {
        // Raje uporabi ujemajočo karto kot dragoceno sedmico (razen če s 7 rešuje 20+ točk)
        const nonSeven = hitters.filter(c => c.rank !== '7');
        const pick = nonSeven[0] || hitters[0];
        handleAction(cur.seat, { type: 'PLAY', cardId: pick.id });
      } else {
        handleAction(cur.seat, { type: 'PASS' });
      }
      return;
    }

    // Preštej pare/trojčke v roki AI-ja
    const handCounts = {};
    cur.hand.forEach(c => { handCounts[c.rank] = (handCounts[c.rank] || 0) + 1; });

    // --- FAZA 2: AI začenja nov štih (lead) ---
    if (G.trick.length === 0) {
      const nonSevens = cur.hand.filter(c => c.rank !== '7');
      const candidates = nonSevens.length > 0 ? nonSevens : cur.hand;

      // Oceni vsako karto glede na verjetnost, da jo ima nasprotnik, in možnost za vabo s parom
      let bestCard = candidates[0];
      let bestScore = -999;

      for (const c of candidates) {
        const copiesInHand = handCounts[c.rank] || 1;
        const pOppMatch = probOpponentHasTarget(unknownTotal, unseenByRank[c.rank] || 0, oppHandCount);
        const pOppSeven = probOpponentHasTarget(unknownTotal, unseenSevens, oppHandCount);
        let score = 0;

        if (cardPts(c) === 0) {
          score += 25;
          // Če ima AI par ali trojček te vrednosti, je to odlična vaba za 2. krog!
          if (copiesInHand >= 2) score += 18;
          // Raje odigra vrednost, kjer je manj kart zunaj (manjša verjetnost, da jo imaš)
          score -= pOppMatch * 12;
        } else {
          // Točkovno karto (10 ali A) vodi le, če ima varovalo (7 ali par) ali je verjetnost prevzema nizka
          const hasBackup = cur.hand.some(x => x.rank === '7') || copiesInHand >= 2;
          score -= 20;
          if (hasBackup && pOppSeven < 0.45) score += 22;
          else if (humanSlip) score += 12;
          else score -= (pOppMatch + pOppSeven) * 25;
        }

        // Dodaj majhen naključni šum za raznolikost igre
        score += (Math.random() - 0.5) * 6;
        if (score > bestScore) {
          bestScore = score;
          bestCard = c;
        }
      }

      handleAction(cur.seat, { type: 'PLAY', cardId: bestCard.id });
      return;
    }

    // --- FAZA 3: AI odgovarja na nasprotnikovo karto ---
    const sameRank = cur.hand.filter(c => c.rank === G.leadRank);
    const sevens = cur.hand.filter(c => c.rank === '7');
    const pOppSeven = probOpponentHasTarget(unknownTotal, unseenSevens, oppHandCount);
    const pOppLead = probOpponentHasTarget(unknownTotal, unseenByRank[G.leadRank] || 0, oppHandCount);

    // 1. Če so v štihu točke (10+) ali zadnji štih (+10), se bori za štih!
    if (effectivePts >= 10) {
      if (sameRank.length > 0) {
        // Če je malo verjetno, da imaš še eno isto karto ali 7, pobij z ujemajočo
        if (pOppLead < 0.55 || sevens.length === 0 || humanSlip) {
          handleAction(cur.seat, { type: 'PLAY', cardId: sameRank[0].id });
          return;
        }
      }
      if (sevens.length > 0) {
        handleAction(cur.seat, { type: 'PLAY', cardId: sevens[0].id });
        return;
      }
    }

    // 2. Če v štihu še ni točk (0 t.):
    //    - Nikoli ne zapravi 7 za 0 točk (razen redke človeške napake)
    //    - Ujemajočo karto brez točk uporabi za prevzem pobude, če je verjetnost protinapada nizka
    if (sameRank.length > 0 && cardPts(sameRank[0]) === 0) {
      if (pOppSeven < 0.48 || (handCounts[G.leadRank] || 0) >= 2 || humanSlip) {
        handleAction(cur.seat, { type: 'PLAY', cardId: sameRank[0].id });
        return;
      }
    }
    if (sevens.length > 0 && humanSlip && Math.random() < 0.25) {
      handleAction(cur.seat, { type: 'PLAY', cardId: sevens[0].id });
      return;
    }

    // 3. Odvrzi najvarnejšo karto (najprej brez točk, osamljeno karto, ki se ne ujema z ničemer)
    const dumpPool = cur.hand.filter(c => cardPts(c) === 0 && c.rank !== '7');
    if (dumpPool.length > 0) {
      dumpPool.sort((a, b) => (handCounts[a.rank] || 1) - (handCounts[b.rank] || 1));
      handleAction(cur.seat, { type: 'PLAY', cardId: dumpPool[0].id });
      return;
    }

    // Če ima v roki samo še točke (10/A) in sedmice, raje odvrzi točko z večjo verjetnostjo, da jo lahko kasneje pobere, kot da vržeš 7
    const ptsCards = cur.hand.filter(c => cardPts(c) > 0);
    const fallback = ptsCards[0] || cur.hand[0];
    handleAction(cur.seat, { type: 'PLAY', cardId: fallback.id });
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
  if (role === 'host' && mqttClient?.connected) {
    guestList.forEach(g => {
      mqttClient.publish(roomTopic + '/to/' + g.id, JSON.stringify({ type: 'STATE', state: sanitizeForSeat(g.seat) }));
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
    let revealEl = document.getElementById('lustikReveal');
    if (!revealEl) {
      revealEl = document.createElement('div');
      revealEl.id = 'lustikReveal';
      document.getElementById('winnerTitle').insertAdjacentElement('afterend', revealEl);
    }
    if (V.lustikCards && V.lustikCards.length === 4) {
      const lbl = V.lustikWinnerName === 'Računalnik' ? 'Računalnikove karte:' : `${V.lustikWinnerName} — karte:`;
      revealEl.innerHTML = `<div style="font-size:14px;font-weight:700;color:#a7f3d0;margin-bottom:8px;">${lbl}</div>
        <div style="display:flex;justify-content:center;gap:8px;margin-bottom:4px;">${V.lustikCards.map(c => renderCardHTML(c)).join('')}</div>`;
      revealEl.hidden = false;
    } else {
      revealEl.innerHTML = '';
      revealEl.hidden = true;
    }
    document.getElementById('finalScoresText').textContent = V.numPlayers === 4
      ? `Ekipa A: ${V.players.filter(p => p.team === 'A').reduce((s, p) => s + p.points, 0)} t.  |  Ekipa B: ${V.players.filter(p => p.team === 'B').reduce((s, p) => s + p.points, 0)} t.`
      : V.players.map(p => `${p.name}: ${p.points} t.`).join('  |  ');
  }
}

function dispatchAction(action) {
  if (role === 'client' && mqttClient?.connected) mqttClient.publish(roomTopic + '/host', JSON.stringify({ type: 'ACTION', id: myClientId, action }));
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
    const g = guestList.find(x => x.seat === s);
    lines.push(`<div>${s + 1}. ${g ? g.name + ' (Povezan)' : 'Prosto (Računalnik)'}</div>`);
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

  const brokerUrl = 'wss://' + 'broker.emqx' + '.io:8084/mqtt';

  document.getElementById('hostBtn').onclick = () => {
    if (typeof mqtt === 'undefined') { document.getElementById('lobbyStatus').textContent = 'MQTT ni naložen.'; return; }
    if (mqttClient) { try { mqttClient.end(true); } catch (e) {} }
    role = 'host'; mySeat = 0; guestList = [];
    const code = randomCode();
    roomTopic = 'lustik/v1/' + code;
    document.getElementById('roomCodeDisplay').textContent = '...';
    document.getElementById('lobbyStatus').textContent = 'Odpiranje sobe...';
    document.getElementById('hostPanel').hidden = false;
    updateSeatList();

    mqttClient = mqtt.connect(brokerUrl);
    mqttClient.on('connect', () => {
      mqttClient.subscribe(roomTopic + '/host');
      document.getElementById('roomCodeDisplay').textContent = code;
      document.getElementById('lobbyStatus').textContent = 'Soba odprta! Deli kodo.';
    });
    mqttClient.on('error', () => {
      document.getElementById('lobbyStatus').textContent = 'Napaka povezave s strežnikom.';
    });
    mqttClient.on('message', (topic, payload) => {
      try {
        const msg = JSON.parse(payload.toString());
        if (msg.type === 'HELLO') {
          const maxSeats = parseInt(document.getElementById('modeSelect').value);
          let existing = guestList.find(g => g.id === msg.id);
          if (!existing) {
            const taken = new Set([0, ...guestList.map(g => g.seat)]);
            let seat = -1;
            for (let s = 1; s < maxSeats; s++) if (!taken.has(s)) { seat = s; break; }
            if (seat === -1) return;
            existing = { id: msg.id, seat, name: msg.name || `Igralec ${seat + 1}` };
            guestList.push(existing);
            updateSeatList();
          }
          mqttClient.publish(roomTopic + '/to/' + existing.id, JSON.stringify({ type: 'WELCOME', seat: existing.seat }));
        } else if (msg.type === 'ACTION') {
          const g = guestList.find(x => x.id === msg.id);
          if (g) handleAction(g.seat, msg.action);
        }
      } catch (e) {}
    });
  };

  document.getElementById('startMultiBtn').onclick = () => {
    const n = parseInt(document.getElementById('modeSelect').value);
    const myName = document.getElementById('playerName').value.trim() || 'Gostitelj';
    initAuthoritativeGame(n, [{ seat: 0, name: myName }, ...guestList.map(g => ({ seat: g.seat, name: g.name }))]);
  };

  document.getElementById('joinBtn').onclick = () => {
    const code = document.getElementById('joinCodeInput').value.trim().toUpperCase();
    if (code.length !== 4 || typeof mqtt === 'undefined') {
      document.getElementById('lobbyStatus').textContent = 'Vpiši 4-črkovno kodo sobe.';
      return;
    }
    if (mqttClient) { try { mqttClient.end(true); } catch (e) {} }
    role = 'client';
    roomTopic = 'lustik/v1/' + code;
    document.getElementById('lobbyStatus').textContent = `Povezovanje v sobo ${code}...`;
    mqttClient = mqtt.connect(brokerUrl);
    mqttClient.on('connect', () => {
      mqttClient.subscribe(roomTopic + '/to/' + myClientId);
      mqttClient.publish(roomTopic + '/host', JSON.stringify({
        type: 'HELLO', id: myClientId, name: document.getElementById('playerName').value.trim() || 'Gost'
      }));
    });
    mqttClient.on('message', (topic, payload) => {
      try {
        const msg = JSON.parse(payload.toString());
        if (msg.type === 'WELCOME') { mySeat = msg.seat; document.getElementById('lobbyStatus').textContent = 'Povezan! Čakam gostitelja...'; }
        else if (msg.type === 'STATE') { G = msg.state; renderView(G); }
      } catch (e) {}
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
