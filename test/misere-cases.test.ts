import { describe, expect, it } from "vitest";
import { Card } from "../src/cards.ts";
import { PlayView } from "../src/player.ts";
import { DEFAULT_RULES, legalPlays, makeContract } from "../src/rules.ts";
import { makeRng } from "../src/rng.ts";
import { makeStrategy } from "../src/registry.ts";

const misere = { kind: "misere" as const };
const view = (hand: Card[], over: Partial<PlayView>): PlayView => ({
  seat: 0, dealer: 3, rules: DEFAULT_RULES, scores: [0, 0], hand, rng: makeRng(1),
  auction: [{ seat: 0, bid: misere }, { seat: 1, bid: null }, { seat: 2, bid: null }, { seat: 3, bid: null }],
  contract: makeContract(misere, 0), activeSeats: [0, 1, 3], exposed: null, discarded: ["AS", "KS", "AC"],
  tricks: [], current: [], ledSuit: null, legal: legalPlays(hand, null, null), ...over,
});

describe("the misère bidder's play (tuned21)", () => {
  it("plays the 5♦, not the ace, over a led 4♦ with a defender still to play", () => {
    // East won the first trick and leads the 4♦; West is still to play and hasn't shown out.
    const hand: Card[] = ["5D", "AD", "6C", "7C", "8C", "5H", "7H", "6S", "8S"];
    const v = view(hand, {
      tricks: [{ leader: 0, ledSuit: "S", winner: 3, plays: [{ seat: 0, card: "5S" }, { seat: 1, card: "9S" }, { seat: 3, card: "JS" }] }],
      current: [{ seat: 3, card: "4D" }], ledSuit: "D", legal: legalPlays(hand, "D", null),
    });
    expect(makeStrategy("tuned20").play(v)).toBe("AD");
    expect(makeStrategy("tuned21").play(v)).toBe("5D");
  });
  it("opens from a safe suit, not the 7 of a J-7, with the 4, 5 and 6 still out", () => {
    const hand: Card[] = ["5S", "6S", "7S", "8S", "5C", "6C", "7C", "8C", "JH", "7H"];
    const v = view(hand, { discarded: ["JK", "AD", "KD"] });
    expect(makeStrategy("tuned20").play(v)).toBe("7H");
    for (let i = 1; i <= 5; i++) expect(makeStrategy("tuned21").play({ ...v, rng: makeRng(i) })).not.toMatch(/H$/);
  });
});
