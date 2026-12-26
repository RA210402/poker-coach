// Editable bot styles and the preflop chart. Strength values are 0..1 (1 = best possible hand).
//
// width        multiplies the chart's opening and calling ranges before the flop
// raiseShare   share of the hands they play first-in that they raise (the rest they just call)
// limp         chance of just calling instead of folding a hand slightly too weak to play
// aggression   multiplies the 3-bet range
// valueBar     strength needed to bet after the flop
// bluff        chance of betting a weak hand after the flop
// callBase/callSlope  strength needed to call a bet = callBase + callSlope × price
// raiseBar     strength needed to raise a bet
// semibluff    extra raise chance with a big draw (8+ outs)
// openSize     first raise before the flop, in big blinds (+1 per limper)
// betFrac      usual bet size after the flop, as a share of the pot
export const STYLES = {
  tight: {
    label: 'Tight', blurb: 'Plays few hands. Bets mean strength.',
    width: 0.7, limp: 0, aggression: 0.8, valueBar: 0.78, bluff: 0.04,
    callBase: 0.55, callSlope: 0.7, raiseBar: 0.92, semibluff: 0.1, openSize: 2.5, betFrac: 0.6,
  },
  loose: {
    label: 'Loose', blurb: 'Plays lots of hands and calls too much.',
    width: 1.7, raiseShare: 0.6, limp: 0.5, aggression: 0.9, valueBar: 0.7, bluff: 0.08,
    callBase: 0.3, callSlope: 0.6, raiseBar: 0.9, semibluff: 0.1, openSize: 2.5, betFrac: 0.5,
  },
  aggressive: {
    label: 'Aggressive', blurb: 'Bets and raises often, bluffs a lot.',
    width: 1.3, limp: 0, aggression: 2.0, valueBar: 0.6, bluff: 0.3,
    callBase: 0.45, callSlope: 0.7, raiseBar: 0.8, semibluff: 0.45, openSize: 3, betFrac: 0.75,
  },
  passive: {
    label: 'Passive', blurb: 'Calls a lot, rarely bets. A bet from them is strong.',
    width: 1.2, raiseShare: 0.35, limp: 0.7, aggression: 0.4, valueBar: 0.86, bluff: 0.02,
    callBase: 0.38, callSlope: 0.7, raiseBar: 0.96, semibluff: 0.02, openSize: 2.2, betFrac: 0.4,
  },
  balanced: {
    label: 'Balanced', blurb: 'Close to sound strategy. Mixes value bets and bluffs.',
    width: 1, limp: 0, aggression: 1.1, valueBar: 0.7, bluff: 0.14,
    callBase: 0.47, callSlope: 0.8, raiseBar: 0.86, semibluff: 0.25, openSize: 2.5, betFrac: 0.62,
  },
};

// Share of all starting hands to play, by the standard of a solid 6-player cash game.
export const CHART = {
  open: { UTG: 0.15, HJ: 0.19, CO: 0.27, BTN: 0.45, SB: 0.38, BB: 0.12 },
  threeBet: 0.05, // re-raise the top 5% against one raise
  flat: 0.08, // call with the next 8%
  bbDefendExtra: 0.2, // the big blind already has chips in, so defends wider
  realisation: { inPosition: 0.9, outOfPosition: 0.75 }, // share of equity you keep when play continues
};
