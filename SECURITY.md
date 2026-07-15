# Security Policy / セキュリティポリシー

## Reporting a vulnerability

Please report vulnerabilities **privately** to the operator contact email listed on the
service's public pages: <https://hojincheck.com/legal/privacy> ("お問い合わせ窓口" /
operator contact). Please do **not** open a public GitHub issue for security problems.

When reporting, please include:

- The affected endpoint or tool (e.g. `/mcp`, `/v1/{tool}`, `/a2a/v1`, `/signup`)
- Steps to reproduce
- The impact you believe it has

We will respond as promptly as we can. Please allow reasonable time for a fix before
any public disclosure.

## Scope

- The hosted service at `https://hojincheck.com` (and its `*.workers.dev` alias)
- The code in this repository

Out of scope: the upstream Japanese government APIs and master-data services themselves,
and volumetric denial-of-service findings.

## Supported versions

The hosted service always runs the latest deployed revision. This repository is a
milestone-synced public mirror of the operational repository; only the latest state of
the default branch is supported.

---

## 脆弱性の報告（日本語）

脆弱性は、公開ページ <https://hojincheck.com/legal/privacy> に記載の「お問い合わせ窓口」
メールアドレス宛に**非公開で**ご報告ください。セキュリティ問題を公開のGitHub Issueに
起票することはお控えください。対象エンドポイント・再現手順・想定される影響を添えて
いただけると助かります。修正まで合理的な猶予をお願いします。
