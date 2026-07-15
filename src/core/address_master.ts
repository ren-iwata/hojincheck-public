// 住所マスターの提供層（normalize_address・REQ-004）
// 上流切替はD-025と同思想: production=R2（未同期はUPSTREAM_UNAVAILABLE）／
// development=同梱フィクスチャ（実マスターの収録地域限定抜粋・mock=true＋noticesで明示）。
// データの正: ABR町字マスター＋日本郵便郵便番号データ（再生成: npm run sync:address）
import fixtureData from "../data/address_fixture.json";
import { type Env, resolveEnvironment } from "../env";
import { ToolError } from "./envelope";

/** 町字エントリ（シャードJSONのタプル形式）: [machiaza_id, type, 大字・町名, 丁目番号(0=なし), 丁目名, 大字カナ] */
export type TownTuple = readonly [string, number, string, number, string, string];

/** 郵便番号エントリ: [7桁郵便番号, ken_all町域字面] */
export type ZipTuple = readonly [string, string];

export interface CityMaster {
  lg: string;
  county: string;
  city: string;
  ward: string;
  towns: readonly TownTuple[];
  zips: readonly ZipTuple[];
}

interface PrefShard {
  pref_code: string;
  cities: CityMaster[];
}

export interface AddressMasterMeta {
  /** 公式配布からの取得日時（鮮度メタ・REQ-007） */
  fetched_at: string;
  abr: { url: string; file_date: string };
  kenall: { url: string; file_date: string };
}

/** 郵便番号→[lg_code, ken_all町域字面][]（逆引き） */
export type ZipEntries = readonly (readonly [string, string])[];

export interface AddressMaster {
  /** trueならフィクスチャ（収録地域限定）。notices・resultで明示する */
  readonly mock: boolean;
  meta(): Promise<AddressMasterMeta>;
  getCityMaster(lgCode: string): Promise<CityMaster | null>;
  getZipEntries(zip7: string): Promise<ZipEntries | null>;
}

export const ADDRESS_MOCK_NOTICE =
  "開発環境のフィクスチャ住所マスターによる応答です（収録地域限定: 千代田区・横浜市中区・余市郡余市町・京都市中京区・府中市（東京都/広島県））。";

// ---- フィクスチャ実装（development既定） ----

interface FixtureData {
  meta: AddressMasterMeta & { generated_at: string };
  prefs: Record<string, PrefShard>;
  zip_index: Record<string, [string, string][]>;
}

const fixture = fixtureData as unknown as FixtureData;

class FixtureAddressMaster implements AddressMaster {
  readonly mock = true;
  async meta(): Promise<AddressMasterMeta> {
    return fixture.meta;
  }
  async getCityMaster(lgCode: string): Promise<CityMaster | null> {
    const shard = fixture.prefs[lgCode.slice(0, 2)];
    return shard?.cities.find((c) => c.lg === lgCode) ?? null;
  }
  async getZipEntries(zip7: string): Promise<ZipEntries | null> {
    return fixture.zip_index[zip7] ?? null;
  }
}

// ---- R2実装（production。マスターは npm run sync:address の生成物をR2へ配置） ----

const R2_PREFIX = "address";
/** アイソレート内キャッシュのTTL（月次同期のため6時間で十分に新鮮） */
const R2_CACHE_TTL_MS = 6 * 3600 * 1000;

const r2Cache = new Map<string, { data: unknown; at: number }>();

class R2AddressMaster implements AddressMaster {
  readonly mock = false;
  constructor(private readonly bucket: R2Bucket) {}

  private async getJson<T>(path: string): Promise<T | null> {
    const hit = r2Cache.get(path);
    if (hit && Date.now() - hit.at < R2_CACHE_TTL_MS) return hit.data as T;
    const obj = await this.bucket.get(`${R2_PREFIX}/${path}`);
    if (!obj) return null;
    const data = (await obj.json()) as T;
    r2Cache.set(path, { data, at: Date.now() });
    return data;
  }

  async meta(): Promise<AddressMasterMeta> {
    const meta = await this.getJson<AddressMasterMeta>("meta.json");
    if (!meta) {
      throw new ToolError(
        "UPSTREAM_UNAVAILABLE",
        "住所マスターが未同期です（R2に meta.json がありません。sync:address の生成物を配置してください）",
        true,
      );
    }
    return meta;
  }

  async getCityMaster(lgCode: string): Promise<CityMaster | null> {
    const shard = await this.getJson<PrefShard>(`pref/${lgCode.slice(0, 2)}.json`);
    if (!shard) {
      throw new ToolError(
        "UPSTREAM_UNAVAILABLE",
        `住所マスターの都道府県シャードがありません（pref/${lgCode.slice(0, 2)}.json）`,
        true,
      );
    }
    return shard.cities.find((c) => c.lg === lgCode) ?? null;
  }

  async getZipEntries(zip7: string): Promise<ZipEntries | null> {
    const shard = await this.getJson<{ zips: Record<string, [string, string][]> }>(
      `zip/${zip7.slice(0, 2)}.json`,
    );
    return shard?.zips[zip7] ?? null;
  }
}

// ---- ファクトリ（D-025と同思想の自動切替） ----

export function createAddressMaster(env: Env): AddressMaster {
  const source = env.ADDRESS_MASTER_SOURCE;
  const useR2 =
    source === "r2" || (source !== "fixture" && resolveEnvironment(env) === "production");
  if (!useR2) return new FixtureAddressMaster();
  if (!env.MASTERS) {
    throw new ToolError(
      "UPSTREAM_UNAVAILABLE",
      "住所マスターのR2バケット（MASTERS）が未設定です",
      false,
    );
  }
  return new R2AddressMaster(env.MASTERS);
}
