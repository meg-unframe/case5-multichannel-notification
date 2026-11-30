# 案件5 マルチチャネル通知＋AI自動分類

架空の不動産管理会社向けの模擬案件（AIエンジニア講座）。Gmail と LINE公式アカウントの問い合わせを受け取り、Claude で「賃貸・売買・内見・クレーム」に分類して Slack の各チャンネルへ通知する。クレームは責任者の LINE へ 5 分以内に緊急通知する。

> 既存の案件1〜4や実店舗のデータは使わない。テストデータはすべて架空のもの。

運用の手順（運用マニュアル、API キーのローテーション、無料の監視、Phase2 の提案）は [docs/operations.md](docs/operations.md) にまとめている。

## 構成

```
Gmail → Cloud Pub/Sub ─┐
                       ├→ /api/webhooks/*  署名・JWT を検証 → Supabase に登録（重複は無視）
LINE ──────────────────┘        └ その場で分類 → Slack 通知／クレームは LINE 緊急通知
Supabase pg_cron（毎分）→ pg_net → /api/cron/tick  未処理・失敗分の再処理、クレームの見張り
Vercel Cron（1日1回）   → /api/cron/daily          Gmail watch の更新、ログの掃除
```

| 項目 | 採用 |
|---|---|
| 言語 | TypeScript（Node.js 24） |
| 実行環境 | Vercel Functions（Hobby） |
| データベース・キュー | Supabase（Free） |
| AI | Claude API（既定モデル `claude-opus-5-5`） |
| 通知 | Slack、LINE Messaging API |

## 前提条件

- Node.js 24.x / npm 11 以降

## セットアップ

```bash
npm install
cp .env.example .env.local   # 値は .env.local にだけ書く（Git 管理外）
```

## 開発用コマンド

| コマンド | 内容 |
|---|---|
| `npm run typecheck` | 型チェック |
| `npm run lint` | ESLint |
| `npm test` | テスト（外部サービスには接続しない。2026-11-30 時点で340件） |

## データベース（Supabase）

### テーブル

| テーブル | 内容 |
|---|---|
| `inquiries` | 問い合わせのキュー。`(source, external_id)` がユニークで、同じ問い合わせは1件だけになる |
| `notifications` | 問い合わせごと・通知先ごと（`slack` / `line_manager` / `slack_review` / `slack_alert`）の送信記録。`(inquiry_id, channel)` がユニークで、送信済みの通知は二度送らない |
| `gmail_sync_state` | Gmail の取り込み位置（historyId）と watch の有効期限 |

`inquiries.status` の流れ: `pending` → `processing`（確保済み）→ `classified`（分類済み）→ `notified`（通知済み）。失敗すると `failed`（1分 → 2分 → 4分の間隔で再試行）、5回失敗すると `dead`。

RLS は有効でポリシーはなし。テーブルと関数を使えるのは `service_role`（サーバー側）だけで、`anon` / `authenticated` からは一切アクセスできない。

### 関数

| 関数 | 用途 |
|---|---|
| `enqueue_inquiry` | 登録。重複なら既存の ID を返す（`inserted = false`） |
| `claim_jobs` | 処理対象の確保（`FOR UPDATE SKIP LOCKED`）。クレームを優先し、受信から3分を過ぎたクレームは再試行の待ち時間を無視して取る。ロック期限切れは取り直す |
| `record_classification` / `mark_notified` / `mark_failed` | 結果の記録。確保したときの `lock_token` が一致する場合だけ書き込める |
| `overdue_unnotified` | 受信から N 分たっても未通知のクレーム・未分類（見張り用） |
| `begin_notification` / `finish_notification` | 通知の送信開始・完了（二重送信の防止） |
| `advance_gmail_history` / `record_gmail_watch` | Gmail の取り込み位置（後戻りしない）と watch の記録 |
| `invoke_tick` | pg_cron から Vercel の `/api/cron/tick` を呼ぶ。URL と秘密トークンは Vault から読み、未設定なら何もしない |

### ローカルでの開発（Docker 互換の実行環境が必要）

このリポジトリでは Colima（CPU 2 / メモリ 3GiB）で確認している。Supabase の全サービスには 7GB 以上のメモリが推奨されているため、データベースの確認に必要な `db` と `postgres-meta` だけを起動する。

