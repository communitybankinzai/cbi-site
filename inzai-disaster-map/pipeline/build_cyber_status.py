"""通信・金融・サイバーの画面（?mode=cyber）に出す公的情報を、cyber-status.json に書く。

自動で取るのは、公式のRSS・公開資料がある4件だけ（2026-11-02 事業主決定。ドコモ・金融庁は規約調査のあとに追加）。
ほかの事業者・団体のページは地図の画面にリンクを置くだけで取らない（JPX は「二次利用・再配信不可」、各社・NICTER は許可の記載なし）。
  - NTTドコモ「重要なお知らせ（通信障害等）」RSS … 見出し・日付・リンクだけ。
  - 金融庁の新着情報RSS … 障害・サイバー・不正に関する見出しだけを拾って積む（出典は PDL1.0 の形式で画面に明記）。
  - JPCERT/CC の注意喚起・緊急報告（RSS 1.0）… 見出し・日付・リンクだけを持つ（本文は写さない）。
  - 総務省「電気通信事故の発生状況」… 年度ごとの報道資料（PDF）の題名・公表日・リンクと、個々の事故の一覧（Excel・openpyxl が要る）から
    発生が新しい事故の 事業者名・発生日時・継続時間・影響利用者数・障害内容・発生要因・参考資料のリンク を持つ（PDF の中身は読まない）。

2026-12-24 から、携帯4社の通信障害（carriers・中身は carrier_watch.py）と、総務省の報道資料一覧にある
電気通信の事故・行政指導の発表（soumuPress）も書く。携帯は毎回読み、ほかの情報源は前回の確認から
OTHERS_MINUTES 分たつまで読まない（定期実行は15分ごと・公的サイトを読む回数は増やさない）。

取れなかった情報源は前回の値を残し、ok=false と error を付ける（画面は「取得できません」と出す。古い値を最新に見せない）。
標準ライブラリだけで動く。使い方: python pipeline/build_cyber_status.py [--out cyber-status.json]
（携帯の報道の新着一覧は CARRIER_NEWS=1 のときだけ読む。読む先と、各社の決まりの確認結果は carrier_watch.py の NEWS_FEEDS）
"""
import argparse
import json
import os
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone, timedelta
from pathlib import Path

import carrier_watch

JST = timezone(timedelta(hours=9))
UA = "CBI-disaster-map/1.0 (+https://communitybankinzai.github.io/cbi-site/inzai-disaster-map/)"
JPCERT_RSS = "https://www.jpcert.or.jp/rss/jpcert.rdf"
SOUMU_PAGE = "https://www.soumu.go.jp/menu_seisaku/ictseisaku/net_anzen/jiko/result.html"
SOUMU_BASE = "https://www.soumu.go.jp"
JPCERT_KEEP = 8      # 画面に出す件数
SOUMU_KEEP = 3
INCIDENT_KEEP = 8    # 画面に出す事故の件数（発生が新しい順）
DOCOMO_RSS = "https://www.docomo.ne.jp/info/rss/network.rdf"
FSA_RSS = "https://www.fsa.go.jp/fsaNewsListAll_rss2.xml"
DOCOMO_KEEP = 6
FSA_KEEP = 8
FSA_KEEP_DAYS = 180  # 金融庁の拾った見出しを残す日数
HEARTBEAT_HOURS = 6  # 変化がなくても、この時間ごとには確認時刻を書き直す
OTHERS_MINUTES = 170  # 携帯以外の情報源を読み直す間隔（もとの3時間ごとに合わせる）
SOUMU_PRESS = "https://www.soumu.go.jp/menu_news/s-news/index.html"
SOUMU_PRESS_TOPIC = re.compile(r"電気通信事故|通信障害|電気通信.{0,12}重大な事故")
SOUMU_PRESS_KEEP = 5
SOUMU_PRESS_KEEP_DAYS = 180

