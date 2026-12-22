# ADR-038: Company-centred pages, and beta against the FTSE All-Share

**Status:** Accepted
**Note:** the index is replaced by a tracker fund, ADR-054
**Date:** 2026-12-22
**Feature:** ui-redesign
**Author:** 10x-Team (Architect + Staff Engineer)
**Spec:** .10x/specs/2026-12-22-ui-redesign-design.md

## Context
The app grew around a filings feed split into trusts and companies, with prices, factors and statements added later.
The user wants companies at the centre, less on screen at once, a shortlist, a five-year chart, and betas.

## Decision
- Three sections: Companies, Filings, Indices. Trusts are one group among the sectors. The new pages replace the old in
  one release, still in plain HTML, CSS and JavaScript. Old `?trust=` links keep working.
- FTSE All-Share (`FTAS.INDX`, EODHD) is the only index, stored in `price_closes` beside the share prices and left out of
  the check for missing share-price days, like exchange rates.
- Beta: 104 weekly returns, split-adjusted, price only, at least 52 weeks. Adjusted beta = 0.67 x beta + 0.33.
- Betas, returns and group averages are worked out after each price update and held in memory with the factor table.
- Factors cover operating companies only.
- Stars are a `starred` column on `watchlist_companies`, saved with the list.
- The index feed ships first, alone, because EODHD's coverage of it under the user's plan is unconfirmed.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Three FTSE indices | Large and mid caps against their own index | Three betas to read; FTSE 250 code unconfirmed | User chose the All-Share only |
| Index-tracking ETF as the benchmark | On the London list already | Fees and dividends distort it | Only if the index isn't available, and with the user's agreement |
| Daily returns | More data points | Thinly traded shares lag the index, so beta reads low | Many small companies on the list |
| Store betas in a table | History | Schema, stale rows | Inputs are in Postgres already |
| A frontend framework | Structure for more pages | Build step, full rewrite | The pages don't need one |
| Move over page by page | Smaller releases | Two navigation models at once | Worse to use than either |

## Consequences
### Positive
- One place per company; trusts and companies share every page.
### Negative
- Financials momentum ranks change as 24 trusts leave the group.
- The frontend tests are largely rewritten.
- Group averages use today's watchlist, so they leave out companies since removed and read a little high.
### Risks
- EODHD may not serve the index on this plan: step 1 finds out before anything is built on it.
- Beta explains little for some shares (Tesco 10%): the page shows how much, and warns below 20%.
