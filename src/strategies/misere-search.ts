// Misère play by sampling: deal the unseen cards many times in ways that fit
// what this player has seen, solve each deal exactly (misere-solver.ts), and
// play the card that works in the most of them.
import { Card, isJoker, makeDeck, suitOf } from "../cards.ts";
import { PlayState, applyPlay, cloneState, defaultJokerSuit, isHandOver, seatToPlay, viewFor } from "../game.ts";
import { DiscardView, PlayView } from "../player.ts";
import { Rng } from "../rng.ts";
import { activeSeats, teamOf } from "../rules.ts";
import { JOKER_ID, MisereSolver, cardId } from "./misere-solver.ts";
import { currentWinner, unseenCards } from "./util.ts";

const SUIT_INDEX: Record<string, number> = { S: 0, C: 1, D: 2, H: 3 };
/** Rank index of the lowest card in each suit (the black 4s aren't in the deck). */
const BASE = [1, 1, 0, 0];

export interface MisereSearchOptions {
  worlds: number;
  /** Give up looking for a bidder hand that fits the bid after this many tries per world. */
  tries: number;
  /** Most net risks (see misereGapRisk) a bidder's ten cards may have. */
  maxRisk: number;
  /** Weight on playing each deal out with `rollout` for everyone, rather than solving it (0-1). */
  mix: number;
  /** Picks a card for whoever is to play, in a play-out. */
  rollout: (v: PlayView) => Card;
}
/** What dealing out the unseen cards needs to know. */
export type MisereSampling = Pick<MisereSearchOptions, "worlds" | "tries" | "maxRisk">;

const CARD_BY_ID: Card[] = [];
for (const c of makeDeck()) CARD_BY_ID[cardId(c)] = c;

/** misereGapRisk(hand, 1, 1), on card numbers, as suit masks. */
function gapRisk(m: Int32Array, joker: boolean): number {
  let risk = joker ? 1 : 0;
  for (let s = 0; s < 4; s++) {
    if (m[s] === 0) { risk--; continue; }
    let i = 0;
    for (let x = m[s]; x !== 0; x &= x - 1, i++) if (31 - Math.clz32(x & -x) - BASE[s] - 2 * i > 1) risk++;
  }
  return risk;
}

/** misereGapDiscard, on card numbers: removes the three worst cards from the masks; returns them. */
function gapDiscard(m: Int32Array, joker: boolean, out: number[]): void {
  out.length = 0;
  if (joker) out.push(JOKER_ID);
  while (out.length < 3) {
    let best = -1e9, bc = -1;
    for (let s = 0; s < 4; s++) {
      let len = 0;
      for (let x = m[s]; x !== 0; x &= x - 1) len++;
      let i = 0;
      for (let x = m[s]; x !== 0; x &= x - 1, i++) {
        const r = 31 - Math.clz32(x & -x);
        const score = (r - BASE[s] - 2 * i) * 100 - len * 10 + r;
        if (score > best) { best = score; bc = s * 11 + r; }
      }
    }
    out.push(bc);
    m[(bc / 11) | 0] &= ~(1 << bc % 11);
  }
}

/** Player numbers for the solver: 0 = bidder, 1 = next to play, 2 = the other defender. */
const role = (seat: number, bidder: number) => (seat === bidder ? 0 : (seat - bidder + 4) % 4 === 1 ? 1 : 2);

interface Known {
  me: number;
  mine: number[];
  pool: number[];
  sizes: number[];
  /** voids[player] is a bit mask of suits. */
  voids: number[];
  /** The bidder's cards played so far. */
  bidderPlayed: number[];
  exposed: number[] | null;
}

function knowledge(v: PlayView): Known {
  const bidder = v.contract.bidder;
  const voids = [0, 0, 0];
  const bidderPlayed: number[] = [];
  const sizes = [10, 10, 10];
  const tricks = [...v.tricks, ...(v.current.length ? [{ plays: v.current, ledSuit: v.ledSuit! }] : [])];
  for (const t of tricks) {
    t.plays.forEach((p, i) => {
      const r = role(p.seat, bidder);
      sizes[r]--;
      if (r === 0) bidderPlayed.push(cardId(p.card));
      if (i > 0 && (isJoker(p.card) || suitOf(p.card) !== t.ledSuit)) voids[r] |= 1 << SUIT_INDEX[t.ledSuit];
    });
  }
  return {
    me: role(v.seat, bidder), mine: v.hand.map(cardId), pool: unseenCards(v).map(cardId), sizes, voids, bidderPlayed,
    exposed: v.exposed ? v.exposed.map(cardId) : null,
  };
}

/** Deal `n` cards that `voids` allows from the front of a shuffled pool; the rest stay in `pool`. */
function dealTo(pool: number[], n: number, voids: number): number[] | null {
  const take: number[] = [];
  let w = 0;
  for (let i = 0; i < pool.length; i++) {
    const c = pool[i];
    if (take.length < n && (c === JOKER_ID || !(voids & (1 << ((c / 11) | 0))))) take.push(c);
    else pool[w++] = c;
  }
  pool.length = w;
  return take.length === n ? take : null;
}