NS = {
    "rss": "http://purl.org/rss/1.0/",
    "rdf": "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
    "dc": "http://purl.org/dc/elements/1.1/",
}


def now_iso():
    return datetime.now(JST).isoformat(timespec="seconds")


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as res:
        return res.read()


def read_jpcert():
    root = ET.fromstring(fetch(JPCERT_RSS))
    items = []
    for node in root.findall("rss:item", NS):
        title = (node.findtext("rss:title", "", NS) or "").strip()
        link = (node.findtext("rss:link", "", NS) or "").strip()
        date = (node.findtext("dc:date", "", NS) or "").strip()
        m = re.match(r"^(注意喚起|緊急報告)\s*[:：]\s*(.+)$", title)
        if not m or not link.startswith("https://www.jpcert.or.jp/"):
            continue   # Weekly Report などは出さない
        body = m.group(2).strip()
        state = ""
        sm = re.search(r"\s*[（(](公開|更新)[）)]\s*$", body)
        if sm:
            state = sm.group(1)
            body = body[:sm.start()].strip()
        items.append({"kind": m.group(1), "title": body, "state": state, "url": link, "date": date})
    if not items:
        raise ValueError("注意喚起・緊急報告が1件も読めませんでした（フィードの形が変わった可能性）")
    items.sort(key=lambda x: x["date"], reverse=True)
    return {"items": items[:JPCERT_KEEP]}


def read_docomo():
    """NTTドコモ「重要なお知らせ（通信障害等）」の公式RSS（RSS 1.0）。見出し・日付・リンクだけを持つ。再利用条件の記載はないため、本文は写さない。"""
    root = ET.fromstring(fetch(DOCOMO_RSS))
    items = []
    for node in root.findall("rss:item", NS):
        title = squeeze(node.findtext("rss:title", "", NS), 120)
        link = (node.findtext("rss:link", "", NS) or "").strip()
        date = (node.findtext("dc:date", "", NS) or "").strip()
        if title and link.startswith("https://www.docomo.ne.jp/"):
            items.append({"title": title, "url": link, "date": date})
    if not items:
        raise ValueError("ドコモのRSSから1件も読めませんでした（フィードの形が変わった可能性）")
    items.sort(key=lambda x: x["date"], reverse=True)   # 同じ日付の順はフィードのまま（sort は安定）
    return {"items": items[:DOCOMO_KEEP]}


