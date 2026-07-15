// 法務3文書（利用規約・プライバシーポリシー・特商法表記）の operative 版（T-208改・完全委託）。
// 本モジュールが /legal/{terms,privacy,tokusho} で配信される「正」であり、読める原稿の写しは
// 外部リソース依存なしの自己完結HTML（signup_page.ts と同方針）。
//
// 起草方針（安全側・T-208改の判断基準）:
//   免責は広め・約束は最小・個人情報の開示は最小へ倒す。法定記載事項は一次情報で確認して起草。
//   運営者実名（特商法上の氏名・住所・電話番号）は課金開始（M4・通信販売該当）時点で実値確定
//   ＝それまでの無償提供期間はプレースホルダ（個人情報開示の最小化・D-047）。

import { CANONICAL_ORIGIN } from "./docs_pages";

/** 法務文書の施行日（改定時に更新）。 */
export const LEGAL_EFFECTIVE_DATE = "2026-07-14";

export type LegalDoc = "terms" | "privacy" | "tokusho";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );
}

/** 3文書共通のHTMLシェル（自己完結・外部依存なし）。 */
function shell(title: string, bodyHtml: string, canonicalPath: string): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="canonical" href="${CANONICAL_ORIGIN}${canonicalPath}">
<title>HojinCheck — ${esc(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.7;
    max-width: 760px; margin: 0 auto; padding: 24px; }
  h1 { font-size: 1.5rem; }
  h2 { font-size: 1.15rem; margin-top: 28px; }
  ol, ul { padding-left: 1.4em; }
  li { margin: 4px 0; }
  .muted { color: rgba(128,128,128,1); font-size: .9rem; }
  .meta { border: 1px solid rgba(128,128,128,.35); border-radius: 10px; padding: 12px 16px; margin: 16px 0; }
  code { font-family: ui-monospace, monospace; }
  nav a { margin-right: 12px; }
</style>
</head>
<body>
${bodyHtml}
<hr>
<p class="muted"><nav><a href="/legal/terms">利用規約</a><a href="/legal/privacy">プライバシーポリシー</a><a href="/legal/tokusho">特定商取引法に基づく表記</a></nav></p>
</body>
</html>`;
}

/** 利用規約: 出典表示・非保証明示／逆引き・名簿化禁止の利用者透過／Free上限と変更権／可用性免責／キー無効化権。 */
function termsHtml(contactEmail: string): string {
  const body = `<h1>HojinCheck 利用規約</h1>
<p class="muted">施行日: ${esc(LEGAL_EFFECTIVE_DATE)}</p>

<h2>第1条（適用）</h2>
<ol>
<li>本規約は、運営者（以下「当方」）が提供するAPIサービス「HojinCheck」（リモートMCPサーバー及び同機能のREST API。以下「本サービス」）の利用条件を定めるものです。</li>
<li>利用者は、本規約に同意のうえ本サービスを利用するものとし、APIキーの発行申込み又は本サービスの利用開始をもって本規約に同意したものとみなします。</li>
</ol>

<h2>第2条（データ源・出典表示・非保証）</h2>
<ol>
<li>本サービスの応答は、次の公的オープンデータを利用して当方が編集・加工して作成したものです。国税庁 法人番号システムWeb-API、国税庁 適格請求書発行事業者公表システムWeb-API、経済産業省 gBizINFO（Gビズインフォ）、デジタル庁 アドレス・ベース・レジストリ等。全ての応答には出典及び取得日時を付します。</li>
<li>本サービスは、国税庁法人番号システムWeb-API機能及び適格請求書発行事業者公表システムWeb-API機能を利用して取得した情報をもとに作成していますが、その内容は国税庁によって保証されたものではありません。gBizINFO及びアドレス・ベース・レジストリ等についても、当方が編集・加工したものであって国（各府省）が作成したものではなく、その内容は各データ源の提供機関によって保証されたものではありません。</li>
<li>原データの最新性・正確性・網羅性は各提供機関のシステムに依存します。当方は応答内容の正確性を保証しません。</li>
</ol>

<h2>第3条（利用目的の限定・禁止事項）</h2>
<ol>
<li>適格請求書発行事業者公表システムに由来する情報は、取引先が適格請求書発行事業者であることの確認その他公表の趣旨に沿う目的にのみ利用できます。名簿の作成、逆引き・一覧化、公表の趣旨に反する第三者提供その他これに類する利用を禁止します。本サービスは登録番号を入力とする確認のみを提供し、氏名等からの逆引き・名簿化の機能を提供しません。</li>
<li>利用者は、次の行為を行ってはなりません。
  <ul>
  <li>与信・スコアリングその他の評価・信用判断への利用（本サービスは事実の検証結果のみを提供し、与信判断を提供しません）</li>
  <li>法令又は各データ源の利用規約に違反する利用</li>
  <li>短時間における大量アクセス等、データ源又は本サービスに過度の負荷を与える行為</li>
  <li>APIキーの第三者への譲渡・貸与・開示（第三者提供の禁止）</li>
  <li>各データ源の再提供制約に抵触する態様での本サービスの再提供・再販売</li>
  <li>リバースエンジニアリングその他の不正利用</li>
  </ul>
</li>
</ol>

<h2>第4条（無料プラン・利用上限・変更権）</h2>
<ol>
<li>無料プランの利用上限は1日あたり100リクエストとします。上限を超えるリクエストは制限されることがあります。</li>
<li>当方は、利用上限、提供内容、機能、料金体系その他の提供条件を、事前の通知なく変更・追加・廃止することができます。変更後に本サービスを継続して利用した場合、変更後の条件に同意したものとみなします。</li>
</ol>

<h2>第5条（APIキーの管理・無効化）</h2>
<ol>
<li>利用者は、自己の責任においてAPIキーを管理するものとします。キーの管理不十分、第三者による使用等により利用者に生じた損害について、当方は責任を負いません。</li>
<li>当方は、本規約違反、濫用の疑い、データ源からの要請、一定期間のアクセス不存在その他運用上必要と判断した場合、事前の通知なくAPIキーを無効化し、又は本サービスの提供を停止することができます。</li>
</ol>

<h2>第6条（保証の否認・免責）</h2>
<ol>
<li>本サービスは現状有姿（AS IS）で提供されます。当方は、本サービスの完全性、正確性、有用性、特定目的への適合性、継続性及び中断のないことを含め、明示又は黙示を問わず一切の保証をしません。</li>
<li>当方は、データ源の停止・仕様変更・レート制限、通信障害、本サービスの中断・変更・終了、応答の誤り又は遅延等に起因して利用者に生じた損害について、当方の故意又は重過失による場合を除き、一切の責任を負いません。法令上当方の責任の全部を免除できない場合であっても、当方の責任は法令上許容される最小限の範囲に限られます。</li>
<li>本サービスの応答は情報提供を目的とするものであり、法的助言、与信判断又は最終的な意思決定の根拠となることを保証しません。最終的な判断は利用者の責任において行うものとします。</li>
</ol>

<h2>第7条（サービスの変更・中断・終了）</h2>
<p>当方は、本サービスの全部又は一部を、事前の通知なく変更、中断又は終了することができます。</p>

<h2>第8条（準拠法・管轄）</h2>
<p>本規約は日本法に準拠します。本サービスに関して当方と利用者との間に生じた紛争については、当方の本店又は主たる事務所の所在地を管轄する地方裁判所を第一審の専属的合意管轄裁判所とします。</p>

<h2>第9条（本規約の変更）</h2>
<p>当方は、本規約を随時変更することができます。変更後の規約は、本ページに掲示した時点から効力を生じます。</p>

<div class="meta">
<p class="muted">お問い合わせ窓口: <a href="mailto:${esc(contactEmail)}">${esc(contactEmail)}</a><br>
施行日: ${esc(LEGAL_EFFECTIVE_DATE)}</p>
</div>`;
  return shell("利用規約", body, "/legal/terms");
}

/** プライバシーポリシー: 取得情報と目的／個人事業主データ不保存／保存期間／窓口。 */
function privacyHtml(contactEmail: string): string {
  const body = `<h1>HojinCheck プライバシーポリシー</h1>
<p class="muted">施行日: ${esc(LEGAL_EFFECTIVE_DATE)}</p>

<h2>1. 基本方針</h2>
<p>運営者（以下「当方」）は、APIサービス「HojinCheck」（以下「本サービス」）の提供にあたり取得する情報を、本ポリシー及び関係法令に従い適切に取り扱います。</p>

<h2>2. 取得する情報と利用目的</h2>
<ol>
<li><strong>申込時に利用者が入力する情報</strong>: メールアドレス（必須。APIキーの識別に使用）及び利用目的（任意）。利用目的は、APIキーの発行・識別、本人への連絡、及び濫用防止です。</li>
<li><strong>濫用防止のための記録</strong>: 申込時のメールアドレス及びIPアドレスは、<strong>ハッシュ化した値のみ</strong>を記録し、生の値は保存しません。重複申込・濫用の検知の目的に限って利用します。</li>
<li><strong>利用ログ</strong>: APIキーID、利用日時、ツール名、リクエスト数、応答区分等の利用メタデータ。使用量の計測、レート制限、KPI集計及び不正利用への対応の目的で利用します。</li>
<li><strong>適格請求書公表情報の非保存</strong>: 適格請求書発行事業者公表システムから取得した個人事業者に係る情報（氏名等）は、キャッシュ、通常ログ、エラーログ及び使用量計測を含む一切の永続層に保存せず、応答後に破棄します。アクセスログには、照会された登録番号、応答区分、件数等の要求系メタ情報のみを記録し、公表情報の内容（氏名又は名称等）はいかなるログにも記録しません。</li>
</ol>

<h2>3. 第三者提供</h2>
<p>当方は、法令に基づく場合を除き、取得した情報を第三者に提供しません。ただし、本サービスは各データ源（国税庁、gBizINFO等）への照会を中継するため、利用者が入力した検索条件（登録番号、法人番号、住所文字列等）は、応答の生成に必要な範囲で当該データ源へ送信されます。</p>

<h2>4. 保存期間</h2>
<ul>
<li>APIキー及びその識別情報（メールアドレスを含む）は、当該キーが有効な間及び運用上必要な期間、保存します。</li>
<li>濫用防止のためのハッシュ記録及び利用ログは、取得から1年間を上限に保存し、以後順次消去します。</li>
<li>個人事業者に係る公表情報は、前記のとおり保存しません。</li>
</ul>

<h2>5. 安全管理</h2>
<p>APIキーはハッシュ化して保存し、平文では保持しません。取得した情報の漏えい、滅失又は毀損の防止その他の安全管理のために必要な措置を講じます。</p>

<h2>6. 開示・訂正・削除等の請求／お問い合わせ</h2>
<p>利用者は、自己に関する情報の開示、訂正又は削除等を、下記の窓口に請求することができます。当方は、本人確認のうえ、法令の範囲で対応します。</p>

<h2>7. 本ポリシーの変更</h2>
<p>当方は、本ポリシーを随時変更することができます。変更後のポリシーは、本ページに掲示した時点から効力を生じます。</p>

<div class="meta">
<p class="muted">お問い合わせ窓口: <a href="mailto:${esc(contactEmail)}">${esc(contactEmail)}</a><br>
施行日: ${esc(LEGAL_EFFECTIVE_DATE)}</p>
</div>`;
  return shell("プライバシーポリシー", body, "/legal/privacy");
}

/**
 * 特定商取引法に基づく表記（課金前提の雛形）。
 * 現在は無料プランのみの提供につき通信販売に該当しないが、透明性のため先行整備する。
 * 事業者の実在情報（氏名・住所・電話番号）は有償プラン開始（M4）時に実値へ確定する（プレースホルダ）。
 */
function tokushoHtml(contactEmail: string): string {
  const body = `<h1>特定商取引法に基づく表記</h1>
<p class="muted">施行日: ${esc(LEGAL_EFFECTIVE_DATE)}</p>

<p>本表記は、特定商取引法に基づく通信販売の表示であり、有償プラン（提供開始時期は別途告知します）に適用されます。現在提供している無料プランは無償のため同法上の通信販売には該当しませんが、透明性のため本表記を先行して整備しています。有償プランの提供開始時に、事業者情報の実値を確定して掲載します。</p>

<h2>事業者情報</h2>
<ul>
<li><strong>販売事業者</strong>: 〔運営者の氏名又は名称：有償プラン開始時に確定〕</li>
<li><strong>運営統括責任者</strong>: 〔氏名：有償プラン開始時に確定〕</li>
<li><strong>所在地</strong>: 〔住所：有償プラン開始時に確定。ご請求があれば遅滞なく開示します〕</li>
<li><strong>電話番号</strong>: 〔電話番号：有償プラン開始時に確定。ご請求があれば遅滞なく開示します〕</li>
<li><strong>メールアドレス</strong>: <a href="mailto:${esc(contactEmail)}">${esc(contactEmail)}</a></li>
</ul>

<h2>取引条件</h2>
<ul>
<li><strong>販売価格</strong>: 有償プランの価格は各プランの案内ページに表示します（無料プランは0円）。</li>
<li><strong>商品代金以外の必要料金</strong>: インターネット接続に係る通信料等は利用者の負担となります。</li>
<li><strong>支払方法</strong>: クレジットカード等（有償プラン開始時に確定）。</li>
<li><strong>支払時期</strong>: 各プランの定めによります（有償プラン開始時に確定）。</li>
<li><strong>役務の提供時期</strong>: 所定の手続完了後、APIキーの有効化をもって提供を開始します。</li>
<li><strong>返品・キャンセル</strong>: 役務（API利用）の性質上、提供開始後の返金は原則として行いません（有償プラン開始時に確定）。</li>
<li><strong>動作環境</strong>: HTTP(S)クライアント、MCP対応クライアント等。</li>
</ul>

<div class="meta">
<p class="muted">お問い合わせ窓口: <a href="mailto:${esc(contactEmail)}">${esc(contactEmail)}</a><br>
施行日: ${esc(LEGAL_EFFECTIVE_DATE)}</p>
</div>`;
  return shell("特定商取引法に基づく表記", body, "/legal/tokusho");
}

/** 指定の法務文書のHTMLを返す。未知の doc は利用規約にフォールバックする。 */
export function legalPageHtml(doc: LegalDoc, contactEmail: string): string {
  switch (doc) {
    case "privacy":
      return privacyHtml(contactEmail);
    case "tokusho":
      return tokushoHtml(contactEmail);
    default:
      return termsHtml(contactEmail);
  }
}

/** 既知の法務文書スラッグかを判定する（ルーティング用）。 */
export function isLegalDoc(s: string): s is LegalDoc {
  return s === "terms" || s === "privacy" || s === "tokusho";
}