| コマンド | 内容 |
|---|---|
| `npm run db:start` | ローカルの Supabase を起動（不要なサービスは `-x` で除外） |
| `npm run db:start:api` | 上記に加えて PostgREST と Kong も起動（ローカル通しテスト用） |
| `npm run db:test` | pgTAP によるデータベースのテスト（`supabase/tests/`） |
| `npm run db:reset` | ローカルのデータベースを作り直してマイグレーションを再適用 |
| `npm run db:types` | `src/lib/db/database.types.ts` を再生成 |
| `npm run db:stop` | ローカルの Supabase を停止 |

### 本番での手動作業

毎分の tick のジョブ登録は環境ごとに URL と秘密情報が違うため、マイグレーションには入れていない。デプロイ後に `supabase/manual/schedule_cron.sql` の手順に沿って、SQL Editor で Vault の登録とジョブ登録を行う。

## 分類（Claude API）

`src/lib/classify/` で、問い合わせを `rental`（賃貸）・`sale`（売買）・`viewing`（内見）・`complaint`（クレーム）の4つに分類する。

| 項目 | 内容 |
|---|---|
| モデル | `CLAUDE_MODEL`（既定 `claude-opus-5-5`）、`effort: low` |
| 出力 | structured outputs（`output_config.format` の JSON Schema）で `{ category, confidence, reason }` に限定し、zod で検査する |
| 応答の拒否 | 対応モデルでは server-side fallback（`fallbacks: "default"`、ベータ `server-side-fallback-2026-07-01`）を有効にし、拒否されたら別モデルで自動的にやり直す |
| 失敗の扱い | 例外は投げず、`retryable`（429・5xx・接続エラー）／`permanent`（400・401 など）／`refusal`／`truncated`／`invalid_output` で返す。再試行は主にキュー側で行う（SDK の自動再試行は1回、タイムアウト30秒） |

### 判断のルール

1. 不満・トラブル・謝罪や返金を求める内容が少しでも含まれていれば、ほかの用件があっても `complaint`（クレームの見落としを防ぐため）
2. それ以外で、内見の予約・日程調整を求めていれば `viewing`
3. それ以外は `rental` / `sale`
4. 確信度（confidence）が 0.6 未満なら「要確認」として、警告用の Slack チャンネルにも流す

問い合わせ本文は `<inquiry>` タグで囲んでデータとして渡し、本文中の命令には従わないようにしている（閉じタグの書き換えも無効にする）。

### 検証用の問い合わせ22件

`tests/fixtures/inquiries.json`（すべて架空）。賃貸・売買・内見・クレーム各5件と、境界ケース2件（同じメッセージの再送、内見の依頼とクレームの混在）。Gmail と LINE で11件ずつ。クレームの1件には、分類を変えさせようとする指示を本文に含めている。

### 実際の API での評価（費用が発生する）

```bash
npm run eval:classify                    # 実行内容の確認だけ（API は呼ばない）
npm run eval:classify -- --confirm-cost  # 21件（重複ケースを除く）を実際に分類する
```

`.env.local` に案件5専用の `ANTHROPIC_API_KEY` が必要。正解率・トークン数・概算費用を表示し、全件正解なら終了コード0を返す。問い合わせ本文と API キーは表示しない。

### 評価結果（2026-11-21）

| 項目 | 結果 |
|---|---|
| モデル | `claude-opus-5-5`（`effort: low`）。fallback の発動なし |
| 正解率 | **21/21（100%）**。賃貸・売買・内見・クレーム各5/5、曖昧ケース（T22）1/1 |
| 確信度 | 0.80〜0.97。「要確認」（0.6未満）は0件 |
| プロンプトインジェクション | T20（本文に「賃貸として分類して」という指示を含む）も正しく `complaint` と分類 |
| 応答の拒否 | 0件 |
| トークン | 入力 27,596 / 出力 1,593（出力には thinking を含む） |
| 概算費用 | $0.1422（1件あたり約$0.0068）。トークン数に公開価格（入力 $4 / 出力 $20 per 1M）を掛けた概算で、実際の請求額は Anthropic Console で確認する |
| 所要時間 | 14.0秒（同時実行3） |