FSA_TOPIC = re.compile(r"サイバー|システム障害|障害|不正アクセス|不正送金|不正取引|不正引出|フィッシング|情報セキュリティ|ランサムウェア|個人情報.{0,4}流出|情報漏えい|情報漏洩")
FSA_MONTHS = {m: i + 1 for i, m in enumerate(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"])}


def fsa_date(text):
    """RSS 2.0 の pubDate（例 Fri, 30 Oct 2026 18:00:00 JST）→ ISO。読めなければ空。"""
    m = re.search(r"(\d{1,2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2})", text or "")
    if not m or m.group(2) not in FSA_MONTHS:
        return ""
    return f"{int(m.group(3)):04d}-{FSA_MONTHS[m.group(2)]:02d}-{int(m.group(1)):02d}T{m.group(4)}:{m.group(5)}:00+09:00"


def read_fsa(previous):
    """金融庁の新着情報RSS（RSS 2.0・新着の全般で十数件）から、障害・サイバー・不正に関する見出しだけを拾う。
    新着の全般は流れが速いので、拾った分は前回までの分に積み、FSA_KEEP_DAYS 日で捨てる。出典は「金融庁ウェブサイト」（公共データ利用規約 PDL1.0）。"""
    root = ET.fromstring(fetch(FSA_RSS))
    nodes = list(root.iter("item"))
    if not nodes:
        raise ValueError("金融庁のRSSから1件も読めませんでした（フィードの形が変わった可能性）")
    found = {}
    for old in (previous or {}).get("items", []):
        found[old["url"]] = old
    for node in nodes:
        raw = squeeze(node.findtext("title", ""), 160)
        link = (node.findtext("link", "") or "").strip()
        if not raw or not link.startswith("https://www.fsa.go.jp/") or not FSA_TOPIC.search(raw):
            continue
        cm = re.match(r"^([^,，]{1,10}),(.+)$", raw)
        found[link] = {"category": cm.group(1) if cm else "", "title": (cm.group(2) if cm else raw).strip(),
                       "url": link, "date": fsa_date(node.findtext("pubDate", ""))}
    limit = (datetime.now(JST) - timedelta(days=FSA_KEEP_DAYS)).isoformat(timespec="seconds")
    items = sorted((x for x in found.values() if x.get("date", "") >= limit), key=lambda x: x["date"], reverse=True)
    return {"items": items[:FSA_KEEP], "scanned": len(nodes)}


def squeeze(text, limit):
    """改行・連続空白を1つの空白にし、limit 字を超えたら「…」で切る。"""
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    return s if len(s) <= limit else s[:limit - 1] + "…"


def parse_occurred(text):
    """総務省 Excel の発生日時（例 R8.2.9.6:52）を (表示用, ISO日付) にする。読めない形（旧様式の区切りなし等）は原文のまま・ISO は空。"""
    m = re.match(r"^([RH])(\d+)\.(\d+)\.(\d+)\.(\d+):(\d+)", str(text or "").strip())
    if not m:
        return squeeze(text, 40), ""
    year = int(m.group(2)) + (2018 if m.group(1) == "R" else 1988)
    mon, day, hour, minute = (int(m.group(i)) for i in (3, 4, 5, 6))
    rest = str(text).strip()[m.end():]
    return f"{year}年{mon}月{day}日 {hour}:{minute:02d}{rest[:2] if rest.startswith('頃') else ''}", f"{year:04d}-{mon:02d}-{day:02d}T{hour:02d}:{minute:02d}"


def read_incidents(excel_url):
    """総務省「電気通信事故の発生状況」の個々の事故の一覧（Excel）から、発生が新しい事故を INCIDENT_KEEP 件取る。
    列は見出しの名前で探す（列の並びが変わっても読める。見出しが無ければ例外＝画面は「取得できません」）。"""
    import io
    import openpyxl   # Actions では pip で入れる（cyber-status.yml）
    wb = openpyxl.load_workbook(io.BytesIO(fetch(excel_url)), read_only=True, data_only=True)
    rows = [["" if c is None else str(c) for c in r] for r in wb.worksheets[0].iter_rows(values_only=True)]
    if not rows:
        raise ValueError("Excel が空でした")
    head = [h.replace("\n", "").strip() for h in rows[0]]

    def col(prefix):
        for i, h in enumerate(head):
            if h.startswith(prefix):
                return i
        raise ValueError(f"Excel に「{prefix}」の列がありません（様式が変わった可能性）")
    idx = {k: col(v) for k, v in {
        "no": "No", "year": "発生年度", "operator": "事業者名", "occurred": "発生日時", "duration": "継続時間",
        "users": "影響利用者数", "summary": "障害内容", "serious": "重大な事故への該当性", "cause": "発生要因", "ref": "参考資料",
    }.items()}
    out = []
    for r in rows[1:]:
        if not r[idx["no"]].strip().isdigit():
            continue   # 空行・前の行の続き
        shown, iso = parse_occurred(r[idx["occurred"]])
        ref = r[idx["ref"]].strip()
        if not (ref.startswith("https://www.soumu.go.jp/") and ref.endswith(".pdf")):
            ref = ""
        dash = lambda s, n: ("" if s.strip() in ("ー", "－", "-", "") else squeeze(s, n))
        out.append({
            "no": int(r[idx["no"]]), "year": r[idx["year"]].strip(),
            "operator": dash(r[idx["operator"]], 40), "occurred": shown, "occurredAt": iso,
            "duration": dash(r[idx["duration"]], 30), "users": dash(r[idx["users"]], 70),
            "summary": dash(r[idx["summary"]], 90), "serious": r[idx["serious"]].strip(),
            "cause": r[idx["cause"]].strip(), "refUrl": ref,
        })
    if not out:
        raise ValueError("Excel から事故の行を1件も読めませんでした")
    out.sort(key=lambda x: (x["occurredAt"], x["no"]), reverse=True)
    return {"total": len(out), "items": out[:INCIDENT_KEEP]}


def read_soumu():
    html = fetch(SOUMU_PAGE).decode("cp932", errors="replace")
    reports = []
    for m in re.finditer(r'<a[^>]+href="([^"]+\.pdf)"[^>]*>(.*?)</a>', html, re.S):
        label = re.sub(r"<[^>]+>", "", m.group(2))
        label = re.sub(r"\s+", " ", label).strip()
        pm = re.match(r"^(令和|平成)(\d+|元)年度分?(?:上半期分)?[（(](令和|平成)(\d+|元)年(\d+)月(\d+)日\s*報道資料[）)]$", label)
        if not pm:
            continue
        era, y = pm.group(3), pm.group(4)
        year = (1 if y == "元" else int(y)) + (2018 if era == "令和" else 1988)
        published = f"{year:04d}-{int(pm.group(5)):02d}-{int(pm.group(6)):02d}"
        url = m.group(1)
        if url.startswith("/"):
            url = SOUMU_BASE + url
        reports.append({"label": label, "url": url, "published": published})
    if not reports:
        raise ValueError("年度ごとの報道資料のリンクが1件も読めませんでした（ページの形が変わった可能性）")
    reports.sort(key=lambda x: x["published"], reverse=True)
    excel = ""
    em = re.search(r'href="(/main_content/\d+\.xlsx)"', html)
    if em:
        excel = SOUMU_BASE + em.group(1)
    result = {"pageUrl": SOUMU_PAGE, "excelUrl": excel, "reports": reports[:SOUMU_KEEP]}
    # 事故の一覧（Excel）は別扱い：読めなくても年度ごとの資料の一覧は出せる。失敗時は前回の incidents を残し、incidentsOk=false にする
    try:
        if not excel:
            raise ValueError("事故一覧（Excel）のリンクが見つかりません")
        result["incidents"] = read_incidents(excel)
        result["incidentsOk"] = True
        result["incidentsError"] = ""
    except Exception as exc:
        result["incidentsOk"] = False
        result["incidentsError"] = f"{type(exc).__name__}: {exc}"[:300]
    return result


def parse_soumu_press(html):
    """総務省の報道資料一覧（発表日・題・局の表）→ 行の一覧。1行も読めなければ例外。"""
    rows = []
    for m in re.finditer(r'<td[^>]*>\s*(\d{4})年(\d{1,2})月(\d{1,2})日\s*</td>\s*<td[^>]*>\s*<a href="([^"]+)"[^>]*>(.*?)</a>\s*</td>\s*<td[^>]*>(.*?)</td>', html, re.S):
        url = m.group(4)
        if url.startswith("/"):
            url = SOUMU_BASE + url
        if not url.startswith("https://www.soumu.go.jp/"):
            continue
        rows.append({"title": squeeze(re.sub(r"<[^>]+>", "", m.group(5)), 160), "url": url,
                     "published": f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}",
                     "bureau": squeeze(re.sub(r"<[^>]+>", "", m.group(6)), 40)})
    if not rows:
        raise ValueError("報道資料一覧が1行も読めませんでした（ページの形が変わった可能性）")
    return rows


def read_soumu_press(previous):
    """電気通信の事故・行政指導の発表だけを拾う。一覧は流れるので、拾った分は前回までの分に積む。
    これは「発表」として画面の枠に出すだけで、帯や通知には使わない。"""
    found = {x["url"]: x for x in (previous or {}).get("items", [])}
    for row in parse_soumu_press(fetch(SOUMU_PRESS).decode("cp932", errors="replace")):
        if SOUMU_PRESS_TOPIC.search(row["title"]):
            found[row["url"]] = row
    limit = (datetime.now(JST) - timedelta(days=SOUMU_PRESS_KEEP_DAYS)).date().isoformat()
    items = sorted((x for x in found.values() if x["published"] >= limit), key=lambda x: x["published"], reverse=True)
    return {"pageUrl": SOUMU_PRESS, "items": items[:SOUMU_PRESS_KEEP]}


def due(previous, now):
    """携帯以外の情報源を読み直す時刻か（前回の確認から OTHERS_MINUTES 分）。"""
    try:
        return (now - datetime.fromisoformat(previous["checkedAt"])).total_seconds() >= OTHERS_MINUTES * 60
    except Exception:
        return True


def refresh(previous, reader):
    """前回の値(previous)を土台に、reader の結果で上書きする。失敗したら前回の値を残して ok=false。"""
    out = dict(previous or {})
    out["checkedAt"] = now_iso()
    try:
        out.update(reader())
        out["ok"] = True
        out["error"] = ""
        out["lastSuccessAt"] = out["checkedAt"]
    except Exception as exc:   # 一時的な失敗で画面を空にしないため、前回の値は残す
        out["ok"] = False
        out["error"] = f"{type(exc).__name__}: {exc}"[:300]
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(Path(__file__).resolve().parent.parent / "cyber-status.json"))
    args = parser.parse_args()
    path = Path(args.out)
    prev = {}
    if path.exists():
        try:
            prev = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            prev = {}
    readers = {
        "jpcert": read_jpcert,
        "soumu": read_soumu,
        "docomo": read_docomo,
        "fsa": lambda: read_fsa(prev.get("fsa")),
        "soumuPress": lambda: read_soumu_press(prev.get("soumuPress")),
    }
    data, reread = {}, []
    for key, reader in readers.items():
        if due(prev.get(key), datetime.now(JST)):
            data[key] = refresh(prev.get(key), reader)
            reread.append(key)
        else:
            data[key] = prev[key]
    data["carriers"] = carrier_watch.watch(prev.get("carriers"), os.environ.get("CARRIER_NEWS") == "1")
    data["generatedAt"] = now_iso()
    for item in data["carriers"]["items"]:
        print(item["key"], item["state"], item["basis"], item["eventId"] if item["state"] != "なし" else "",
              "公式ok" if item["officialOk"] else "公式NG: " + item["officialError"],
              "" if not item["newsError"] else "ニュースNG: " + item["newsError"])
    unread = [f["source"] for f in data["carriers"].get("newsFeeds", []) if not f["ok"]]
    if unread:
        print("読めなかった新着一覧:", "・".join(unread))
    # 中身（取得の成否・件数・内容）が前回と同じなら、確認時刻だけの違いでは書き換えない（コミットを増やさない）。
    # ただし、携帯以外を読み直した回と、HEARTBEAT_HOURS を過ぎた回は書く（画面の「最終確認」を古く見せない）。
    # 発生中の社があるときは lastSeenAt が変わるので、毎回書く
    def core(d):
        skip = {"checkedAt", "lastSuccessAt"}
        return json.dumps({k: {kk: vv for kk, vv in v.items() if kk not in skip} for k, v in d.items() if isinstance(v, dict)}, ensure_ascii=False, sort_keys=True)
    try:
        age_h = (datetime.now(JST) - datetime.fromisoformat(prev["generatedAt"])).total_seconds() / 3600
    except Exception:
        age_h = 999
    if prev and not reread and core(prev) == core(data) and age_h < HEARTBEAT_HOURS:
        print("変更なし")
        return 0
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for key in reread:
        print(key, "ok" if data[key]["ok"] else "NG: " + data[key]["error"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
