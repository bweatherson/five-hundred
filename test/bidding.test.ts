import { describe, expect, it } from "vitest";
import { Card } from "../src/cards.ts";
import { makeStrategy } from "../src/registry.ts";
import { DEFAULT_RULES, legalBids } from "../src/rules.ts";
import { makeRng } from "../src/rng.ts";

const hand: Card[] = ["JK", "JH", "JD", "AH", "KH", "QH", "AS", "KS", "AC", "9C"];
const view = (scores: [number, number]) => ({
  seat: 1, dealer: 0, rules: DEFAULT_RULES, scores, hand, auction: [], rng: makeRng(1), legal: legalBids([], DEFAULT_RULES),
});
const level = (b: ReturnType<ReturnType<typeof makeStrategy>["bid"]>) => (b && b.kind === "suit" ? b.tricks : 0);

describe("jump bids", () => {
  it("tuned16 opens a big hand at its full value, where tuned15 opens at 6", () => {
    expect(level(makeStrategy("tuned15").bid(view([0, 0])))).toBe(6);
    expect(level(makeStrategy("tuned16").bid(view([0, 0])))).toBeGreaterThanOrEqual(8);
  });
  it("doesn't jump past the cheapest bid that wins the game", () => {
    // Seat 1's side has 440: 6♥ (100) is enough.
    const b = makeStrategy("tuned16").bid(view([0, 440]));
    expect(b).toEqual({ kind: "suit", tricks: 6, strain: "H" });
  });
});

describe("partner support by level (tuned20)", () => {
  const h: Card[] = ["8S", "6S", "5S", "KH", "6H", "AC", "TC", "5C", "KD", "JK"];
  const after = (tricks: number) => {
    const auction = [{ seat: 3, bid: { kind: "suit" as const, tricks, strain: "S" as const } }, { seat: 0, bid: null }];
    return { seat: 1, dealer: 2, rules: DEFAULT_RULES, scores: [0, 0] as [number, number], hand: h, auction, rng: makeRng(1), legal: legalBids(auction, DEFAULT_RULES) };
  };
  it("raises partner's 6♠ to 7♠, and partner's 7♠ to 8♠", () => {
    expect(makeStrategy("tuned20").bid(after(6))).toEqual({ kind: "suit", tricks: 7, strain: "S" });
    expect(makeStrategy("tuned20").bid(after(7))).toEqual({ kind: "suit", tricks: 8, strain: "S" });
    expect(makeStrategy("tuned19").bid(after(7))).toBeNull();
  });
});

describe("score boost without the jump (tuned22)", () => {
  it("competes when well behind, but doesn't jump to 8 on the boost", () => {
    // We (seat 3) have 90; they have 320. Worth about 7♥ on its own.
    const hand: Card[] = ["9C", "5H", "4D", "9S", "8S", "AS", "5C", "JD", "JH", "JK"];
    const v = { seat: 3, dealer: 2, rules: DEFAULT_RULES, scores: [320, 90] as [number, number], hand, auction: [], rng: makeRng(1), legal: legalBids([], DEFAULT_RULES) };
    expect(makeStrategy("tuned21").bid(v)).toEqual({ kind: "suit", tricks: 8, strain: "H" });
    expect(makeStrategy("tuned22").bid(v)).toEqual({ kind: "suit", tricks: 7, strain: "H" });
  });
});

describe("open misère judged with the kitty (tuned23)", () => {
  // Low cards in three suits and a lone high diamond: the 10♦ (and most diamonds the kitty brings) can go in the discard.
  const v = (hand: Card[]) => ({ seat: 1, dealer: 0, rules: DEFAULT_RULES, scores: [0, 0] as [number, number], hand, auction: [], rng: makeRng(1), legal: legalBids([], DEFAULT_RULES) });
  it("bids open misère with a lone 10♦ and low cards elsewhere, where tuned22 passes", () => {
    const hand: Card[] = ["5S", "6S", "8S", "5C", "7C", "9C", "4H", "6H", "8H", "TD"];
    expect(makeStrategy("tuned22").bid(v(hand))).toBeNull();
    expect(makeStrategy("tuned23").bid(v(hand))).toEqual({ kind: "openMisere" });
  });
  it("doesn't bid it on a hand with high cards in every suit", () => {
    const hand: Card[] = ["5S", "QS", "KS", "5C", "JC", "AC", "4H", "QH", "AH", "KD"];
    expect(makeStrategy("tuned23").bid(v(hand))?.kind).not.toBe("openMisere");
  });
});
