# Quality standard

Every Oculith app is built to the same twelve rules. This page says what checks
each one in this repository. A rule nobody checks gets forgotten.

| # | Rule | What checks it here |
|---|---|---|
| 1 | **Numbers people cut, order or bid from are tested against known answers.** The answer is worked out another way first. Every wrong number found becomes a new test. | Measured lengths and areas with their sums beside them (`measured-known-answers.test.mjs` and `accuracy-oracle.test.mjs`), the other measurement, scale and area tests in `open-pdf-studio/js/annotations/` and the geometry tests in `open-pdf-geos/`. |
| 2 | **Some things must always be true.** | The tests that build random shapes and compare two ways of working out the same answer, in `open-pdf-studio/js/` and `open-pdf-geos/`. |
| 3 | **The app says when it isn't sure.** It marks the doubt. Only a certain error may stop a save or an export. | The tests of areas that are flagged for another look, in `open-pdf-studio/js/annotations/`. |
| 4 | **Nobody loses work.** A crash, a full disk or a file changed by someone else must not cost a markup. | The crash recovery tests in `open-pdf-studio/js/core/` and the save tests in `open-pdf-studio/js/pdf/`. |
| 5 | **Private stays private.** Drawings, names and passwords stay out of code, tests and problem reports. | A secret scan and a refusal of drawing and spreadsheet files, in the Quality workflow. |
| 6 | **Every failure leaves a record** that is enough to fix it: what broke, where, and which version. It stays on the computer. | The problem log tests in `open-pdf-studio/js/core/`. |
| 7 | **Nothing merges on a red check.** A failing test is fixed, never skipped. | GitHub branch protection. |
| 8 | **A new version goes to a few people first** and can be pulled back without building a new one. | [Staged releases](RELEASING.md) and their tests. |
| 9 | **Each release is opened on the real thing** first, with a large drawing. It has to stay fast there. | The [release steps](RELEASING.md) and [the measured times](PERFORMANCE.md). |
| 10 | **One code style per language.** Files have a size limit of 2,000 lines. | Biome with `biome.json`, and `scripts/quality/check_repo.py`. An older file past the limit has a cap in `scripts/quality/quality.json`. Lower it when the file shrinks. |
| 11 | **Comments say why, and documents are true.** Comments are short and in English. Each subject has one document, and a change updates it in the same pull request. | A dead link check, and a count of the comments still in Dutch that may only fall. Review covers the wording. |
| 12 | **Outside packages are checked** for licence and known security holes before they come in, and every week after. | `cargo deny` with `deny.toml`, `npm audit`, and the licence check in `scripts/quality/check_repo.py`. |

An exception needs the maintainer's yes, a reason and an end date, written next
to it. The checks turn red once that date has passed.

## Run the checks

```bash
python3 scripts/quality/check_repo.py
npx @biomejs/biome@2.6.12 lint --error-on-warnings .
cargo deny --locked check
npm --prefix open-pdf-studio audit
gitleaks dir -c scripts/quality/gitleaks.toml .
```