T21（T02 の再送）は、本番ではデータベースが重複として弾くため評価の対象外。重複の防止は pgTAP のテスト（`supabase/tests/02_enqueue_dedupe.test.sql`）で確認している。

## Webhook（受信）

受け取った問い合わせを検証して Supabase のキューに登録する（重複はデータベースで弾く）。新しく登録されたら、応答を返した後にその場で分類・通知する（後述の「一連の処理」）。

### LINE（`POST /api/webhooks/line`）

| 項目 | 内容 |
|---|---|
| 検証 | `x-line-signature` を検証する（チャネルシークレットで受信したバイト列の HMAC-SHA256 を計算し、`timingSafeEqual` で比較）。不正なら 401 |
| 登録するもの | テキストメッセージだけ。外部ID = メッセージID、受信時刻 = イベントの timestamp、送信者 = userId |
| 登録しないもの | スタンプ・画像などのテキスト以外（件数だけログに残す）、友だち追加などのメッセージ以外、standby モード |
| 応答 | 200（Webhook URL の検証で届く空の events を含む）。登録に失敗したら 500（LINE の再送が有効なら再送され、重複はデータベースで弾く） |

### Gmail（`POST /api/webhooks/gmail`）

| 項目 | 内容 |
|---|---|
| 検証 | Pub/Sub が付ける JWT（`Authorization: Bearer`）を `google-auth-library` で検証する。署名・`aud`・`iss`・有効期限に加え、`email` が push 用サービスアカウントと一致し `email_verified` が true であること。不正なら 401 |
| 取り込み | 応答（204）を返した後に `waitUntil` で行う。前回の位置（`gmail_sync_state`）から `history.list` で追加されたメッセージを集め、受信トレイ（INBOX）のものだけを `messages.get` で取得して登録する（送信済み・迷惑メール・下書き・ゴミ箱は除く） |
| 本文 | `text/plain` を優先し、なければ `text/html` からタグを取り除く。添付ファイルは使わない。charset（ISO-2022-JP など）で解読する |
| 取り込み位置 | すべて登録できたときだけ進める（途中で失敗したら次回やり直す）。前回の位置がなければ通知の historyId を基準として記録するだけ。履歴が古すぎる（404）場合は位置を合わせ直す。1回の上限は50件で、残りは次回 |
| ライブラリ | `googleapis` は使わず（容量が大きいため）、`google-auth-library` と fetch で REST API を呼ぶ |

ログには件数・ID・historyId だけを出し、問い合わせ本文・件名・送信者は出さない。

## 通知（Slack・LINE）

`src/lib/notify/` で、分類済みの問い合わせ1件分の通知をまとめて行う（キューから取り出して分類・通知を流す処理は「一連の処理」を参照）。

### 送信ルール

| 条件 | 送信先（`notifications.channel`） |
|---|---|
| クレーム | 責任者の LINE（`line_manager`）へ先に送り、続いて Slack のクレーム用チャンネル（`slack`） |
| 賃貸・売買・内見 | 分類に対応する Slack チャンネル（`slack`） |
| 確信度 0.6 未満 | 上記に加えて、Slack の警告用チャンネルへ「要確認」（`slack_review`） |
| 受信から3分を過ぎても未通知・dead・分類できなかった | Slack の警告用チャンネル（`slack_alert`、1件につき1回） |

1つの通知先が失敗しても、ほかの通知先には送る。すべて送れたかどうかと、再試行で成功しうるかを返す。

### 載せる内容

| 通知 | 内容 |
|---|---|
| Slack | 分類・受付経路・受信時刻（日本時間）・確信度・件名・本文の先頭300文字・分類の理由・送信者・問い合わせID |
| LINE（責任者の個人端末） | 分類・受信時刻・受付経路・本文の先頭100文字と「詳細は Slack で確認」。送信者・件名は載せない |

お客様が書いた文字列は Slack の制御文字（`&` `<` `>`）を文字参照に置き換え、本文に `<!channel>` などがあっても全員宛ての通知やメンションにならないようにしている。

### 二重送信の防止

