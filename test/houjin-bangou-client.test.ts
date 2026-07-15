// 法人番号Web-APIクライアント（CSVパース・URL組立・エラー対応・フィクスチャ上流）
import { describe, expect, it } from "vitest";
import { HoujinBangouClient, parseCsvLine, parseHbCsv } from "../src/upstream/houjin_bangou";
import { fixtureFetch } from "../src/upstream/houjin_bangou_fixture";

const COLS = 30;

function csvLine(fields: string[]): string {
  return fields.map((f) => `"${f.replaceAll('"', '""')}"`).join(",");
}

function record(over: Record<number, string> = {}): string[] {
  const fields = Array.from({ length: COLS }, () => "");
  fields[0] = "1";
  fields[1] = "4010001234567";
  fields[6] = "ホウジンチェック株式会社";
  fields[23] = "1";
  for (const [i, v] of Object.entries(over)) fields[Number(i)] = v;
  return fields;
}

describe("CSVパース", () => {
  it("引用符・埋め込みカンマ・二重引用符エスケープを扱う", () => {
    expect(parseCsvLine('"a","b,c","d""e"')).toEqual(["a", "b,c", 'd"e']);
  });
  it("非引用フィールドも扱う", () => {
    expect(parseCsvLine("a,b,c")).toEqual(["a", "b", "c"]);
    expect(parseCsvLine("a,,c")).toEqual(["a", "", "c"]);
  });
  it("BOM付き・CRLF・ヘッダ部＋レコードをパースする", () => {
    const text = `\uFEFF${csvLine(["2026-07-05", "1", "1", "1"])}\r\n${csvLine(record())}\r\n`;
    const res = parseHbCsv(text);
    expect(res.lastUpdateDate).toBe("2026-07-05");
    expect(res.count).toBe(1);
    expect(res.divideNumber).toBe(1);
    expect(res.records).toHaveLength(1);
    expect(res.records[0]?.corporateNumber).toBe("4010001234567");
    expect(res.records[0]?.name).toBe("ホウジンチェック株式会社");
    expect(res.records[0]?.latest).toBe("1");
  });
  it("0件応答（ヘッダ部のみ）", () => {
    const res = parseHbCsv(`${csvLine(["2026-07-05", "0", "1", "1"])}\r\n`);
    expect(res.count).toBe(0);
    expect(res.records).toEqual([]);
  });
  it("列数不一致はUPSTREAM_UNAVAILABLE", () => {
    const text = `${csvLine(["2026-07-05", "1", "1", "1"])}\r\n"a","b","c"\r\n`;
    expect(() => parseHbCsv(text)).toThrowError(/予期しないCSV形式/);
  });
});

describe("URL組立（fetch注入で検証）", () => {
  async function capture(run: (c: HoujinBangouClient) => Promise<unknown>): Promise<URL> {
    let captured: URL | null = null;
    const fetchFn: typeof fetch = async (input) => {
      captured = new URL(String(input));
      return new Response(`${csvLine(["2026-07-05", "0", "1", "1"])}\r\n`);
    };
    await run(new HoujinBangouClient("1234567890123", fetchFn));
    if (!captured) throw new Error("fetch未呼び出し");
    return captured;
  }

  it("findByNumber: /4/num・id・type=02・number・history", async () => {
    const url = await capture((c) => c.findByNumber(["4010001234567", "7000012050002"], true));
    expect(url.pathname).toBe("/4/num");
    expect(url.searchParams.get("id")).toBe("1234567890123");
    expect(url.searchParams.get("type")).toBe("02");
    expect(url.searchParams.get("number")).toBe("4010001234567,7000012050002");
    expect(url.searchParams.get("history")).toBe("1");
  });
  it("searchByName: /4/name・mode/target既定・address・close=0", async () => {
    const url = await capture((c) =>
      c.searchByName({ name: "テスト", address: "13101", includeClosed: false }),
    );
    expect(url.pathname).toBe("/4/name");
    expect(url.searchParams.get("name")).toBe("テスト");
    expect(url.searchParams.get("mode")).toBe("2");
    expect(url.searchParams.get("target")).toBe("1");
    expect(url.searchParams.get("address")).toBe("13101");
    expect(url.searchParams.get("close")).toBe("0");
  });
  it("11件以上の番号指定はINVALID_ARGUMENT", async () => {
    const c = new HoujinBangouClient("1234567890123", async () => new Response(""));
    await expect(c.findByNumber(Array(11).fill("4010001234567"), false)).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
  });
});

