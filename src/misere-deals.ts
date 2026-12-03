// Deals biased toward misère, for testing misère play (not misère bidding:
// the hands are far from a random sample of those the rules see).
//
// One seat gets 4 of the 8 lowest cards (the two lowest of each suit); the
// other 39 cards are dealt at random. The auction is then run as usual, and the
// deal counts only if that seat wins it with a (closed) misère or open misère.
import { Card, makeDeck } from "./cards.ts";
import { Deal, PlayState, dealCards, runAuction } from "./game.ts";
import { Strategy } from "./player.ts";
import { Rng, deriveSeed, makeRng, shuffle } from "./rng.ts";
import { Contract, DEFAULT_RULES, makeContract } from "./rules.ts";

const LOWEST: Card[] = ["5S", "6S", "5C", "6C", "4D", "5D", "4H", "5H"];

export interface MisereDeal {
  index: number;
  hands: Card[][];
  kitty: Card[];
  dealer: number;
  contract: Contract;
  auction: PlayState["auction"];
}

export function dealBiased(rng: Rng, seat: number): Deal {
  const low = shuffle(LOWEST, rng).slice(0, 4);
  const rest = shuffle(makeDeck().filter((c) => !low.includes(c)), rng);
  const hands = [0, 1, 2, 3].map((s) => (s === seat ? [...low, ...rest.splice(0, 6)] : rest.splice(0, 10)));
  return { hands, kitty: rest };
}

/** Deal number `i`, if the favoured seat (with `natural`, an ordinary deal and any seat) wins the auction with the wanted kind of misère. */
export function misereDeal(seed: number, i: number, bidders: Strategy, open = false, natural = false): MisereDeal | null {
  const rng = makeRng(deriveSeed(seed, i));
  const dealer = i % 4;
  const deal = natural ? dealCards(rng) : dealBiased(rng, (i >> 2) % 4);
  const hands = deal.hands.map((h) => h.slice());
  const { auction, high } = runAuction(
    { deal, dealer, players: [bidders, bidders, bidders, bidders], scores: [0, 0], rules: DEFAULT_RULES, rng: makeRng(deriveSeed(seed, i, 7)) }, hands);
  if (!high || (!natural && high.seat !== (i >> 2) % 4) || high.bid.kind !== (open ? "openMisere" : "misere")) return null;
  return { index: i, hands: deal.hands, kitty: deal.kitty, dealer, contract: makeContract(high.bid, high.seat), auction };
}

/** The position at the start of play, once the bidder has put away three cards. */
export function startPlay(d: MisereDeal, bidder: Strategy): PlayState {
  const seat = d.contract.bidder;
  const thirteen = [...d.hands[seat], ...d.kitty];
  const discarded = bidder.discard({
    seat, dealer: d.dealer, rules: DEFAULT_RULES, scores: [0, 0], hand: thirteen.slice(), auction: d.auction,
    rng: makeRng(1), contract: d.contract, kitty: d.kitty.slice(),
  });
  const hands = d.hands.map((h) => h.slice());
  hands[seat] = thirteen.filter((c) => !discarded.includes(c));
  return {
    contract: d.contract, auction: d.auction, dealer: d.dealer, scores: [0, 0], rules: DEFAULT_RULES, hands, discarded,
    tricks: [], current: [], ledSuit: null, leader: seat, teamTricks: [0, 0],
  };
}