function shuffleIn(a: number[], rng: Rng) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
}

/** One way the hidden cards could lie: the cards left in the hands of players 0, 1 and 2. */
function sampleWorld(k: Known, o: MisereSampling, rng: Rng): number[][] {
  const out: number[][] = [[], [], []];
  out[k.me] = k.mine;
  const m = new Int32Array(4);
  const disc: number[] = [];
  let relaxed = 0;
  for (let t = 0; ; t++) {
    const pool = k.pool.slice();
    shuffleIn(pool, rng);
    if (k.me !== 0) {
      if (k.exposed) out[0] = k.exposed;
      else {
        // The bidder's thirteen cards: those played, and the rest from the pool. Three came from the kitty.
        const need = 13 - k.bidderPlayed.length;
        const extra = pool.splice(0, need);
        const all = [...k.bidderPlayed, ...extra];
        shuffleIn(all, rng);
        m.fill(0);
        let joker = false;
        for (let i = 3; i < 13; i++) if (all[i] === JOKER_ID) joker = true; else m[(all[i] / 11) | 0] |= 1 << all[i] % 11;
        if (gapRisk(m, joker) > o.maxRisk + relaxed) {
          if (t % o.tries === o.tries - 1) relaxed++;
          continue;
        }
        for (let i = 0; i < 3; i++) if (all[i] === JOKER_ID) joker = true; else m[(all[i] / 11) | 0] |= 1 << all[i] % 11;
        gapDiscard(m, joker, disc);
        if (disc.some((c) => k.bidderPlayed.includes(c))) {
          // A person may discard differently; after enough tries put away the three highest unplayed cards instead.
          if (relaxed < 3) { if (t % o.tries === o.tries - 1) relaxed++; continue; }
          disc.length = 0;
          disc.push(...extra.slice().sort((a, b) => (b === JOKER_ID ? 99 : b % 11) - (a === JOKER_ID ? 99 : a % 11)).slice(0, 3));
        }
        const left = extra.filter((c) => !disc.includes(c));
        if (left.some((c) => c !== JOKER_ID && k.voids[0] & (1 << ((c / 11) | 0)))) {
          if (t % o.tries === o.tries - 1) relaxed++;
          if (relaxed < 12) continue;
        }
        out[0] = left;
      }
    }
    const order = [1, 2].filter((p) => p !== k.me);
    if (order.length === 2) {
      const open = (p: number) => pool.reduce((n, c) => n + (c === JOKER_ID || !(k.voids[p] & (1 << ((c / 11) | 0))) ? 1 : 0), 0);
      if (open(2) < open(1)) order.reverse();
    }
    let ok = true;
    for (const p of order) {
      const h = dealTo(pool, k.sizes[p], k.voids[p]);
      if (!h) { ok = false; break; }
      out[p] = h;
    }
    if (ok) return out;
    if (t > 20000) {
      const rest = k.pool.filter((c) => !out[0].includes(c) || k.me === 0);
      for (const p of order) out[p] = rest.splice(0, k.sizes[p]);
      return out;
    }
  }
}

const solver = new MisereSolver();

/** Deals of the unseen cards that fit this player's view: the cards left to players 0 (bidder), 1 and 2. */
export function misereWorlds(v: PlayView, o: MisereSampling, rng: Rng): number[][][] {
  const k = knowledge(v);
  return Array.from({ length: o.worlds }, () => sampleWorld(k, o, rng).map((h) => h.slice()));
}

/** The position `v` sees, with the hidden cards as in `world`. */
export function stateFromView(v: PlayView, world: number[][]): PlayState {
  const bidder = v.contract.bidder;
  const hands: Card[][] = [[], [], [], []];
  world.forEach((h, p) => { hands[p === 0 ? bidder : (bidder + (p === 1 ? 1 : 3)) % 4] = h.map((c) => CARD_BY_ID[c]); });
  return {
    contract: v.contract, auction: v.auction, dealer: v.dealer, scores: v.scores, rules: v.rules, hands, discarded: v.discarded ?? [],
    tricks: v.tricks.slice(), current: v.current.slice(), ledSuit: v.ledSuit, leader: v.current.length ? v.current[0].seat : v.seat, teamTricks: [0, 0],
  };
}

/** Does the bidder get home if `card` is played and everyone then plays by `rollout`? */
export function playsOut(s0: PlayState, card: Card, rollout: (v: PlayView) => Card, rng: Rng): boolean {
  const s = cloneState(s0), bt = teamOf(s.contract.bidder);
  const play = (c: Card) => applyPlay(s, c, isJoker(c) && s.ledSuit === null ? defaultJokerSuit(s.hands[seatToPlay(s)]) : undefined);
  play(card);
  while (!isHandOver(s) && s.teamTricks[bt] === 0) play(rollout(viewFor(s, seatToPlay(s), rng)));
  return s.teamTricks[bt] === 0;
}

