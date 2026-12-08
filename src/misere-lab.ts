// Misère test bench on biased deals (misere-deals.ts).
//
//   npx tsx src/misere-lab.ts match <deals> <seed> <closed|open> "bidderSpec/defenderSpec" ...
//     plays every misère won in the auction (tuned20 bidding) once per pairing, on the same cards,
//     and prints how often each makes it.
//   npx tsx src/misere-lab.ts mistakes <deals> <seed> <closed|open> "bidderSpec/defenderSpec"
//     solves each position with all the cards known, and lists the plays that threw the hand away.
//   npx tsx src/misere-lab.ts leads <deals> <seed> <closed|open> "bidderSpec/defenderSpec/strongDefenderSpec" [worlds]
//     tries every opening lead (one JSON line per hand): made% over `worlds` redeals of the unseen cards against
//     the defenders and against perfect play, and the result on the real deal against the strong defenders.
//   npx tsx src/misere-lab.ts defleads <deals> <seed> <closed|open> "bidderSpec/defenderSpec/strongSpec" [worlds]
//     the same for the defenders' leads at tricks 2-4 (strongSpec plays both sides in the last column).
//
// Use natural-closed or natural-open in place of closed or open for ordinary deals, and closed-as-open
// (or natural-closed-as-open) to play the hands that won with misère as open misère.
// Work is split over 8 processes. Only about 1 deal in 18 becomes a closed misère.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { misereGapRisk } from "./strategies/heuristic.ts";
import { fileURLToPath } from "node:url";
import { PlayState, applyPlay, cloneState, continuePlay, defaultJokerSuit, isHandOver, seatToPlay, stepPlay, viewFor } from "./game.ts";
import { Card, isJoker, makeDeck } from "./cards.ts";
import { makeRng, deriveSeed } from "./rng.ts";
import { makeStrategy } from "./registry.ts";
import { meanCI } from "./tournament.ts";
import { makeContract, teamOf } from "./rules.ts";
import { Strategy } from "./player.ts";
import { misereDeal, startPlay } from "./misere-deals.ts";
import { MisereSolver, cardId } from "./strategies/misere-solver.ts";
import { currentWinner } from "./strategies/util.ts";
import { misereWorlds, playsOut, stateFromView } from "./strategies/misere-search.ts";

const JOBS = 8;
const DECK_BY_ID: Record<number, Card> = Object.fromEntries(makeDeck().map((c) => [cardId(c), c]));
const args = process.argv.slice(2);
const worker = args[0] === "worker" ? args.splice(0, 3) : null;
const [cmd, dealsArg, seedArg, kind, ...pairs] = args;
const deals = Number(dealsArg), seed = Number(seedArg), asOpen = /as-open/.test(kind), open = /open/.test(kind) && !asOpen, natural = /natural/.test(kind);

