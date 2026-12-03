// Exact solver for misère card play with all three hands known. The only
// question is whether the bidder ever wins a trick, so a position is a plain
// win or loss and the search stops at the first trick the bidder takes.
//
// Players are 0 = bidder, 1 = the next seat to play after the bidder, 2 = the
// other defender (the bidder's partner sits out). Suits are 0-3 and ranks are
// bits 0 (the 4) to 10 (the ace). The Joker belongs to no suit: it beats
// everything, and can only be played when void or on lead (naming a suit).
import { Card, SUITS, isJoker, rankOf, suitOf } from "../cards.ts";

const TT_BITS = 20;
const TT_SIZE = 1 << TT_BITS;
const TT_MASK = TT_SIZE - 1;
export const JOKER_ID = 44;

/** Card number: suit * 11 + (rank - 4); the Joker is 44. */
export function cardId(c: Card): number {
  return isJoker(c) ? JOKER_ID : SUITS.indexOf(suitOf(c)) * 11 + rankOf(c) - 4;
}

export class MisereSolver {
  /** Cards held: h[player * 4 + suit] is a mask of ranks. */
  readonly h = new Int32Array(12);
  /** Who holds the Joker (-1 = nobody). */
  joker = -1;
  nodes = 0;
  private ka = 0;
  private kb = 0;
  private readonly za = new Int32Array(3 * 45);
  private readonly zb = new Int32Array(3 * 45);
  private readonly zl = new Int32Array(3);
  private readonly ta = new Int32Array(TT_SIZE);
  private readonly tb = new Int32Array(TT_SIZE);
  /** generation * 2 + result */
  private readonly tv = new Int32Array(TT_SIZE);
  private gen = 1;

  constructor() {
    let x = 0x9e3779b9 | 0;
    const next = () => {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      return Math.imul(x, 0x2545f491) ^ (x >>> 11);
    };
    for (let i = 0; i < 135; i++) { this.za[i] = next(); this.zb[i] = next(); }
    for (let i = 0; i < 3; i++) this.zl[i] = next();
  }

  /** Set up a position from three lists of card numbers. */
  load(hands: ArrayLike<number>[]) {
    this.h.fill(0);
    this.joker = -1;
    this.ka = 0; this.kb = 0;
    this.gen++;
    for (let p = 0; p < 3; p++) for (let i = 0; i < hands[p].length; i++) this.put(p, hands[p][i]);
  }

  private put(p: number, c: number) {
    if (c === JOKER_ID) this.joker = p;
    else this.h[p * 4 + ((c / 11) | 0)] |= 1 << c % 11;
    this.ka ^= this.za[p * 45 + c]; this.kb ^= this.zb[p * 45 + c];
  }
  private take(p: number, c: number) {
    if (c === JOKER_ID) this.joker = -1;
    else this.h[p * 4 + ((c / 11) | 0)] &= ~(1 << c % 11);
    this.ka ^= this.za[p * 45 + c]; this.kb ^= this.zb[p * 45 + c];
  }

  /** One card from each run of equivalent cards in `mask` (no live card of another player between them). */
  private reps(mask: number, live: number): number {
    let out = 0, prev = false;
    for (let l = live; l !== 0; l &= l - 1) {
      const b = l & -l;
      const mineHere = (mask & b) !== 0;
      if (mineHere && !prev) out |= b;
      prev = mineHere;
    }
    return out;
  }

  /**
   * Can the bidder get through the rest of the hand without winning a trick,
   * with `leader` on lead at the start of a trick?
   */
  safe(leader: number): boolean {
    if (this.joker === 0) return false;
    const h = this.h;
    if ((h[0] | h[1] | h[2] | h[3]) === 0) return true;
    if (leader !== 0) {
      const q = this.quick(leader);
      if (q !== 0) return q > 0;
    }
    const a = this.ka ^ this.zl[leader], b = this.kb;
    const slot = (a ^ (b >>> 7)) & TT_MASK;
    if (this.ta[slot] === a && this.tb[slot] === b && this.tv[slot] >> 1 === this.gen) return (this.tv[slot] & 1) === 1;
    this.nodes++;
    const r = this.lead(leader);
    this.ta[slot] = a; this.tb[slot] = b; this.tv[slot] = this.gen * 2 + (r ? 1 : 0);
    return r;
  }

  /**
   * With a defender on lead: 1 = certainly safe, -1 = certainly lost, 0 = needs a search.
   * Lost: the leader has a card below all the bidder's in some suit, and the other defender can
   * stay below them too (or is void). Safe: in every suit, the bidder's i-th lowest card (from 0)
   * has at most i defenders' cards below it, so there is always a card to duck with.
   */
  private quick(leader: number): number {
    const h = this.h, L = leader * 4, O = (3 - leader) * 4;
    let safe = true;
    const canDuck = (h[O] | h[O + 1] | h[O + 2] | h[O + 3]) !== 0; // else a void other defender must play the Joker
    for (let s = 0; s < 4; s++) {
      const b = h[s];
      if (b === 0) continue;
      const low = (b & -b) - 1; // ranks below the bidder's lowest
      const other = h[O + s];
      if ((h[L + s] & low) !== 0 && (other === 0 ? canDuck : (other & low) !== 0)) return -1;
      if (!safe) continue;
      const d = h[L + s] | other;
      let i = 0;
      for (let x = b; x !== 0; x &= x - 1, i++) {
        let n = d & ((x & -x) - 1), k = 0;
        for (; n !== 0; n &= n - 1) k++;
        if (k > i) { safe = false; break; }
      }
    }
    return safe ? 1 : 0;
  }

