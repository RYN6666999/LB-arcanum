#!/usr/bin/env bun
/**
 * GBrain × Obsidian × 平台實況 三層真理對帳腳本
 *
 * 用法：
 *   bun run scripts/reconcile-state.ts          # 預設唯讀，輸出差異與衝突清單
 *   bun run scripts/reconcile-state.ts --sync   # 單向將平台／GBrain 已確認項目同步勾選至 iCloud Todolist
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HOME = homedir();
const ENV_PATH = join(HOME, ".config/ig-auto-publish/.env");
const ICLOUD_TODOLIST_PATH = join(
  HOME,
  "Library/Mobile Documents/iCloud~md~obsidian/Documents/Fun/【戰略計畫todolist】天天更新 做完砍掉.md"
);
const LARK_BACKUP_TABLE_ID = "tbltjFG8DtAlS9WW";
const CHANNELS = ["35退休", "不要學", "一分力"] as const;

type ChannelName = (typeof CHANNELS)[number];

interface ChannelState {
  name: ChannelName;
  handle: string;
  ig_avatar_bio_done: boolean;
  threads_avatar_bio_done: boolean;
  ig_first_post_done: boolean;
  ig_first_post_url: string;
  backup_active: boolean;
}

interface PlatformTruth {
  larkBackupCount: number | null;
  larkLatestUrl: string | null;
  larkError?: string;
  igUsername: string | null;
  igMediaCount: number | null;
  igError?: string;
}

function parseEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function runGbrainGet(slug: string): string {
  const proc = Bun.spawnSync(["gbrain", "get", slug], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`gbrain get ${slug} failed: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString();
}

function parseFrontmatter(md: string): Record<string, string | boolean> {
  const match = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const result: Record<string, string | boolean> = {};
  if (!match) return result;
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_]+):\s*(.+)$/);
    if (!kv) continue;
    const [, k, rawV] = kv;
    const v = rawV.trim().replace(/^["']|["']$/g, "");
    if (v === "true") result[k] = true;
    else if (v === "false") result[k] = false;
    else result[k] = v;
  }
  return result;
}

async function fetchPlatformTruth(
  env: Record<string, string>
): Promise<PlatformTruth> {
  const truth: PlatformTruth = {
    larkBackupCount: null,
    larkLatestUrl: null,
    igUsername: null,
    igMediaCount: null,
  };

  // 1. Lark Base 備份庫（35退休）
  const domain = env.LARK_DOMAIN || "https://open.larksuite.com";
  if (env.LARK_APP_ID && env.LARK_APP_SECRET && env.LARK_APP_TOKEN) {
    try {
      const tokenRes = await fetch(
        `${domain}/open-apis/auth/v3/tenant_access_token/internal`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            app_id: env.LARK_APP_ID,
            app_secret: env.LARK_APP_SECRET,
          }),
        }
      );
      const tokenData = (await tokenRes.json()) as {
        code: number;
        tenant_access_token?: string;
        msg?: string;
      };
      if (tokenData.code !== 0 || !tokenData.tenant_access_token) {
        throw new Error(tokenData.msg || "無法取得 tenant_access_token");
      }
      const searchRes = await fetch(
        `${domain}/open-apis/bitable/v1/apps/${env.LARK_APP_TOKEN}/tables/${LARK_BACKUP_TABLE_ID}/records/search?page_size=50`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokenData.tenant_access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        }
      );
      const searchData = (await searchRes.json()) as {
        code: number;
        msg?: string;
        data?: {
          items?: Array<{
            fields?: Record<string, unknown>;
          }>;
        };
      };
      if (searchData.code !== 0) {
        throw new Error(searchData.msg || "Lark Bitable 查詢失敗");
      }
      const validItems = (searchData.data?.items || []).filter(
        (item) => item.fields && Object.keys(item.fields).length > 0
      );
      truth.larkBackupCount = validItems.length;
      const latest = validItems[validItems.length - 1];
      const urlField = latest?.fields?.["原貼文網址"] as
        | { link?: string }
        | undefined;
      truth.larkLatestUrl = urlField?.link || null;
    } catch (err) {
      truth.larkError = err instanceof Error ? err.message : String(err);
    }
  } else {
    truth.larkError = "缺少 LARK_APP_ID / LARK_APP_SECRET / LARK_APP_TOKEN";
  }

  // 2. Meta Graph API（@35tuixiu）
  if (env.IG_ACCOUNT_ID && env.IG_ACCESS_TOKEN) {
    try {
      const igRes = await fetch(
        `https://graph.facebook.com/v21.0/${env.IG_ACCOUNT_ID}?fields=username,media_count&access_token=${encodeURIComponent(
          env.IG_ACCESS_TOKEN
        )}`
      );
      const igData = (await igRes.json()) as {
        username?: string;
        media_count?: number;
        error?: { message?: string };
      };
      if (igData.error) {
        throw new Error(igData.error.message || "Meta Graph API 錯誤");
      }
      truth.igUsername = igData.username || null;
      truth.igMediaCount =
        typeof igData.media_count === "number" ? igData.media_count : null;
    } catch (err) {
      truth.igError = err instanceof Error ? err.message : String(err);
    }
  } else {
    truth.igError = "缺少 IG_ACCOUNT_ID / IG_ACCESS_TOKEN";
  }

  return truth;
}

interface TodolistChecks {
  post35Done: boolean | null;
  postDontLearnDone: boolean | null;
  post1PctDone: boolean | null;
}

function inspectTodolist(content: string): TodolistChecks {
  const lines = content.split(/\r?\n/);
  let currentChannel: ChannelName | null = null;
  const checks: TodolistChecks = {
    post35Done: null,
    postDontLearnDone: null,
    post1PctDone: null,
  };

  for (const line of lines) {
    if (line.includes("[[35退休]]")) currentChannel = "35退休";
    else if (line.includes("[[不要學]]")) currentChannel = "不要學";
    else if (line.includes("[[一分力]]")) currentChannel = "一分力";
    else if (line.startsWith("### ")) currentChannel = null;

    if (currentChannel && line.includes("發布第一篇開局文")) {
      const checked = /^\s*-\s*\[x\]/i.test(line);
      if (currentChannel === "35退休") checks.post35Done = checked;
      if (currentChannel === "不要學") checks.postDontLearnDone = checked;
      if (currentChannel === "一分力") checks.post1PctDone = checked;
    }
  }
  return checks;
}

function syncTodolist(
  content: string,
  channels: Record<ChannelName, ChannelState>
): { updated: string; changes: string[] } {
  const lines = content.split(/\r?\n/);
  let currentChannel: ChannelName | null = null;
  const changes: string[] = [];

  const nextLines = lines.map((line) => {
    if (line.includes("[[35退休]]")) currentChannel = "35退休";
    else if (line.includes("[[不要學]]")) currentChannel = "不要學";
    else if (line.includes("[[一分力]]")) currentChannel = "一分力";
    else if (line.startsWith("### ")) currentChannel = null;

    if (
      currentChannel &&
      line.includes("發布第一篇開局文") &&
      /^\s*-\s*\[ \]/.test(line) &&
      channels[currentChannel].ig_first_post_done
    ) {
      changes.push(`Todolist 勾選「${currentChannel}：發布第一篇開局文」`);
      return line.replace("- [ ]", "- [x]");
    }
    return line;
  });

  return { updated: nextLines.join("\n"), changes };
}

async function main() {
  const doSync = process.argv.includes("--sync");
  const jsonOut = process.argv.includes("--json");
  const env = parseEnvFile(ENV_PATH);
  const conflicts: string[] = [];

  // 1. 檢查 gbrain/now 行數守則與垃圾桶／Canary 狀態
  const nowContent = runGbrainGet("gbrain/now");
  const nowLineCount = nowContent.trimEnd().split(/\r?\n/).length;
  if (nowLineCount > 30) {
    conflicts.push(`gbrain/now 目前 ${nowLineCount} 行，超過 30 行上限`);
  }
  const trashContent = runGbrainGet("gbrain/trash");
  const trashPendingCount = (trashContent.match(/^- \[ \] /gm) || []).length;

  // 2. 讀取 GBrain 頻道頁結構化狀態
  const channels = {} as Record<ChannelName, ChannelState>;
  for (const name of CHANNELS) {
    const md = runGbrainGet(`media/channels/${name}`);
    const fm = parseFrontmatter(md);
    channels[name] = {
      name,
      handle: String(fm.handle || ""),
      ig_avatar_bio_done: Boolean(fm.ig_avatar_bio_done),
      threads_avatar_bio_done: Boolean(fm.threads_avatar_bio_done),
      ig_first_post_done: Boolean(fm.ig_first_post_done),
      ig_first_post_url: String(fm.ig_first_post_url || ""),
      backup_active: Boolean(fm.backup_active),
    };
  }

  // 3. 讀取外部平台實況（Lark + Meta Graph API）
  const platform = await fetchPlatformTruth(env);

  // 比對平台實況 vs GBrain（35退休）
  const hasPlatformPost35 =
    (platform.larkBackupCount !== null && platform.larkBackupCount > 0) ||
    (platform.igMediaCount !== null && platform.igMediaCount > 0);
  if (hasPlatformPost35 && !channels["35退休"].ig_first_post_done) {
    conflicts.push(
      `平台實況顯示 @35tuixiu 已有貼文（Lark=${platform.larkBackupCount}, IG=${platform.igMediaCount}），但 GBrain ig_first_post_done 為 false`
    );
  }

  // 4. 讀取 iCloud Obsidian Todolist 真身
  if (!existsSync(ICLOUD_TODOLIST_PATH)) {
    conflicts.push(`找不到 iCloud Todolist 真身：${ICLOUD_TODOLIST_PATH}`);
  } else {
    const todoRaw = readFileSync(ICLOUD_TODOLIST_PATH, "utf8");
    const checks = inspectTodolist(todoRaw);

    if (channels["35退休"].ig_first_post_done && checks.post35Done === false) {
      conflicts.push(
        "衝突：GBrain 與平台實況皆確認「35退休」已發開局文，但 iCloud Todolist 仍未勾選 [ ]"
      );
    }
    if (
      channels["不要學"].ig_first_post_done &&
      checks.postDontLearnDone === false
    ) {
      conflicts.push(
        "衝突：GBrain 顯示「不要學」已發開局文，但 iCloud Todolist 仍未勾選 [ ]"
      );
    }
    if (channels["一分力"].ig_first_post_done && checks.post1PctDone === false) {
      conflicts.push(
        "衝突：GBrain 顯示「一分力」已發開局文，但 iCloud Todolist 仍未勾選 [ ]"
      );
    }

    let syncChanges: string[] = [];
    if (doSync && conflicts.length > 0) {
      const { updated, changes } = syncTodolist(todoRaw, channels);
      if (changes.length > 0) {
        writeFileSync(ICLOUD_TODOLIST_PATH, updated, "utf8");
        syncChanges = changes;
      }
    }

    if (jsonOut) {
      console.log(
        JSON.stringify({
          nowLineCount,
          trashPendingCount,
          platform,
          channels,
          todolistChecks: checks,
          conflicts,
          syncChanges,
        })
      );
      return;
    }

    // 輸出報告
    console.log("=== GBrain × Obsidian × 平台實況 三層真理對帳報告 ===");
    console.log(
      `gbrain/now 行數：${nowLineCount} / 30｜垃圾桶待審核（gbrain/trash）：${trashPendingCount} 筆`
    );
    console.log(
      `Lark 備份庫（35退休）：${
        platform.larkError
          ? `錯誤 (${platform.larkError})`
          : `${platform.larkBackupCount} 筆紀錄${
              platform.larkLatestUrl ? `｜最新：${platform.larkLatestUrl}` : ""
            }`
      }`
    );
    console.log(
      `Meta Graph API（@${platform.igUsername || "35tuixiu"}）：${
        platform.igError
          ? `錯誤 (${platform.igError})`
          : `media_count=${platform.igMediaCount}`
      }`
    );
    console.log("");
    for (const name of CHANNELS) {
      const c = channels[name];
      console.log(
        `- ${name} (${c.handle})｜IG頭像Bio:${c.ig_avatar_bio_done ? "✅" : "⬜"}｜Threads:${
          c.threads_avatar_bio_done ? "✅" : "⬜"
        }｜開局文:${c.ig_first_post_done ? "✅" : "⬜"}｜備份:${
          c.backup_active ? "✅" : "⬜"
        }`
      );
    }
    console.log("");

    if (conflicts.length === 0) {
      console.log("🟢 狀態一致：無衝突。");
    } else {
      console.log(`🔴 發現 ${conflicts.length} 項衝突：`);
      for (const item of conflicts) {
        console.log(`  - ${item}`);
      }
      if (doSync) {
        if (syncChanges.length > 0) {
          console.log("\n✅ 已執行 --sync 單向同步：");
          for (const ch of syncChanges) console.log(`  - ${ch}`);
        } else {
          console.log("\nℹ️ --sync 無可自動勾選的項目。");
        }
      } else {
        console.log("\n💡 提示：確認無誤後可執行 `bun run scripts/reconcile-state.ts --sync` 單向勾選 Todolist。");
      }
    }
  }
}

main().catch((err) => {
  console.error("對帳腳本執行失敗：", err);
  process.exit(1);
});
