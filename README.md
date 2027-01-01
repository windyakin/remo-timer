# Remo Timer

Nature Remo デバイスを使用した家電のスケジュール制御システムです。

公式アプリで「繰り返し」スケジュールの設定はできますが、「一度きり」のタイマー設定ができないので、それを補います。

## 機能

- **スケジュール管理**
  - 「一度きり」または「繰り返し」（Cron式）でスケジュール実行
- **家電制御**
  - エアコン（温度・風量・モード）、テレビ、照明、赤外線信号
- **実行ログ**
  - スケジュール実行履歴と結果の確認
- **認証**
  - Auth0 による OIDC 認証（オプション、BFF パターン）

## 技術スタック

| 領域 | 技術 |
|------|------|
| フロントエンド | Vue 3, TypeScript, PrimeVue, Vite |
| バックエンド | Node.js, Express, TypeScript, TypeORM |
| データベース | SQLite |
| 認証 | Auth0 OIDC + express-openid-connect (オプション) |
| インフラ | Docker, Docker Compose, GitHub Actions |

## アーキテクチャ

フロントエンドとバックエンドは**同一ドメイン**で提供されることを前提としています。

```
ブラウザ
  ↓
[フロントエンド (Nginx / Vite)]
  │
  ├── 静的ファイル → そのまま配信
  │
  └── /api/* → [バックエンド (Express)] → Nature API
```

- 開発時: Vite の proxy 機能で `/api` をバックエンドへ転送
- 本番時: Nginx でリバースプロキシ（`frontend/default.conf.template`）

### 認証（オプション）

BFF（Backend For Frontend）パターンを採用しています。

- バックエンドが Auth0 との OIDC 認証を処理
- セッションは SQLite に永続化
- フロントエンドは `/api/auth/login`, `/api/auth/logout` へリダイレクトするだけ
- クライアントシークレットはサーバーサイドで安全に管理

## セットアップ

### 必要要件

- Node.js 26+
- npm
- Docker / Docker Compose（コンテナ実行時）

### Nature API トークンの取得