  private lead(leader: number): boolean {
    const h = this.h;
    for (let s = 0; s < 4; s++) {
      const live = h[s] | h[4 + s] | h[8 + s];
      const m = this.reps(h[leader * 4 + s], live);
      if (leader === 0) {
        for (let x = m; x !== 0; x &= x - 1) {
          const c = s * 11 + 31 - Math.clz32(x & -x);
          this.take(0, c);
          const ok = this.after(1, 2, s, c % 11, 0);
          this.put(0, c);
          if (ok) return true;
        }
      } else if (h[s] !== 0) {
        // Suits the bidder still holds first: those are the ones that can catch them.
        for (let x = m; x !== 0; x &= x - 1) {
          const c = s * 11 + 31 - Math.clz32(x & -x);
          if (!this.defLead(leader, c, s)) return false;
        }
      }
    }
    if (leader === 0) return false;
    for (let s = 0; s < 4; s++) {
      if (h[s] !== 0) continue;
      const m = this.reps(h[leader * 4 + s], h[4 + s] | h[8 + s]);
      for (let x = m; x !== 0; x &= x - 1) {
        const c = s * 11 + 31 - Math.clz32(x & -x);
        if (!this.defLead(leader, c, s)) return false;
      }
    }
    if (this.joker === leader) {
      for (let s = 0; s < 4; s++) if (!this.defLead(leader, JOKER_ID, s)) return false;
    }
    return true;
  }

  private defLead(leader: number, c: number, s: number): boolean {
    this.take(leader, c);
    const pw = c === JOKER_ID ? 20 : c % 11;
    const r = leader === 1 ? this.after(2, 0, s, pw, 1) : this.after(0, 1, s, pw, 2);
    this.put(leader, c);
    return r;
  }

  /**
   * Player `p` to play to a trick in suit `s` whose best card so far has power
   * `pw` and belongs to `win`; `q` plays after them (-1 if `p` is last).
   * Returns whether the bidder survives.
   */
  after(p: number, q: number, s: number, pw: number, win: number): boolean {
    const h = this.h;
    const inSuit = h[p * 4 + s];
    if (p === 0) {
      if (inSuit !== 0) {
        const under = pw > 10 ? inSuit : inSuit & ((1 << pw) - 1);
        if (under !== 0) {
          // The highest card that loses is always at least as good as a lower one.
          const c = 31 - Math.clz32(under);
          this.take(0, s * 11 + c);
          const ok = q < 0 ? this.safe(win) : this.after(q, -1, s, pw, win);
          this.put(0, s * 11 + c);
          if (ok) return true;
        }
        if (q < 0) return false;
        for (let x = inSuit & ~under; x !== 0; x &= x - 1) {
          const c = 31 - Math.clz32(x & -x);
          this.take(0, s * 11 + c);
          const ok = this.after(q, -1, s, c, 0);
          this.put(0, s * 11 + c);
          if (ok) return true;
        }
        return false;
      }
      // Void: throw the top card of some suit.
      for (let t = 0; t < 4; t++) {
        const m = h[t];
        if (m === 0) continue;
        const c = t * 11 + 31 - Math.clz32(m);
        this.take(0, c);
        const ok = q < 0 ? this.safe(win) : this.after(q, -1, s, pw, win);
        this.put(0, c);
        if (ok) return true;
      }
      return false;
    }
    // A defender: they win if any card leads to the bidder taking a trick.
    if (inSuit !== 0) {
      for (let x = inSuit; x !== 0; x &= x - 1) {
        const c = 31 - Math.clz32(x & -x);
        // Skip a card equivalent to the next one down that we also hold.
        if (c > 0 && (inSuit & (1 << (c - 1))) !== 0) continue;
        if (!this.defPlay(p, q, s * 11 + c, s, c > pw ? c : pw, c > pw ? p : win)) return false;
      }
      return true;
    }
    for (let t = 0; t < 4; t++) {
      const m = h[p * 4 + t];
      for (let x = m; x !== 0; x &= x - 1) {
        const c = 31 - Math.clz32(x & -x);
        if (c > 0 && (m & (1 << (c - 1))) !== 0) continue;
        if (!this.defPlay(p, q, t * 11 + c, s, pw, win)) return false;
      }
    }
    if (this.joker === p && !this.defPlay(p, q, JOKER_ID, s, 20, p)) return false;
    return true;
  }

  private defPlay(p: number, q: number, c: number, s: number, pw: number, win: number): boolean {
    if (q < 0 && win === 0) return false; // the bidder has won a trick
    this.take(p, c);
    const r = q < 0 ? this.safe(win) : this.after(q, -1, s, pw, win);
    this.put(p, c);
    return r;
  }

  /**
   * Survival after the player to move plays `c`. `table` is the trick so far:
   * led suit, best power and its owner; `rest` is how many play after this one.
   */
  tryCard(p: number, c: number, ledSuit: number, pw: number, win: number, rest: number, jokerSuit = 0): boolean {
    const s = ledSuit >= 0 ? ledSuit : c === JOKER_ID ? jokerSuit : (c / 11) | 0;
    const power = c === JOKER_ID ? 20 : ((c / 11) | 0) === s ? c % 11 : -1;
    const npw = power > pw ? power : pw, nwin = power > pw ? p : win;
    this.take(p, c);
    let r: boolean;
    if (rest === 0) r = nwin !== 0 && this.safe(nwin);
    else if (rest === 1) r = this.after((p + 1) % 3, -1, s, npw, nwin);
    else r = this.after((p + 1) % 3, (p + 2) % 3, s, npw, nwin);
    this.put(p, c);
    return r;
  }
}
