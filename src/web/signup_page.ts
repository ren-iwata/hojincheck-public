// 無料APIキー自己申込ページ（T-204）。Workers上の最小・自己完結HTML（外部リソース依存なし）。
// フォーム送信は fetch で POST /signup（JSON）を叩き、返ったキーを一度だけ表示する。
// 利用規約・プライバシーは正式文書が未確定のため「準備中」を明示（T-208依存・(仮)接続）。

export interface SignupPageOptions {
  dailyLimit: number;
  contactEmail: string;
  /** 利用規約URL（未確定時は "#" 等のプレースホルダ） */
  termsUrl: string;
  privacyUrl: string;
  /** 文書が未確定なら「準備中」を表示する */
  legalPending: boolean;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );
}

/**
 * 自己申込の受付停止ページ（T-206ゲートOFF時）。法務文書（T-208）確定までフォームを出さず、
 * 利用規約なしでの公開受付を防ぐ。フォーム・キー発行導線は一切含めない。
 */
export function signupClosedPageHtml(contactEmail: string): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>HojinCheck — 無料APIキー発行（準備中）</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.6;
    max-width: 640px; margin: 0 auto; padding: 24px; }
  h1 { font-size: 1.4rem; }
  .card { border: 1px solid rgba(128,128,128,.35); border-radius: 10px; padding: 20px; margin-top: 16px; }
  .muted { color: rgba(128,128,128,1); font-size: .9rem; }
</style>
</head>
<body>
  <h1>HojinCheck — 無料APIキー発行</h1>
  <div class="card">
    <p>無料APIキーの自己申込は現在<strong>準備中</strong>です（受付を一時停止しています）。</p>
    <p class="muted">利用規約・プライバシーポリシーの正式版公開後に受付を開始します。
    お問い合わせ: <a href="mailto:${esc(contactEmail)}">${esc(contactEmail)}</a></p>
  </div>
</body>
</html>`;
}

/**
 * 自動防御=段階②（SIGNUP自動閉鎖・T-403）時の一時停止ページ。フォーム・キー発行導線は含めない。
 * 準備中（signupClosedPageHtml）と区別し、時間をおいた再訪を案内する。
 */
export function signupSuspendedPageHtml(contactEmail: string): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>HojinCheck — 無料APIキー発行（一時停止中）</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.6;
    max-width: 640px; margin: 0 auto; padding: 24px; }
  h1 { font-size: 1.4rem; }
  .card { border: 1px solid rgba(128,128,128,.35); border-radius: 10px; padding: 20px; margin-top: 16px; }
  .muted { color: rgba(128,128,128,1); font-size: .9rem; }
</style>
</head>
<body>
  <h1>HojinCheck — 無料APIキー発行</h1>
  <div class="card">
    <p>無料APIキーの自己申込は、異常なアクセスの検知により<strong>一時停止中</strong>です。</p>
    <p class="muted">時間をおいて再度お試しください（自動的に再開されます）。
    お急ぎの場合のお問い合わせ: <a href="mailto:${esc(contactEmail)}">${esc(contactEmail)}</a></p>
  </div>
</body>
</html>`;
}