describe("エラー対応（実エラー形式はトークン取得後に実測確認）", () => {
  function clientWithStatus(status: number): HoujinBangouClient {
    return new HoujinBangouClient("id", async () => new Response("err", { status }));
  }
  it("400はINVALID_ARGUMENT", async () => {
    await expect(clientWithStatus(400).findByNumber(["1"], false)).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
  });
  it("403はUPSTREAM_UNAVAILABLE（再試行不可）", async () => {
    await expect(clientWithStatus(403).findByNumber(["1"], false)).rejects.toMatchObject({
      code: "UPSTREAM_UNAVAILABLE",
      retryable: false,
    });
  });
  it("429はUPSTREAM_RATE_LIMITED", async () => {
    await expect(clientWithStatus(429).findByNumber(["1"], false)).rejects.toMatchObject({
      code: "UPSTREAM_RATE_LIMITED",
      retryable: true,
    });
  });
  it("500はUPSTREAM_UNAVAILABLE（再試行可）", async () => {
    await expect(clientWithStatus(500).findByNumber(["1"], false)).rejects.toMatchObject({
      code: "UPSTREAM_UNAVAILABLE",
      retryable: true,
    });
  });
  it("接続失敗はUPSTREAM_UNAVAILABLE（再試行可）", async () => {
    const c = new HoujinBangouClient("id", async () => {
      throw new Error("network down");
    });
    await expect(c.findByNumber(["1"], false)).rejects.toMatchObject({
      code: "UPSTREAM_UNAVAILABLE",
      retryable: true,
    });
  });
});

describe("フィクスチャ上流（クライアント経由で貫通）", () => {
  const client = new HoujinBangouClient("0000000000000", fixtureFetch);

  it("/num: 番号指定で最新レコードを返す", async () => {
    const res = await client.findByNumber(["4010001234567"], false);
    expect(res.count).toBe(1);
    expect(res.records[0]?.name).toBe("ホウジンチェック株式会社");
  });
  it("/num: history=1で履歴レコードを含む", async () => {
    const withHistory = await client.findByNumber(["7018009012345"], true);
    expect(withHistory.records).toHaveLength(2);
    const latestOnly = await client.findByNumber(["7018009012345"], false);
    expect(latestOnly.records).toHaveLength(1);
    expect(latestOnly.records[0]?.name).toBe("株式会社ニューホライズン");
  });
  it("/num: 未収録番号は0件", async () => {
    const res = await client.findByNumber(["9099999999999"], false);
    expect(res.count).toBe(0);
  });
  it("/name: 部分一致・名称昇順→法人番号昇順で返す", async () => {
    const res = await client.searchByName({ name: "テスト" });
    expect(res.records.map((r) => r.name)).toEqual([
      "テスト工業株式会社",
      "テスト株式会社",
      "株式会社テストシステム",
    ]);
  });
  it("/name: かな・全半角のあいまい照合（target=1相当）", async () => {
    const res = await client.searchByName({ name: "ほうじんちぇっく" });
    expect(res.records).toHaveLength(1);
    expect(res.records[0]?.corporateNumber).toBe("4010001234567");
  });
  it("/name: addressで絞り込む", async () => {
    const res = await client.searchByName({ name: "テスト", address: "13" });
    expect(res.records.map((r) => r.prefectureCode)).toEqual(["13", "13"]);
  });
  it("/name: close=0で閉鎖法人を除外する", async () => {
    const withClosed = await client.searchByName({ name: "さくら商店" });
    expect(withClosed.count).toBe(1);
    const activeOnly = await client.searchByName({ name: "さくら商店", includeClosed: false });
    expect(activeOnly.count).toBe(0);
  });
});