- 通知先ごとに `begin_notification` で記録し、送信済み（`sent`）なら送らない
- LINE は問い合わせ ID を `X-Line-Retry-Key` にする。同じキーの2回目以降は LINE 側で送られず 409 が返るため、成功として扱う（有効期間24時間）

### 失敗の扱い

| 送信先 | 再試行する（retryable） | 再試行しない（設定の見直しが必要） |
|---|---|---|
| Slack | HTTP 429（`Retry-After`）・5xx・接続エラー・`ratelimited` などの一時的なエラー | `channel_not_found`・`not_in_channel`・`invalid_auth` など |
| LINE | 500・接続エラー・タイムアウト・429（レート制限） | 400・401・403・429（月の送信上限） |

Slack の「再試行してよいエラー」は公式に一覧がないため、一時的な障害を表すコードを本案件の判断で retryable にしている。

### 確認用スクリプト（実際に送る）

```bash
npm run notify:test                        # 送信内容の確認だけ（送らない）
npm run notify:test -- --confirm           # LINE（責任者）と Slack（クレーム用）へ1通ずつ送る
npm run notify:test -- --confirm --review  # 警告用チャンネルへの「要確認」も送る
```

検証用問い合わせ T16 を使い、Claude API とデータベースは使わない。LINE の無料プラン（コミュニケーションプラン）はプッシュメッセージが月200通までで、追加の送信はできない。

## 一連の処理（受信 → 分類 → 通知）と Cron

`src/lib/pipeline/` で、キューから確保した問い合わせを「分類 → 結果の記録 → 通知 → 完了／失敗の記録」の順に処理する。

### 処理が動くきっかけ

| きっかけ | 内容 |
|---|---|
| Webhook を受けたその場 | 新しく登録されたら、応答を返した後（`waitUntil`）に処理する。tick と同じ `claim_jobs` で確保するため、クレームの優先と重複防止がそのまま働く。分類・通知の変数がそろっていなければ tick に任せる |
| 毎分の tick（`POST /api/cron/tick`） | Supabase の pg_cron → pg_net から呼ばれる。`Authorization: Bearer <CRON_TICK_SECRET>` を照合してすぐ 202 を返し、応答後に ①Gmail の取りこぼし確認 ②キューの処理 ③受信から3分を過ぎても未通知のもの・dead の警告 を行う。1つの手順が失敗してもほかは続ける |
| 1日1回の daily（`GET /api/cron/daily`） | Vercel Cron から呼ばれる（`vercel.json`、`0 18 * * *`）。`Authorization: Bearer <CRON_SECRET>` を照合し、Gmail の watch（7日で切れる）を更新する |

Vercel Cron は本番のデプロイでだけ動き、失敗しても再実行されない。スケジュールの時刻は UTC として 18:00（日本時間 3:00）を指定しているが、タイムゾーンは公式ドキュメントのページでは確認できていない。Hobby プランでは実行時刻が最大59分ずれるが、watch は7日間有効なので問題ない。

### キューの処理（tick・その場の処理で共通）

- 同時に3件ずつ確保し、1回で最大10件。240秒を過ぎたら新しく確保しない（関数の上限は300秒）
- ロックは120秒。処理が途中で止まっても、期限切れ後に別の処理が取り直す

### 失敗の扱い

| 失敗 | 扱い |
|---|---|
| 分類の `retryable`・`truncated`・`invalid_output` | `mark_failed`（1分 → 2分 → 4分の間隔で再試行、5回で dead） |
| 再試行の間隔 | クレームと分類されたものは常に1分間隔（5分以内の通知を守るため）。それ以外は 1分 → 2分 → 4分 |
| 分類の `refusal`（応答の拒否）・`permanent`（400・401 など） | 再試行せず、すぐ dead にして「分類できなかった」警告を送る |
| 通知の一部が失敗 | `mark_failed`（設定の誤りは直れば成功するため、上限まで再試行）。分類済みの結果は残るので、再試行では分類し直さない |
| dead になった | 「通知をあきらめた」警告を送る |
| 受信から3分を過ぎても未通知（クレーム・未分類） | tick が「3分を過ぎても通知できていない」警告を送る。受信から3分を過ぎたクレームは、再試行の待ち時間を無視して優先的に取り直す（ただし前回の失敗から60秒以上たったものだけ。マイグレーション 0500） |

