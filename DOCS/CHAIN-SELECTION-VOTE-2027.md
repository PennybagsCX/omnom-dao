# Chain Selection Vote — January 2027

**Status: LIVE** — opened **2027-01-01 22:28 ET** (2027-01-02 03:28 UTC), closes **2027-01-15 22:30 ET** (2027-01-16 03:30 UTC).

- **Ballot:** `efc6138fed75ee1b9d4212a4be6eff5a` — [dao.omnom.dog/proposals/efc6138fed75ee1b9d4212a4be6eff5a](https://dao.omnom.dog/proposals/efc6138fed75ee1b9d4212a4be6eff5a)
- **Vote page:** [dao.omnom.dog/vote](https://dao.omnom.dog/vote)
- **Type:** `CHAIN_SELECTION` (multi-option ballot, one choice per ballot)
- **Question:** Which chain should $OMNOM relaunch on?

## The ballot (four options, in ballot order)

| # | Value | Short label | Ballot label |
|---|---|---|---|
| 1 | `dogeos` | DogeOS, launching soon | DogeOS, launching imminently: vote to relaunch on DogeOS |
| 2 | `ethereum` | Ethereum mainnet | Ethereum mainnet |
| 3 | `robinhood` | Robinhood Chain | Robinhood Chain |
| 4 | `base` | Base | Base |

DogeOS is **not live yet** — a vote for DogeOS means the relaunch waits for DogeOS mainnet (Chikyu testnet, chain ID 6281971, is the only thing running). The other three are live chains today.

## Rules (fixed before the vote opened)

- **Eligibility:** one ballot per ever-held wallet, quadratic voting power `floor(sqrt(balance))` from the pinned ever-held snapshot (25,686 wallets). Same snapshot basis as the Foundational Governance Election.
- **Quorum:** 5% of quadratic power — the global default quorum ratified in the Wave 1 Referendum (2026-11).
- **Winner:** the option with the most quadratic voting power at close.
- **Consensus fallback (disclosed in advance):** if quorum is not reached, the most-voted option is adopted as the community's working consensus only when it holds **≥ 51 % of the voting power cast** AND **≥ 25 unique wallets** voted. The adopting address declares intent for 24 hours, then the outcome is recorded as consensus-fallback.
- A wallet may change its ballot while the vote is live.

## Where the numbers live

- Live tally, turnout and holder-class breakdown: the vote page, or `GET https://dao.omnom.dog/api/v1/proposals/efc6138fed75ee1b9d4212a4be6eff5a` (`votingStartsAt`, `votingEndsAt`, `quorumRequired`, `quorumAchieved`).
- Final outcome after the close: `/results` (the finalize sweep runs every 30 minutes).
- Admin actions (pause / resume / stop / extend) are audited in the public audit log.

## Notes

- Copy and option labels are single-sourced in `src/lib/chain-ballot.ts` — never duplicate them.
- The campaign copy is in progress; see the vault project notes.