if (worker) {
  const from = Number(worker[1]), count = Number(worker[2]);
  const bidding = makeStrategy("tuned20");
  // "oracle" as the defenders: they see every card and play to beat the bid whenever they can.
  // "perfect" as the defenders: both sides see every card (the result needs no play).
  const specs = pairs.filter((p) => /[a-z]/.test(p)).map((p) => p.split("/").map((s) => (s === "oracle" || s === "perfect" ? null : makeStrategy(s))));
  const kinds = pairs.filter((p) => /[a-z]/.test(p)).map((p) => p.split("/")[1]);
  for (let i = from; i < from + count; i++) {
    const d = misereDeal(seed, i, bidding, open, natural);
    if (!d) continue;
    // Misère hands played as open misère instead.
    if (asOpen) d.contract = makeContract({ kind: "openMisere" }, d.contract.bidder);
    if (cmd === "match") {
      const t: number[] = [];
      const made = specs.map(([b, def], k) => {
        const st = startPlay(d, b!);
        const t0 = performance.now();
        if (kinds[k] === "perfect") {
          const solver = new MisereSolver();
          const bidder = d.contract.bidder;
          solver.load([bidder, (bidder + 1) % 4, (bidder + 3) % 4].map((s) => st.hands[s].map(cardId)));
          t.push(performance.now() - t0);
          return st.hands[bidder].some((c) => solver.tryCard(0, cardId(c), -1, -1, 0, 2)) ? 1 : 0;
        }
        continuePlay(st, seats(d.contract.bidder, b!, def ?? oracle(st)), makeRng(deriveSeed(seed, i, 1000)));
        t.push(performance.now() - t0);
        return st.teamTricks[teamOf(d.contract.bidder)] === 0 ? 1 : 0;
      });
      process.stdout.write(JSON.stringify({ i, made, t, risk: misereGapRisk(d.hands[d.contract.bidder], 0, 0.5) }) + "\n");
    } else if (cmd === "leads") {
      process.stdout.write(JSON.stringify({ i, ...openingLeads(startPlay(d, specs[0][0]!), (specs[0] as Strategy[]), Number(pairs[1] ?? 30), i) }) + "\n");
    } else if (cmd === "defleads") {
      defenderLeads(startPlay(d, specs[0][0]!), (specs[0] as Strategy[]), Number(pairs[1] ?? 30), i);
    } else {
      const st = startPlay(d, specs[0][0]!);
      for (const m of mistakes(st, specs[0][0]!, specs[0][1]!, makeRng(deriveSeed(seed, i, 1000)))) process.stdout.write(JSON.stringify({ i, ...m }) + "\n");
    }
  }
} else {
  const per = Math.ceil(deals / JOBS);
  const outs = await Promise.all(Array.from({ length: JOBS }, (_, k) => new Promise<string>((res, rej) => {
    const p = spawn(fileURLToPath(new URL("../node_modules/.bin/tsx", import.meta.url)),
      [fileURLToPath(import.meta.url), "worker", String(k * per), String(Math.max(0, Math.min(per, deals - k * per))), ...args],
      { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    p.stdout.on("data", (x) => (out += x));
    p.on("close", (c) => (c === 0 ? res(out) : rej(new Error(`worker exited with ${c}`))));
  })));
  const rows = outs.flatMap((o) => o.split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  if (cmd === "match") report(rows);
  if (process.env.ROWS) writeFileSync(process.env.ROWS, rows.map((r) => JSON.stringify(r)).join("\n"));
  else for (const r of rows) console.log(JSON.stringify(r));
}

function seats(bidder: number, b: Strategy, d: Strategy): Strategy[] {
  return [0, 1, 2, 3].map((s) => (teamOf(s) === teamOf(bidder) ? b : d));
}

/** Defenders who see every card in `st` (as play goes on) and beat the bid whenever any card does. */
function oracle(st: PlayState): Strategy {
  const solver = new MisereSolver(), plain = makeStrategy("tuned22:misereSearch=0");
  return {
    ...plain, name: "oracle",
    play: (v) => {
      const card = plain.play(v);
      if (v.legal.length === 1) return card;
      const bidder = st.contract.bidder, order = [bidder, (bidder + 1) % 4, (bidder + 3) % 4];
      const win = currentWinner(v);
      const led = v.ledSuit === null ? -1 : "SCDH".indexOf(v.ledSuit);
      solver.load(order.map((s) => st.hands[s].map(cardId)));
      const p = order.indexOf(v.seat);
      const beats = (c: Card) => !solver.tryCard(p, cardId(c), led, win ? (win.power === 100 ? 20 : win.power - 4) : -1, win ? order.indexOf(win.seat) : p, 2 - v.current.length);
      return beats(card) ? card : v.legal.find(beats) ?? card;
    },
  };
}

function report(rows: { made: number[]; t: number[] }[]) {
  console.log(`${asOpen ? "Misère played open" : open ? "Open misère" : "Misère"}: ${rows.length} hands from ${deals} ${natural ? "ordinary" : "biased"} deals, seed ${seed}. Made %, and the difference from the first pairing.`);
  pairs.forEach((p, k) => {
    const m = meanCI(rows.map((r) => r.made[k]));
    const d = meanCI(rows.map((r) => r.made[k] - r.made[0]));
    const ms = rows.reduce((a, r) => a + r.t[k], 0) / rows.length;
    console.log(`${p.padEnd(76)} ${(100 * m.mean).toFixed(1).padStart(5)}%   ${k ? `${d.mean >= 0 ? "+" : ""}${(100 * d.mean).toFixed(1)} ± ${(100 * d.ci95).toFixed(1)}` : "           "}   ${ms.toFixed(0)} ms/hand`);
  });
}

function openingLeads(st: PlayState, [b, d, strong]: Strategy[], worlds: number, i: number) {
  const bidder = st.contract.bidder;
  const order = [bidder, (bidder + 1) % 4, (bidder + 3) % 4];
  const v = viewFor(st, bidder, makeRng(1));
  const ws = misereWorlds(v, { worlds, tries: 400, maxRisk: 1 }, makeRng(deriveSeed(seed, i, 55)));
  const solver = new MisereSolver();
  const made = (s0: PlayState, c: Card, def: Strategy, salt: number) => {
    const s = cloneState(s0);
    applyPlay(s, c);
    const ps = seats(bidder, b, def), rng = makeRng(deriveSeed(seed, i, salt));
    while (!isHandOver(s) && s.teamTricks[teamOf(bidder)] === 0) stepPlay(s, ps, rng);
    return s.teamTricks[teamOf(bidder)] === 0 ? 1 : 0;
  };
  // Cards next to each other in the hand are the same lead.
  const cards = v.legal.filter((c) => !isJoker(c) && !v.legal.some((x) => !isJoker(x) && cardId(x) === cardId(c) - 1 && x[1] === c[1]));
  const leads = cards.map((c) => {
    let r = 0, dd = 0;
    ws.forEach((w, k) => {
      const s = cloneState(st);
      w.forEach((h, p) => { s.hands[order[p]] = h.map((x) => DECK_BY_ID[x]); });
      r += made(s, c, d, 2000 + k);
    });
    return { c, r: r / worlds, dd, s: strong ? made(st, c, strong, 1000) : null };
  });
  for (const w of ws) {
    solver.load(w);
    leads.forEach((l) => { l.dd += (solver.tryCard(0, cardId(l.c), -1, -1, 0, 2) ? 1 : 0) / worlds; });
  }
  return { hand: v.hand, disc: st.discarded, rule: b.play(v), leads };
}

function defenderLeads(st: PlayState, [b, d, strong]: Strategy[], worlds: number, i: number) {
  const bidder = st.contract.bidder;
  const order = [bidder, (bidder + 1) % 4, (bidder + 3) % 4];
  const ps = seats(bidder, b, d), rng = makeRng(deriveSeed(seed, i, 1000));
  const solver = new MisereSolver();
  while (st.tricks.length < 4 && st.teamTricks[teamOf(bidder)] === 0) {
    const seat = seatToPlay(st);
    if (st.tricks.length >= 1 && st.current.length === 0) {
      const v = viewFor(st, seat, makeRng(1));
      const ws = misereWorlds(v, { worlds, tries: 400, maxRisk: 1 }, makeRng(deriveSeed(seed, i, 60 + st.tricks.length)));
      const cards = v.legal.filter((c) => !isJoker(c) && !v.legal.some((x) => !isJoker(x) && cardId(x) === cardId(c) - 1 && x[1] === c[1]));
      const leads = cards.map((c) => ({
        c, dd: 0,
        r: ws.filter((w) => playsOut(stateFromView(v, w), c, (x) => ps[x.seat].play(x), rng)).length / worlds,
        s: strong ? (playsOut(st, c, (x) => strong.play(x), makeRng(deriveSeed(seed, i, 70))) ? 1 : 0) : null,
      }));
      for (const w of ws) {
        solver.load(w);
        leads.forEach((l) => { l.dd += (solver.tryCard(order.indexOf(seat), cardId(l.c), -1, -1, order.indexOf(seat), 2) ? 1 : 0) / worlds; });
      }
      process.stdout.write(JSON.stringify({
        i, trick: st.tricks.length + 1, me: order.indexOf(seat), hand: v.hand, rule: d.play(v), leads,
        tricks: v.tricks.map((t) => t.plays.map((x) => [order.indexOf(x.seat), x.card])),
      }) + "\n");
    }
    stepPlay(st, ps, rng);
  }
}

/** Plays that changed the result against best play on the known cards. */
function* mistakes(st: PlayState, b: Strategy, d: Strategy, rng: () => number) {
  const bidder = st.contract.bidder;
  const solver = new MisereSolver();
  const order = [bidder, (bidder + 1) % 4, (bidder + 3) % 4];
  const players = seats(bidder, b, d);
  while (!isHandOver(st)) {
    const seat = seatToPlay(st), p = order.indexOf(seat);
    const v = viewFor(st, seat, rng);
    const card = players[seat].play(v);
    const named = st.ledSuit === null && isJoker(card) ? players[seat].jokerSuit?.(v) ?? defaultJokerSuit(st.hands[seat]) : undefined;
    if (v.legal.length > 1) {
      const win = currentWinner(v);
      const led = v.ledSuit === null ? -1 : "SCDH".indexOf(v.ledSuit);
      solver.load(order.map((s) => st.hands[s].map(cardId)));
      const ok = new Map(v.legal.map((c) => [c, solver.tryCard(p, cardId(c), led, win ? (win.power === 100 ? 20 : win.power - 4) : -1, win ? order.indexOf(win.seat) : p, 2 - v.current.length)]));
      const good = v.legal.filter((c) => ok.get(c) === (p === 0));
      if (good.length > 0 && !good.includes(card)) {
        yield {
          who: p === 0 ? "bidder" : "defender", trick: st.tricks.length + 1, pos: v.current.length,
          kind: v.ledSuit === null ? "lead" : v.legal.every((c) => !isJoker(c) && c[1] === v.ledSuit) ? "follow" : "void",
          card, good, hand: v.hand, table: v.current.map((x) => `${order.indexOf(x.seat)}:${x.card}`), hands: order.map((s) => st.hands[s].join(" ")),
        };
      }
    }
    applyPlay(st, card, named);
    if (st.tricks.length && st.tricks[st.tricks.length - 1].winner === bidder) return;
  }
}