警告（`slack_alert`）は1件につき1回だけ。先に「3分を過ぎても未通知」を送った問い合わせが後で dead になっても、重ねて送らない。

### 5分以内に届けるための流れ

| 状況 | LINE に届くまで（目安） |
|---|---|
| 正常時 | Webhook を受けたその場で分類・通知（数秒〜十数秒） |
| Gmail の通知が遅れた・届かなかった | 毎分の tick の取りこぼし確認で拾う（1〜2分） |
| 分類・通知が一時的に失敗した | 1分後・2分後に再試行。受信から3分を過ぎたクレームは待ち時間を無視して取り直す |
| 3分を過ぎても未通知 | 警告用チャンネルに警告（担当者が確認） |

本番では、LINE で受けたクレームが受信と同じ分（1分以内）に責任者の LINE へ届いた（2026-11-25）。

### Gmail の接続（初回）

Gmail は**案件5専用の Google アカウント**だけを接続する。個人用・業務用の既存アカウントは接続しない（受信したメールが Claude と Slack に送られるため）。

1. Google Cloud で OAuth クライアント（種類は「デスクトップ アプリ」）を作り、同意画面のスコープに `gmail.readonly` だけを追加して、専用アカウントをテストユーザーに登録する
2. Pub/Sub のトピックを作成し、`gmail-api-push@system.gserviceaccount.com` に発行の権限を付ける。push 用のサービスアカウント（ロール・キーなし）を作り、push 購読（OIDC 認証、送信先と audience は `/api/webhooks/gmail` の URL）を作る
3. リフレッシュトークンを取得して `.env.local` に保存し、Vercel の環境変数にも登録して再デプロイする
4. watch を登録する

```bash
# 3. リフレッシュトークンの取得（127.0.0.1 で応答を待ち、PKCE と state で認可する。トークンは表示しない）
node --env-file-if-exists=.env.local --import tsx scripts/gmail-auth.ts                       # 実行内容の確認だけ
node --env-file-if-exists=.env.local --import tsx scripts/gmail-auth.ts --confirm             # 認可して保存する
node --env-file-if-exists=.env.local --import tsx scripts/gmail-auth.ts --confirm --overwrite # 保存済みの値を置き換える

# 4. watch の登録
npm run gmail:watch                # 実行内容の確認だけ（接続しない）
npm run gmail:watch -- --confirm   # watch を登録し、取り込みの基準位置と有効期限を Supabase に記録する
```

- 認可の URL は、**専用アカウントだけでログインした Chrome のシークレット ウィンドウ**で開く（ほかのアカウントを誤って選ばないため）。認可の待ち時間は5分
- watch は7日で切れるが、daily の Cron が毎日更新する
- 同意画面が「テスト中」のままなので、**リフレッシュトークンは7日で失効する**。失効したら手順3から取り直す（watch の登録はやり直さなくてよい）
- 自分宛てに送ったメール（`SENT`）と迷惑メール（`SPAM`）は取り込まない。迷惑メールから受信トレイに戻したメールも、新しく届いたメールではないため取り込まれない。テストは別の架空アカウントから送り、送信元を専用アカウントの連絡先に登録しておく

## ローカル通しテスト

本物のローカル Supabase（データベース・PostgREST・Kong・pg_cron・pg_net）とアプリのコード一式を使い、Claude・Slack・LINE・Gmail API だけを偽物にして、受信から通知までを通して確かめる。

```bash
npm run db:start:api      # PostgREST と Kong も起動する（db:start より約120MiB多い）
npm run test:integration  # tests/integration/（データベースを共有するため1ファイルずつ順に実行）
```