/** For each legal card, the share of sampled deals in which the bidder gets home after it. */
export function misereScores(v: PlayView, o: MisereSearchOptions, rng: Rng): Map<Card, number> {
  const k = knowledge(v);
  const win = currentWinner(v);
  const led = v.ledSuit === null ? -1 : SUIT_INDEX[v.ledSuit];
  const pw = win === null ? -1 : win.power === 100 ? 20 : win.power - 4;
  const winner = win === null ? k.me : role(win.seat, v.contract.bidder);
  const rest = 2 - v.current.length;
  const ids = v.legal.map(cardId);
  const score = ids.map(() => 0);
  const res: number[] = [];
  for (let w = 0; w < o.worlds; w++) {
    const world = sampleWorld(k, o, rng);
    const st = o.mix > 0 ? stateFromView(v, world) : null;
    solver.load(world);
    ids.forEach((c, i) => {
      // A card next to one already tried in the same suit does the same job.
      const j = c === JOKER_ID || c % 11 === 0 ? -1 : ids.indexOf(c - 1);
      if (j >= 0 && j < i) res[i] = res[j];
      else {
        res[i] = o.mix < 1 && solver.tryCard(k.me, c, led, pw, winner, rest) ? 1 - o.mix : 0;
        if (st && playsOut(st, v.legal[i], o.rollout, rng)) res[i] += o.mix;
      }
      score[i] += res[i];
    });
  }
  return new Map(v.legal.map((c, i) => [c, score[i] / o.worlds]));
}

/** The best card by sampling; among cards that score the same, prefer `fallback` (the rules' choice). */
export function misereSearchPlay(v: PlayView, o: MisereSearchOptions, fallback: Card): Card {
  if (v.legal.length === 1) return v.legal[0];
  const scores = misereScores(v, o, v.rng);
  const sign = v.seat === v.contract.bidder ? 1 : -1;
  let best = fallback;
  for (const [c, x] of scores) if (sign * x > sign * scores.get(best)! + 1e-9) best = c;
  return best;
}

/**
 * Choose the misère bidder's three discards by sampling: try every three of the seven most awkward
 * cards (the best few of them carefully), lead by the rules, and see how often each gets home. `rule` is the rule's choice, kept on ties.
 */
export function misereSearchDiscard(v: DiscardView, o: MisereSearchOptions, rule: Card[]): Card[] {
  const out: number[] = [];
  // Awkwardness order: keep taking the rule's worst card.
  const m = new Int32Array(4);
  let joker = false;
  for (const c of v.hand) if (isJoker(c)) joker = true; else m[SUIT_INDEX[suitOf(c)]] |= 1 << cardId(c) % 11;
  const order: number[] = joker ? [JOKER_ID] : [];
  while (order.length < 7) { gapDiscard(m, false, out); order.push(...out); }
  const cand = order.slice(0, 7).map((c) => CARD_BY_ID[c]);
  const sets: Card[][] = [rule];
  for (let a = 0; a < 7; a++) for (let b = a + 1; b < 7; b++) for (let c = b + 1; c < 7; c++) {
    const s = [cand[a], cand[b], cand[c]];
    if ((!joker || a === 0) && !s.every((x) => rule.includes(x))) sets.push(s);
  }
  const held = new Set(v.hand);
  const pool = makeDeck().filter((c) => !held.has(c)).map(cardId);
  const worlds = Array.from({ length: o.worlds }, () => { shuffleIn(pool, v.rng); return [pool.slice(0, 10), pool.slice(10, 20)]; });
  const views = sets.map((discarded): PlayView => {
    const hand = v.hand.filter((c) => !discarded.includes(c));
    return {
      seat: v.seat, dealer: v.dealer, rules: v.rules, scores: v.scores, hand, auction: v.auction, rng: v.rng, contract: v.contract,
      activeSeats: activeSeats(v.contract), tricks: [], current: [], ledSuit: null, legal: hand, exposed: null, discarded,
    };
  });
  const score = (i: number, n: number, mix: number) => {
    const x = views[i], mine = x.hand.map(cardId), lead = o.rollout(x);
    let total = 0;
    for (const w of worlds.slice(0, n)) {
      const world = [mine, w[0], w[1]];
      if (mix < 1) { solver.load(world); if (solver.tryCard(0, cardId(lead), -1, -1, 0, 2)) total += 1 - mix; }
      if (mix > 0 && playsOut(stateFromView(x, world), lead, o.rollout, v.rng)) total += mix;
    }
    return total;
  };
  // A quick look at every set by playing out alone, then a careful one at the best few (and the rule's).
  const quick = sets.map((_, i) => ({ i, s: score(i, Math.ceil(o.worlds / 2), 1) }));
  const short = [0, ...quick.slice(1).sort((a, b) => b.s - a.s).slice(0, 5).map((q) => q.i)];
  let best = rule, bestScore = -1;
  for (const i of short) {
    const x = score(i, o.worlds, o.mix);
    if (x > bestScore + 1e-9) { best = sets[i]; bestScore = x; }
  }
  return best;
}
