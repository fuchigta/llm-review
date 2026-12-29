// Claude Code の Stop hook。src/ か test/ に未コミットの変更があるとき、終了前に型チェックと lint を回す。
//
// - 失敗したら exit 2 で終了を 1 回だけ止め、stderr の内容を Claude に渡す。続けて終えるときは
//   stop_hook_active が true になるので通す（直せない失敗のときの逃げ道）
// - LLM_REVIEW_STOP_HOOK=off で無効になる
// - 前提（git・依存・Node 22 以降）が欠けていたら、理由を stderr に 1 行残して通す
// - pnpm は Claude Code から起動したシェルの PATH に無いことがあるので使わず、`node --run` で
//   package.json の scripts を呼ぶ
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TAIL_LINES = 40;
const CHECKS = [
  { name: "型チェック", args: ["--run", "compile", "--", "--noEmit"] },
  { name: "lint", args: ["--run", "lint"] },
];

function pass(reason) {
  console.error(`stop-check: ${reason}`);
  process.exit(0);
}

function run(command, args) {
  return spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
}

function readInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8")) ?? {};
  } catch {
    return pass("stdin の JSON を読めないため素通り");
  }
}

function requireChanges() {
  const git = run("git", ["status", "--porcelain", "--", "src", "test"]);
  if (git.status !== 0) {
    pass(`git status を実行できないため素通り（${git.error?.code ?? `exit ${git.status}`}）`);
  }
  if (git.stdout.trim() === "") {
    pass("src/ と test/ に未コミットの変更が無いためチェックを省略");
  }
}

function requireTools() {
  if (Number(process.versions.node.split(".")[0]) < 22) {
    pass(`node --run が無い Node ${process.versions.node} のため素通り`);
  }
  const missing = ["tsc", "eslint"].filter((bin) => !existsSync(join(ROOT, "node_modules", ".bin", bin)));
  if (missing.length > 0) {
    pass(`${missing.join("・")} が node_modules に無いため素通り（pnpm install が必要）`);
  }
}

// 止めるのは 1 回だけなので、先のチェックが落ちても残りを回してまとめて伝える。
function collectFailures() {
  const failures = [];
  for (const { name, args } of CHECKS) {
    const result = run(process.execPath, args);
    if (result.status === null) {
      pass(`${name}を最後まで実行できないため素通り（${result.error?.code ?? result.signal}）`);
    }
    if (result.status !== 0) {
      const lines = `${result.stdout}${result.stderr}`.trimEnd().split("\n");
      failures.push(`## ${name}（exit ${result.status}、末尾 ${TAIL_LINES} 行まで）\n${lines.slice(-TAIL_LINES).join("\n")}`);
    }
  }
  return failures;
}

if (process.env.LLM_REVIEW_STOP_HOOK === "off") {
  pass("LLM_REVIEW_STOP_HOOK=off のため素通り");
}
if (readInput().stop_hook_active === true) {
  pass("stop_hook_active のため素通り（止めるのは 1 回だけ）");
}
requireChanges();
requireTools();

const failures = collectFailures();
if (failures.length === 0) {
  pass("型チェックと lint が通過");
}
// stdout が空で stderr に "No such file" などが含まれると、Claude Code は hook 自体の欠落とみなして
// exit 2 でも止めない。チェックの出力にその文字列が混ざっても止まるよう、stdout にも 1 行出す。
console.log("stop-check: blocked");
console.error(`終了前チェックが失敗しました。

${failures.join("\n\n")}

直してから終えること。範囲外・既存の失敗で直せない場合は、その旨を述べてもう一度終えれば通る（stop_hook_active）。`);
process.exitCode = 2;