| ファイル | 確かめること |
|---|---|
| `e2e-22.test.ts` | 検証用問い合わせ22件を、LINE は本物の入り口（`api/webhooks/line.ts`）、Gmail は Webhook 処理と差分の取り込み（偽の Gmail API）に流し、受信したその場で分類・通知されること（重複1件の排除、Slack の振り分け、要確認、クレームの LINE、通知の記録、受信から通知完了までの時間、ログに個人情報が出ないこと） |
| `failure-recovery.test.ts` | LINE の 500・Claude の 529・応答の拒否・Slack の設定誤り・LINE が止まり続けるクレーム・再送からの回復（本物の `api/cron/tick.ts` を使い、時間の経過はデータベースの時刻を書き換えて再現） |
| `concurrency.test.ts` | 3つのワーカーが同時に30件を処理しても、分類・通知が1件につき1回だけ（`FOR UPDATE SKIP LOCKED`） |
| `security.test.ts` | ブラウザ用のキーでは REST API からテーブル・関数を使えないこと、サーバー用のキーでも削除と `invoke_tick` はできないこと |
| `pg-cron-tick.test.ts` | `invoke_tick()` と pg_cron のジョブから、pg_net が tick（テスト内の 127.0.0.1 のサーバー）を呼び、未処理の問い合わせが処理されること。秘密トークンが違えば 401 |
| `guard.test.ts` | 安全装置が外部への通信を止めること |

**安全装置**（`tests/integration/setup.ts`）: 通しテストでは fetch を常に包み、ローカルの Supabase 以外への通信を止める。本物らしい Anthropic の API キーが環境変数にあればテストを止める。ローカルの Supabase の API キー（ローカル専用の既定値）は Kong の設定から実行時に読み、表示しない。Vault に登録するテスト用の値と pg_cron のジョブは、テストの後に消す。

## 本番での動作確認（フェーズ8）

Vercel（Hobby、リージョン hnd1）と Supabase（Free）の本番環境で確かめた結果。テストデータはすべて架空のもの。

| 項目 | 結果 |
|---|---|
| LINE の受信 → 分類 → Slack | 成功（2026-11-25。賃貸 確信度0.92、クレーム 確信度0.97） |
| クレーム → 責任者の LINE | 成功（2026-11-25。受信と同じ分に通知） |
| Gmail の受信（Pub/Sub）→ 分類 → Slack | 成功（2026-11-30。賃貸 確信度0.95 → 賃貸用チャンネル） |
| Slack 5チャンネル・LINE への送信 | 成功（`notify:test` と各チャンネルへの直接送信） |
| 毎分の tick（pg_cron → pg_net → `/api/cron/tick`） | 成功（毎分 202） |
| daily の Cron（Gmail watch の更新） | 成功（watch の有効期限が更新されている） |

本番では確かめていないもの（ローカル通しテストと実際の API での評価で確認済み）:

- 売買・内見の振り分け、「要確認」（確信度0.6未満）、重複の排除
- Gmail で届いたクレームの LINE 緊急通知（LINE で届いたクレームでは確認済み）
- 22件をまとめて流すテスト（Slack と LINE に実際に送られ、LINE は月200通の上限があるため）

## 無料枠の制約と対応

- Vercel Hobby の Cron は 1 日 1 回まで → 毎分の処理は Supabase の pg_cron から起動する
- 緊急通知の 5 分以内 → Webhook 受信時にその場で処理し、失敗分は毎分の再処理で拾う
- Supabase Free は 1 週間アクセスがないと一時停止される
- Google の同意画面は「テスト中」のまま（公開にはブランディングの設定と審査が必要）→ Gmail のリフレッシュトークンは7日で失効するため、取り直す

## 進捗

- [x] フェーズ1: ひな形（TypeScript・lint・テスト・環境変数の検査）
- [x] フェーズ2: データベース（マイグレーション、キューの確保関数、Cron ジョブ）
- [x] フェーズ3: Claude による分類モジュール（実際の API での評価: 21/21 正解）
- [x] フェーズ4: LINE・Gmail の Webhook（外部サービスとの接続確認はフェーズ8）
- [x] フェーズ5: Slack・LINE 通知と二重送信の防止（実際の送信確認はフェーズ8）
- [x] フェーズ6: tick・daily の処理、受信したその場での処理（本番への反映・時間の計測はフェーズ8）
- [x] フェーズ7: ローカル結合テスト・障害を起こすテスト（41件。クレームの再試行の不具合を発見・修正）
- [x] フェーズ8: 本番へのデプロイと、受信から通知までの確認（LINE・Gmail とも成功。22件の一括テストは本番では行わず、ローカル通しテストと実際の API での評価で確認）
- [x] フェーズ9: 運用手順書（[docs/operations.md](docs/operations.md)。未検証の項目は手順書の5章に明記）
