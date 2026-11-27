# NodePulse

Linuxサーバーをスマホから監視・操作するPWAです。中央Serverが実測値をSQLiteに保存し、ブラウザを閉じても収集を続けます。同じServerで動く `Local host` をすぐに試せます。

## 1. 最初の起動

中央ServerにはLinux、Node.js 24以上、npmを用意します。ZIPを展開し、`package.json` があるディレクトリで実行します。初回の依存関係取得にはインターネット接続が必要です。

```sh
node --version
npm ci
npm run build
npm run setup
npm start
```

同じPCで [NodePulseを開く](http://127.0.0.1:3000)。`setup` が表示した初回管理パスワードを保存してログインします。組み込みノードの初期収集間隔は10秒です。CPU使用率と通信速度は差分から求めるため、2回目の取得で値が入ります。2回目以降の起動は同じディレクトリで `npm start` を実行します。

| 使いたい機能 | 操作 |
| --- | --- |
| 推移を見る | 監視でノード・指標・時間窓を選ぶ。5分・1時間・6時間・24時間を切り替える |
| サービスを確認する | プロセス・サービス収集を有効化し、監視画面で一覧を開く |
| 障害を調べる | 操作で空き容量・負荷を取得し、許可ログの末尾を読む |
| 負荷を検知する | 拡張で指標・しきい値・連続回数を保存。監視でアラートを確認済みにする |
| 項目を追加する | 拡張で許可済みコマンド・間隔・表示形式を指定してプラグインを登録 |
| AI向けの状態を確認する | 設計・AIでJSONを取得。AIサービスへの送信はアプリの外で行う |

## 2. スマホから開く

スマホ側で信頼済みの証明書を使い、証明書に記載されたホスト名でアクセスします。下記の `pulse.example.net` と証明書のパスを実環境に合わせます。

**ServerでTLS終端する場合**は、Linux側で次のように起動します。スマホのブラウザで `https://pulse.example.net:3000` を開きます。直接TLSはバージョン1.3を使用します。

```sh
NODEPULSE_BIND=0.0.0.0 PORT=3000 \
NODEPULSE_CERT=/path/to/fullchain.pem NODEPULSE_KEY=/path/to/privkey.pem \
npm start
```

**同じホストのリバースプロキシでTLS終端する場合**は、アプリをループバックに置き、ユーザーが開くOriginを指定します。Originには必要なポート番号まで含め、末尾のスラッシュを省きます。PWA、API、WebSocketを同じOriginのルートで配信します。

```sh
NODEPULSE_ORIGIN=https://pulse.example.net npm start
```

Caddyを使う場合のCaddyfile例です。DNS、証明書発行または既存証明書、クライアントからの名前解決は設置先で用意します。[CaddyのWebSocket転送](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

```caddyfile
pulse.example.net {
    tls {
        protocols tls1.3
    }
    reverse_proxy 127.0.0.1:3000
}
```

iPhoneはSafariの共有メニューから「ホーム画面に追加」を選択します。対応するAndroidブラウザはインストール操作を利用できます。PWAは画面の静的ファイルをキャッシュします。ログイン、直近値の再取得、操作にはServerへの接続が必要です。

## 3. 監視対象を登録する

| 接続方式 | 必要なもの | 用途 |
| --- | --- | --- |
| Local host | 中央Server自身のLinux環境 | 初回の動作確認、中央Serverの監視 |
| Agent | 対象のLinuxとNode.js 24以上、対象から中央ServerへのHTTPS | 外向き通信で自宅サーバーや複数台を常時監視 |
| SSH | 中央Serverから対象のSSHポートへの疎通、鍵認証、非対話SSHから起動できるNode.js 24以上またはPython 3 | Agentを常駐させずに監視。必要時は同じSSHアカウントで対話 |

### Agent接続

1. ノード登録で「Agent 接続」を選び、名前を入力します。発行したトークンは登録直後の画面で保存します。
2. 同じ画面から `agent.mjs` を保存し、監視対象へコピーします。Agent単体には追加のnpmパッケージは不要です。
3. 監視対象で起動します。以下はBashの例です。トークンは非表示で入力します。

```bash
read -rsp 'NodePulse agent token: ' NODEPULSE_TOKEN
echo
export NODEPULSE_TOKEN
export NODEPULSE_SERVER=https://pulse.example.net
node ./agent.mjs
```

ローカル接続の試験では、ServerとAgentを同一PCで起動し、`NODEPULSE_SERVER=http://127.0.0.1:3000` を使えます。プライベートCAを使う場合は、Agentの起動環境に `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` を設定します。

**自動起動の例**。以下はsystemdがあるLinux用です。専用の一般ユーザー `nodepulse`、読み取り可能な `/opt/nodepulse/agent.mjs`、rootのみ読み取り可能な環境ファイル `/etc/nodepulse-agent.env` を用意します。`command -v node` で調べた実行ファイルの絶対パスを `ExecStart` に記載します。

環境ファイルの例

```ini
NODEPULSE_SERVER=https://pulse.example.net
NODEPULSE_TOKEN=登録画面で発行した値
NODEPULSE_LOG_DIR=/srv/nodepulse-logs
```

`/etc/systemd/system/nodepulse-agent.service`

```ini
[Unit]
Description=NodePulse Linux monitoring agent
After=network-online.target
Wants=network-online.target

[Service]
User=nodepulse
EnvironmentFile=/etc/nodepulse-agent.env
ExecStart=/usr/bin/node /opt/nodepulse/agent.mjs
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
```

```sh
sudo chmod 600 /etc/nodepulse-agent.env
sudo systemctl daemon-reload
sudo systemctl enable --now nodepulse-agent.service
sudo journalctl -u nodepulse-agent.service -n 30
```

### SSH接続と対話シェル

1. 対象のSSHユーザーに専用公開鍵を登録し、中央Serverから接続できるようにします。登録フォームはパスフレーズ欄を持たないため、専用鍵の保管先とアクセス権を管理します。
2. 対象の管理コンソールなど、すでに信頼できる経路で次を実行し、ホスト公開鍵の指紋を確認します。SSHログインに使うユーザー鍵とホスト鍵は別々に用意します。[ssh-keygenの指紋表示](https://man.openbsd.org/ssh-keygen)
   
   ```sh
   for key in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$key" -E sha256; done
   ```
3. SSH収集は対象側のNode.jsを優先し、Node.jsがない場合はPython 3標準ライブラリのコレクターを使います。「SSH 接続」にホスト、ポート、ユーザー、ログイン用秘密鍵、接続で使うホスト鍵の `SHA256:…` 値を入力します。SSH接続ごとにホスト鍵を照合します。必要に応じて対象上の許可ログディレクトリを指定します。
4. 常用は「操作」の固定診断で行えます。特定サービスの調査などで任意のコマンドが必要なら、中央Serverの起動環境に `NODEPULSE_SHELL=1` を追加して再起動し、該当SSHノードの「診断・ファイル」を有効にします。「操作」から接続・切断します。接続中はSSHユーザーの権限でコマンドが動きます。シェル入出力の全文は記録せず、開閉を監査に記録します。入力等が5分間途絶えると切断します。

### 収集・操作できる範囲

- CPU・メモリはOSの値、ディスクはルートファイルシステム `/` の使用率、ネットワークはループバックを除くインターフェースの送受信合計です。プロセス一覧は `ps` が返すCPU上位100件が対象です。
- サービスは `systemctl`、コンテナは `docker` CLIの権限を使います。ツールの未導入や権限不足は、該当する項目の取得エラーになります。標準のDockerソケットへのアクセスは強い権限を伴います。コンテナ管理が必要なノードに限定してください。[Dockerの権限説明](https://docs.docker.com/engine/install/linux-postinstall/)
- 固定診断は `uptime`、`uname`、`df`、`/proc/loadavg` の読み取りです。通常のプラグインは `uptime`、`load`、`filesystem` の登録済み処理を使います。
- ログ閲覧は指定したディレクトリ直下の通常ファイルが対象です。ファイル名はASCIIの英数字・アンダースコア・ハイフン、および先頭以外のピリオドが使えます。サブディレクトリやシンボリックリンクの参照を拒否します。末尾の取得上限は32 KiBです。中央Server・Agentは各実行環境の `NODEPULSE_LOG_DIR`、SSHは登録時のディレクトリを使います。対象ユーザーに必要な読み取り権限を付けます。

## 4. 通信と保存

| 経路 | 認証 | 内容 |
| --- | --- | --- |
| `POST /api/login`、`POST /api/logout` | 管理パスワード／セッション | JSONでログイン。管理APIはHttpOnly・SameSite=StrictのCookieを使用。TLS運用ではSecureを付与 |
| `GET /api/nodes`、`/ws/client` | 管理セッション | 初回のノード一覧と現在値、ノード単位の新規サンプル・設定更新通知 |
| `GET /api/nodes/:id/history?range=1h` | 管理セッション | 時刻はUnixミリ秒。CPU・メモリ・ディスクは%、送受信はB/s。初回や未取得はnull |
| `PATCH /api/nodes/:id/{modules,settings,plugins,rule}` | 管理セッション | モジュール、収集間隔2〜300秒、プラグイン、しきい値を設定 |
| `GET /api/nodes/:id/events`、`POST /api/nodes/:id/ack` | 管理セッション | イベント一覧と確認済み操作 |
| `POST /api/nodes/:id/action` | 管理セッション | 診断・ログ閲覧・Docker操作。要求は `{"action":"diagnose","arg":"uptime"}` の形式 |
| `GET /api/nodes/:id/ai-context`、`GET /api/ai-context` | 管理セッション | ノード別／全体の現在値、直近1時間の差と変化率、上位プロセス、アラート、取得・操作エラー |
| `/ws/agent` | 最初のメッセージでノードトークン | サンプル送信、設定変更・操作要求の受信 |
| `GET /api/agent/config`、`POST /api/agent/sample`、`POST /api/agent/result` | ノード固有Bearerトークン | HTTPフォールバック、設定取得、操作結果の返送 |
| `/ws/terminal/:id` | 管理セッション・同一Origin | オプトインのSSH対話シェル |

初期データディレクトリは起動時の作業ディレクトリ配下の `data/` です。`NODEPULSE_DATA` で変更する場合は `setup` と `start` に同じ絶対パスを指定します。管理パスワードはソルト付きscrypt、Agentトークンはハッシュで保存します。SSH接続情報はAES-256-GCM暗号化でSQLiteに保存し、復号鍵 `master.key` を同ディレクトリに置きます。バックアップはServerを停止してディレクトリ全体を複製し、鍵を含むバックアップにアクセスできるユーザーを限定します。

サンプル・監査ログ・解決済みイベントを起動時と1時間ごとに整理し、7日間保持します。進行中のイベントは解決まで残ります。ブラウザのセッションは8時間有効で、Server再起動時には再ログインが必要です。

**運用上の可用性**。スマホやSSH対話シェルの切断中も中央Serverと対象の接続があれば収集は継続します。中央Serverが停止した時間、またはAgentから中央Serverに届かなかった時間は欠測になります。Agentによる未送信データのディスク蓄積・後送はありません。操作中にタイムアウトした場合は、対象の状態を確認してから再実行してください。

## 5. 分担作業の固定手順

| 順番 | 担当 | 次へ進む条件 |
| --- | --- | --- |
| 1 | 統合担当 | 各担当の編集ファイル、APIの入出力、受け渡す成果物を先に固定する |
| 2 | 各担当Codex | 指定ファイルだけを実装し、担当範囲の確認結果と未確認事項を返す |
| 3 | 統合担当 | 差分を集め、API・表示・文書の整合を確認する |
| 4 | 統合担当 | `npm test`、`npm run build`、Server起動、接続と画面の通し確認を行う |
| 5 | 統合担当 | ソース・起動手順・依存関係のロックファイルをZIPにまとめ、検証範囲とともに渡す |

仕様変更が必要になった場合はその箇所を先に相談し、合意した範囲だけを工程1に戻します。
