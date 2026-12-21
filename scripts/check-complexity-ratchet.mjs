// cccc の閾値（cccc.toml）の下げ忘れを検出する。
//
// cccc.toml の閾値は「関数単位の実測最大値 +2」に置くラチェット。閾値超過は cccc 自身が
// 落とすが、改善で実測が下がっても閾値はそのまま残る。このスクリプトは cccc の JSON 出力
// （summary の関数単位の max）を読み、閾値が実測 +2 を超えていたら失敗する。
// 実測が上がって余裕が +2 未満になった場合は失敗しない（閾値を超えたかは cccc が見る）。
//
// 使い方: cccc . > cccc.json && node scripts/check-complexity-ratchet.mjs cccc.json
import { readFileSync } from "node:fs";

const MARGIN = 2;
const METRICS = ["cognitive", "cyclomatic"];

const [reportPath] = process.argv.slice(2);
if (!reportPath) {
  console.error("usage: node scripts/check-complexity-ratchet.mjs <cccc.json>");
  process.exit(2);
}

const config = readFileSync("cccc.toml", "utf8");
const summary = JSON.parse(readFileSync(reportPath, "utf8")).summary;

let failed = false;
for (const metric of METRICS) {
  const match = config.match(new RegExp(`^max-${metric}\\s*=\\s*(\\d+)`, "m"));
  if (!match) {
    console.error(`max-${metric} is not set in cccc.toml`);
    process.exit(2);
  }
  const threshold = Number(match[1]);
  const expected = summary[metric].max + MARGIN;
  console.log(
    `${metric}: measured max ${summary[metric].max}, threshold ${threshold} (expected <= ${expected})`
  );
  if (threshold > expected) {
    console.error(
      `max-${metric} = ${threshold} is stale. Lower it to ${expected} in cccc.toml.`
    );
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