1. [Nature Developer Portal](https://home.nature.global/) にアクセス
2. ログインして「Generate access token」でトークンを発行

### ローカル開発

```bash
# 依存関係のインストールとDB初期化
npm run setup

# 環境変数の設定
cp .env.example .env
# .env を編集して NATURE_API_TOKEN を設定

# 開発サーバー起動（フロント + バック 並列）
npm run dev
```

- フロントエンド
  - http://localhost:5173
- バックエンド API
  - フロントエンドからリバースプロキシでアクセス (`/api`)

### Docker での実行

```bash
# .env ファイルを設定後
docker-compose up -d

# ログ確認
docker-compose logs -f

# 停止
docker-compose down
```

## 環境変数

### バックエンド

| 変数 | 説明 | デフォルト |
|------|------|-----------|
| `NATURE_API_TOKEN` | Nature API トークン（必須） | - |
| `SQLITE_PATH` | SQLite ファイルパス | `./data/database.sqlite` |
| `PORT` | サーバーポート | `3000` |
| `NODE_ENV` | 実行環境 | `development` |
| `DB_LOGGING` | DB クエリログの有効化 | `false` |
| `TRUST_PROXY` | プロキシ信頼設定（リバースプロキシ経由時に設定） | `false` |
| `MCP_ENABLED` | MCP エンドポイントの有効化 | `false` |
| `MCP_RESOURCE_URL` | MCP の公開 URL 兼 Auth0 API Identifier | 未設定（MCP と認証の両方が有効な場合に必須） |
| `AUTH_ENABLED` | Web・REST API・MCP の認証の有効化 | `false` |
| `BASE_URL` | アプリケーションの外部 URL | `http://localhost:5173` |
| `AUTH0_ISSUER_URL` | Auth0 発行者 URL（例: `https://xxx.auth0.com`） | - |
| `AUTH0_CLIENT_ID` | Auth0 クライアント ID | - |
| `AUTH0_CLIENT_SECRET` | Auth0 クライアントシークレット | - |
| `SESSION_SECRET` | セッション暗号化キー | `development-secret-please-change` |

### フロントエンド

フロントエンドは BFF（Backend For Frontend）パターンを採用しているため、認証関連の環境変数は不要です。認証はすべてバックエンド経由で行われます。

## npm スクリプト

| コマンド | 説明 |
|----------|------|
| `npm run setup` | 初期セットアップ（install + DB初期化 + migrate） |
| `npm run dev` | 開発サーバー起動（フロント + バック） |
| `npm run build` | ビルド |
| `npm run start` | 本番サーバー起動 |
| `npm run db:migrate` | DBマイグレーション実行 |
| `npm run db:migrate:revert` | マイグレーションロールバック |

## API エンドポイント

| Method | Path | Description |
|--------|------|------|
| GET    | `/api/health` | ヘルスチェック |
| GET    | `/api/devices` | デバイス一覧 |
| GET    | `/api/appliances` | 家電一覧 |
| POST   | `/api/appliances/:id/action` | アクション実行 |
| GET    | `/api/schedules` | スケジュール一覧 |
| POST   | `/api/schedules` | スケジュール作成 |
| PUT    | `/api/schedules/:id` | スケジュール更新 |
| DELETE | `/api/schedules/:id` | スケジュール削除 |
| POST   | `/api/schedules/:id/toggle` | 有効/無効切り替え |
| GET    | `/api/logs` | 実行ログ一覧 |

## MCP 接続

MCP は既定で無効です。利用するにはバックエンドの環境変数に `MCP_ENABLED=true` を設定して再起動してください。未設定時と `false` の場合、MCP と OAuth メタデータのエンドポイントは 404 を返します。

MCP は Streamable HTTP（ステートレス、JSON 応答）に対応しています。認証の有無は Web 画面・REST API と共通の `AUTH_ENABLED` で切り替えます。

**MCP を有効にして `AUTH_ENABLED=false`（既定値）のままにすると、接続できる誰もが家電の操作や予約の変更・削除を行えます。** 信頼できるネットワーク内でのみ使用してください。ローカルでは OAuth の設定を省略し、MCP クライアントから `http://localhost:3000/api/mcp` に接続できます。

`AUTH_ENABLED=true` では Web 画面用の Auth0 設定に加えて、以下の MCP 用 OAuth 設定が必要です。

### Auth0 の設定

1. Auth0 で API を作成し、次の値を設定します。
   - Identifier は公開 URL と完全一致する値（例 `https://timer.example.com/api/mcp`）
   - 署名アルゴリズムは RS256
   - Permission は `read:remo`（参照）と `write:remo`（操作）
2. API の RBAC を有効にし、利用を許可するユーザーにだけ `read:remo` を付与します。家電操作や予約管理を許可するユーザーには追加で `write:remo` を付与します。全ユーザーが同じ家電と予約を共有します。
3. テナントの Advanced Settings で [Resource Parameter Compatibility Profile](https://support.auth0.com/center/s/article/mcp-audience-error-with-auth0) を有効にします。
4. MCP クライアント用のアプリを登録し、クライアント指定のコールバック URL と Authorization Code + PKCE を設定します。事前登録した Client ID を指定できるクライアントを利用してください。
   - Claude のコールバック URL は `https://claude.ai/api/mcp/auth_callback`
   - ChatGPT のコールバック URL は登録画面に表示される値
5. Web 画面用のアプリを流用する場合は、既存のコールバック URL を残したまま上記を追加し、Grant Types から `client_credentials` を外します。Client Secret を接続先のサービスに預けることになり、サービスごとの無効化もできないため、分離が必要な場合は専用のアプリを登録してください。

### サーバーとクライアントの設定

バックエンドの `.env`（Docker Compose ではルートの `.env`）に以下を設定し、再起動します。Docker Compose では `docker compose up -d --build` で反映します。

```dotenv
MCP_ENABLED=true
AUTH_ENABLED=true
AUTH0_ISSUER_URL=https://your-tenant.auth0.com/
MCP_RESOURCE_URL=https://timer.example.com/api/mcp
```

MCP クライアントに `MCP_RESOURCE_URL` と Client ID を登録し、OAuth で接続します。認証先は [MCP の認可仕様](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) に沿って 401 応答の `WWW-Authenticate` から検出できます。`Origin` を送る場合は公開 URL と同じオリジンを指定してください。

外部プロキシを使う場合は `/api/mcp` と公開メタデータ `/.well-known/oauth-protected-resource/api/mcp` を HTTPS で転送してください。

### MCP ツール

OAuth の初回接続では `read:remo write:remo` の両方を要求し、Auth0 の RBAC でユーザーに付与された権限だけがアクセストークンに含まれます。取得したアクセストークンに `write:remo` が含まれない場合、操作ツールは一覧に表示されず、直接呼び出しても実行されません。

#### 参照

- `list_schedules` — 登録済みスケジュールの一覧（作成日時の降順）
- `get_schedule` — `id` で指定した予約の詳細
- `list_execution_logs` — 実行履歴の一覧（実行日時の降順）
  - `scheduleId` — 予約 ID による絞り込み
  - `limit` — 取得件数（既定は全体で100件、予約指定時は50件）
  - `offset` — 先頭から読み飛ばす件数（既定は0件）
- `list_devices` — Remo 本体の情報と最新のセンサー値
  - `newest_events` — 温度（`te`）、湿度（`hu`）、照度（`il`）、人感（`mo`）の値と取得日時
- `list_appliances` — 家電の ID、名前、種類、設定、対応ボタン、赤外線信号の一覧
  - `state` — テレビの入力や照明の電源・明るさなど、Nature API が返す状態
  - `refresh: true` — キャッシュを使わずに Nature API から再取得

#### 操作

- `control_appliance` — エアコン、テレビ、照明、登録済み赤外線信号の即時操作
- `create_schedule` — 有効な単発・繰り返し予約の作成
- `update_schedule` — `id` で指定した予約の部分更新（省略した項目は維持）
  - `name: null` — 名前の削除
  - `action` — 操作内容の全置換
- `set_schedule_enabled` — `id` と `enabled` による予約の有効化・無効化
- `toggle_schedule` — `id` で指定した予約の有効・無効の反転
- `delete_schedule` — `id` で指定した予約の削除

たとえば、照明を点灯する場合は `list_appliances` から対象の `id` と `buttons[].name` を確認し、`control_appliance` に次のような引数を渡します。

```json
{
  "applianceId": "lamp-id",
  "action": { "type": "LIGHT", "button": "on" }
}
```

テレビは `TV` とボタン名、赤外線信号は `IR` と `signal_id` を指定します。エアコンは `AC` と `aircon.range.modes` に対応する `operation_mode`、`temperature` などを指定します。停止には `button` に `power-off` を指定します。

予約を作成するときは、上記の家電操作に以下のどちらかを追加します。予約の種類を変更するときも、新しい種類に対応する実行日時か cron 式を指定します。

- 単発予約 — `scheduleType: "once"` と時差付きの未来日時 `executeAt`（例 `2030-01-01T08:00:00+09:00`）
- 繰り返し予約 — `scheduleType: "recurring"` とサーバーのローカル時刻に基づく5フィールドの `cronExpression`（例 `0 8 * * *`）

## プロジェクト構造

```
remo-timer/
├── backend/                 # Express バックエンド
│   ├── src/
│   │   ├── config/          # DB・セッション設定
│   │   ├── entities/        # TypeORM エンティティ
│   │   ├── migrations/      # DB マイグレーション
│   │   ├── services/        # ビジネスロジック
│   │   ├── routes/          # API ルート
│   │   ├── middleware/      # 認証ミドルウェア
│   │   └── types/           # 型定義
│   └── Dockerfile
├── frontend/                # Vue フロントエンド
│   ├── src/
│   │   ├── views/           # ページコンポーネント
│   │   ├── components/      # 再利用コンポーネント
│   │   ├── composables/     # Vue Composables
│   │   ├── services/        # API クライアント
│   │   └── types/           # 型定義
│   └── Dockerfile
├── docker-compose.yml
└── .github/workflows/       # CI/CD
```

## ライセンス

MIT