export function signupPageHtml(opts: SignupPageOptions): string {
  const pending = opts.legalPending ? "（<strong>準備中</strong>）" : "";
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>HojinCheck — 無料APIキー発行</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.6;
    max-width: 640px; margin: 0 auto; padding: 24px; }
  h1 { font-size: 1.4rem; }
  .card { border: 1px solid rgba(128,128,128,.35); border-radius: 10px; padding: 20px; margin-top: 16px; }
  label { display: block; font-weight: 600; margin-top: 14px; }
  input[type=email], input[type=text] { width: 100%; padding: 8px; box-sizing: border-box;
    border: 1px solid rgba(128,128,128,.5); border-radius: 6px; font-size: 1rem; background: transparent; color: inherit; }
  .agree { display: flex; align-items: flex-start; gap: 8px; margin-top: 16px; font-weight: 400; }
  button { margin-top: 18px; padding: 10px 18px; font-size: 1rem; border-radius: 6px; cursor: pointer;
    border: 0; background: #2563eb; color: #fff; }
  button:disabled { opacity: .5; cursor: not-allowed; }
  .muted { color: rgba(128,128,128,1); font-size: .9rem; }
  .keybox { font-family: ui-monospace, monospace; word-break: break-all; padding: 12px;
    border: 1px dashed #2563eb; border-radius: 6px; margin: 10px 0; }
  .warn { color: #b45309; font-weight: 600; }
  .err { color: #dc2626; font-weight: 600; margin-top: 12px; }
  .hidden { display: none; }
</style>
</head>
<body>
  <h1>HojinCheck — 無料APIキー発行</h1>
  <p class="muted">日本の法人番号・適格請求書登録番号・法人プロファイル・住所正規化・営業日計算のMCP/REST API。
  無料プランは <strong>1日 ${opts.dailyLimit} リクエスト</strong>までご利用いただけます。</p>

  <div class="card" id="form-card">
    <form id="signup-form">
      <label for="email">メールアドレス <span class="muted">（必須・キーの識別に使用）</span></label>
      <input type="email" id="email" name="email" required autocomplete="email" placeholder="you@example.com">

      <label for="purpose">利用目的 <span class="muted">（任意）</span></label>
      <input type="text" id="purpose" name="purpose" maxlength="200" placeholder="例: 請求書の登録番号確認">

      <label class="agree">
        <input type="checkbox" id="agree" name="agree">
        <span><a href="${esc(opts.termsUrl)}" target="_blank" rel="noopener">利用規約</a>${pending}
        および<a href="${esc(opts.privacyUrl)}" target="_blank" rel="noopener">プライバシーポリシー</a>${pending}に同意します。</span>
      </label>

      <button type="submit" id="submit-btn">無料キーを発行</button>
    </form>
    <p id="error" class="err hidden"></p>
    <p class="muted" style="margin-top:16px">お問い合わせ: <a href="mailto:${esc(opts.contactEmail)}">${esc(opts.contactEmail)}</a></p>
  </div>

  <div class="card hidden" id="result-card">
    <p>発行しました。以下がAPIキーです。</p>
    <div class="keybox" id="key-value"></div>
    <p class="warn">このキーは一度だけ表示されます。安全な場所に保管してください（再表示・復旧はできません）。</p>
    <p class="muted">利用方法: HTTPヘッダ <code>Authorization: Bearer &lt;キー&gt;</code> を付けて
    <code>/v1/{tool}</code> または <code>/mcp</code> を呼び出します。無料プラン=1日 <span id="limit"></span> リクエスト。</p>
    <button type="button" id="copy-btn">キーをコピー</button>
  </div>

<script>
  const form = document.getElementById('signup-form');
  const errEl = document.getElementById('error');
  const btn = document.getElementById('submit-btn');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.classList.add('hidden');
    btn.disabled = true;
    try {
      const res = await fetch('/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: document.getElementById('email').value,
          purpose: document.getElementById('purpose').value,
          agree: document.getElementById('agree').checked,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        errEl.textContent = (data && data.error && data.error.message) || '発行に失敗しました。';
        errEl.classList.remove('hidden');
        btn.disabled = false;
        return;
      }
      document.getElementById('key-value').textContent = data.api_key;
      document.getElementById('limit').textContent = data.daily_limit;
      document.getElementById('form-card').classList.add('hidden');
      document.getElementById('result-card').classList.remove('hidden');
      document.getElementById('copy-btn').addEventListener('click', () => {
        navigator.clipboard && navigator.clipboard.writeText(data.api_key);
      });
    } catch (_e) {
      errEl.textContent = '通信エラーが発生しました。時間をおいて再試行してください。';
      errEl.classList.remove('hidden');
      btn.disabled = false;
    }
  });
</script>
</body>
</html>`;
}
