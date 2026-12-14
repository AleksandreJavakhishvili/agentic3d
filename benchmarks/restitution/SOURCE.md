# Sliotar restitution measurements

Ian Kiernan (Dublin City University), 2025. [Dataset for High-Speed Impact Characterisation of the GAA Smart Sliotar: Understanding Coefficient of Restitution at high speeds](https://doi.org/10.5281/zenodo.17192316). Zenodo, 24 September 2025. The source and derived measurements are available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Reproduce

Run from this directory with Python 3 and openpyxl 3.1.5. The download is optional if you already have the original `High Speed CoR Data.xlsx`. Pass its local path to the script.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
curl -fL 'https://zenodo.org/api/records/17192316/files/High%20Speed%20CoR%20Data.xlsx/content' -o "$AGENTIC3D_HOME/sliotar.xlsx"
python3 derive.py "$AGENTIC3D_HOME/sliotar.xlsx"
```

The script verifies SHA-256 `21c594780dc035bb872742ea61ff9bf46e4c1fc86576c8bbf82381a2c739dd0b` before reading the workbook and writes `measured.json` beside the script.

## Modifications

From the `High Speed CoR Data` sheet, retain 219 rows with `Type` equal to `Full` and exclude 45 `Core` rows. Group by `Ball No.` and nominal `Speed` category (5, 10, 15, 20 or 25 m/s). Each ID combines the ball and zero-padded category, e.g. `401_1-05mps`. Sort each split by ball and then numeric category.

For each group, average the measured `Impact Speed (m/s)` and multiply by 1,000 for `speedMmS`. Average `COR` for `restitution`. Round both results to six decimal places. Use every available measurement in each group. Of 45 groups, 41 have five measurements, three have four and one has two.

| Split | Ball IDs | Rows | Groups |
| --- | --- | ---: | ---: |
| fit | 401_1, 402_1, 404_1, 405_1, 407_1, 408_1 | 145 | 30 |
| holdout | 403_1, 406_1, 409_1 | 74 | 15 |

## Compare with the engine

Run from `studio/` after installing dependencies. The [experiment](https://doras.dcu.ie/33542/) reports normal impacts of hurling balls against a steel plate. This benchmark treats the reported impact speed as normal speed. It keeps the leather cover intact and uses equal weight per ball and speed group. The split is by ball, so no fitting ball contributes a holdout observation.

```sh
npm run -s x calibrate_restitution - <benchmarks/restitution/measured.json
node --import tsx --test tests/restitution-curve.test.ts
```

| Held-out metric across 15 groups | Constant | Linear |
| --- | ---: | ---: |
| RMS coefficient error | 0.08736 | 0.05235 |
| Maximum absolute coefficient error | 0.18792 | 0.10687 |
| RMS error in implied rebound speed (mm/s) | 1186.65 | 689.69 |

The group-level speed error multiplies the coefficient residual by the group's mean impact speed. This estimates the error in rebound speed from the published coefficients. The workbook does not provide individual outgoing velocities for this comparison. All 15 group speeds lie inside the training range. The tests also refit nine times, holding out one ball at a time. Each ball's RMS coefficient error fell with the linear model, with remaining errors from 0.023 to 0.085. These comparisons describe this sample only. The curve does not model contact duration, deformation, angular response, friction or variation between ball constructions.
