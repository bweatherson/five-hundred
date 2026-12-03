import { describe, expect, it } from "vitest";
import { Card, makeDeck, SUITS, isJoker, suitOf } from "../src/cards.ts";
import { cardPower, legalPlays } from "../src/rules.ts";
import { makeRng, shuffle } from "../src/rng.ts";
import { MisereSolver, cardId } from "../src/strategies/misere-solver.ts";

/** Plain brute force, straight from the rules: player 0 is the bidder. */
function brute(hands: Card[][], leader: number): boolean {
  if (hands.every((h) => h.length === 0)) return true;
  const step = (hs: Card[][], cur: { p: number; c: Card }[], led: (typeof SUITS)[number] | null): boolean => {
    if (cur.length === 3) {
      const win = cur.reduce((a, b) => (cardPower(b.c, led!, null) > cardPower(a.c, led!, null) ? b : a)).p;
      return win !== 0 && brute(hs, win);
    }
    const p = (leader + cur.length) % 3;
    for (const c of legalPlays(hs[p], led, null)) {
      for (const s of led ? [led] : isJoker(c) ? SUITS : [suitOf(c)]) {
        const ok = step(hs.map((h, i) => (i === p ? h.filter((x) => x !== c) : h)), [...cur, { p, c }], s);
        if (p === 0 && ok) return true;
        if (p !== 0 && !ok) return false;
      }
    }
    return p !== 0;
  };
  return step(hands, [], null);
}

describe("misère solver", () => {
  it("agrees with brute force on small endings", () => {
    const s = new MisereSolver();
    const rng = makeRng(3);
    const seen = [0, 0];
    for (let i = 0; i < 1500; i++) {
      const n = 2 + (i % 3);
      // Low cards for the bidder, so that both answers come up often.
      const deck = shuffle(makeDeck(), rng);
      const bidder = deck.filter((c) => !isJoker(c)).slice(0, n + 1).sort((a, b) => cardId(a) % 11 - cardId(b) % 11).slice(0, n);
      const rest = deck.filter((c) => !bidder.includes(c));
      const hands = [bidder, rest.slice(0, n), rest.slice(n, 2 * n)];
      const leader = i % 3;
      const want = brute(hands, leader);
      s.load(hands.map((h) => h.map(cardId)));
      expect(s.safe(leader), `${JSON.stringify(hands)} leader ${leader}`).toBe(want);
      seen[want ? 1 : 0]++;
    }
    expect(Math.min(...seen)).toBeGreaterThan(200);
  });
});
