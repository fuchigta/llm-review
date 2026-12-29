# AGENTS.md

VS Code 拡張と CLI です。閾値・上限・除外の現状値と根拠は各設定ファイルとワークフローのコメントが正で、ここには要点だけを書きます。

## テスト

- 変更後は `pnpm vitest run --since-last-run` で影響するテストだけを回す（Vitest 5.1 の実験的機能。Git の ref と比べるなら `pnpm vitest run --changed <ref>`）。フラグの前に `--` を挟まない。pnpm は `--` をそのまま渡し、vitest はその後ろのフラグを黙って無視して全件を回す。
- 終える前に `pnpm test` で全件を 1 回回す。pretest で compile（`tsc -p ./`）と lint（`eslint --max-warnings 0 src test`）も走る。eslint.config.mjs の規則はすべて warn なので、警告 1 件でも落ちるのは `--max-warnings 0` による。
- Claude Code の Stop hook（.claude/hooks/stop-check.mjs、試行中）が、src/ か test/ に未コミットの変更があるときだけ、終了前に型チェック（出力なし）と lint を回す。テストは回さず、コミット済みの変更も見ないので、上の `pnpm test` は別に必要。
- hook が止めるのは 1 回だけ。範囲外・既存の失敗で直せないときは、その旨を述べてもう一度終えれば通る。`LLM_REVIEW_STOP_HOOK=off` で無効になる。
- テストは test/ に置く（理由は vitest.config.mts）。VS Code 上のテストは `pnpm test:vscode` で別に回す。
- core.ts が読む環境変数を増やしたら、test/core.test.ts の beforeEach で未設定にする一覧にも足す。HTTPS_PROXY などがある手元ではミューテーションの結果が CI とずれるため。

## CI の分担

- Check（check.yml）は complexity（cccc と閾値の下げ忘れ検出）と compile（`pnpm run compile` → `pnpm run lint`）。テストは mutation.yml の Stryker の初回実行が兼ねる。
- release.yml は PR でも `pnpm run package` まで通す。

## 品質ゲート

いずれも実測値に合わせたラチェットで、改善して実測が下がったら閾値・上限も下げる。複雑度とミューテーションは下げ忘れを CI が落とす。重複（jscpd）の threshold は実測 0% に余裕を足した固定の歯止め（理由は jscpd.yml）で、下げ忘れ検出の対象にしていない。

- 複雑度: cccc（cccc.toml）。関数単位の実測最大値 +2 を閾値にしている。テストファイルは対象外。閾値が実測最大値 +2 を超えると `scripts/check-complexity-ratchet.mjs` が落ちる（手元では `cccc . > cccc.json && node scripts/check-complexity-ratchet.mjs cccc.json`）。
- 重複: jscpd（jscpd.yml・.jscpd.json）。行の重複率が threshold を超えたときだけ落ちる。手元では `pnpm dlx jscpd@5.4.3 .` のように .jscpd.json をそのまま使い、CLI の `--ignore` は渡さない（設定の ignore を置き換えて数値がずれる）。
- ミューテーション: `pnpm test:mutation`（stryker.config.mjs、対象は src/config.ts と src/core.ts）の後に `node scripts/check-mutation.mjs` が見逃しを上限 `MAX_UNDETECTED` と比べ、上回っても下回っても落ちる（上限 = 実測を保つ）。等価ミュータントは上限を上げず `// Stryker disable` で除外する。今の上限 1 は、同じ行の殺せるミュータントと分けて除外できない等価 1 件で、例外扱い。
- 依存の engines: `pnpm audit engines`（audit.yml）。`pnpm audit deprecations` は意図的にゲートにしていない（理由は audit.yml）。

## 運用

- pnpm の版は package.json の `packageManager` が正で、ワークフローは version を書かずにこれを読む。`pnpm audit engines` は pnpm 12.24.0 で入ったので 12.24.0 以降に保つ。
- package.json の `prepare` は pnpm を呼ばず tsc を直接呼ぶ。npm の git install（`npm install github:...`）で pnpm の無い環境でも動かすため。
- `package` は `vsce package --no-dependencies`。`--dependencies` は内部で `npm list` を呼び、pnpm の node_modules で落ちる。
- master への push で release.yml が package.json の version をタグにした GitHub Release を作る。version を上げずに push すると、既存リリースの .vsix が差し替わる。
- Dependabot（.github/dependabot.yml）は github-actions だけ。npm の依存更新はリポジトリ設定の security updates から来る。
- コミットは Conventional Commits 形式で要約を日本語にする慣習（Dependabot の `chore(deps):` / `build(deps):` は英語）。フックや CI での強制は無い。
