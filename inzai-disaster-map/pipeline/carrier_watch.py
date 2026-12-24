"""携帯4社の通信障害を見つける（build_cyber_status.py から呼ぶ。2026-12-24 事業主指示）。

「発生中」にするのは次のどちらかだけ（誤報を出さないための条件）。
  1. 各社の公式の障害情報に、復旧していない掲載がある。
  2. 直近3時間以内に、別々の配信元（会社）の記事が2件以上あり、題に社名と「障害／つながりにくい／通信できない／不具合」がある。
     行政指導・再発防止・決算・料金などの「あとから出る話」は数えない。

2 は、環境変数 CARRIER_NEWS=1 のときだけ動かす。読むのは NEWS_FEEDS に並べた新着一覧（RSS）だけで、記事の本文は読まない。
  記事の題は、判定に使うだけで、公開する cyber-status.json にも画面にも書かない（載せるのは配信元の名前とリンクだけ）。
  どの社の決まりも「無断の転載」を禁じていて、題の掲載がそれに当たらないと書いた社が無いため（2026-12-24 事業主決定A）。
  一覧に入れた社・入れなかった社と、その根拠は NEWS_FEEDS の上に書いた。
  Google ニュースの RSS は使わない（robots.txt が /rss を許可せず、本文も個人の非商用利用以外を禁じている）。

公式の読み先（2026-12-24 に確認）
  ドコモ      … 公式ページの「障害発生情報」欄が読んでいる JSON（平常時は空）
  au          … 「通信障害等に関するお知らせ」が後から読み込む HTML の断片
  ソフトバンク … 「障害情報」が読んでいる JSON（平常時は0件。発生中の項目の形は、実物をまだ見ていない）
  楽天モバイル … 「障害情報のお知らせ」の一覧ページ

公式の RSS（備え。2026-12-25 事業主決定C）。両社とも、リンクは営利・非営利を問わず原則自由と書いている
  ドコモ … 「重要なお知らせ（通信障害等）」network.rdf。1つの障害が【障害発生】【第二報】…【お詫び/復旧】と別々の項目で載る。
            上の JSON が読めないとき、または JSON が空（平常時の形）のときに見る。JSON に掲載があれば JSON を使う
  au     … KDDI「重要なお知らせ」。携帯の障害専用ではなく、障害が載る保証は無い（携帯の障害専用の RSS は配られていない）。
            上のページが読めないときだけ見る
  どちらも、掲載日が今日か前日のものだけを見る（古い項目が残り続けるので、過去の障害で「発生中」にしないため）。
  ソフトバンクと楽天モバイルは、公式の RSS が見つからなかった。
"""
import email.utils
import json
import re
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone, timedelta

JST = timezone(timedelta(hours=9))
UA = "CBI-disaster-map/1.0 (+https://communitybankinzai.github.io/cbi-site/inzai-disaster-map/)"

NEWS_WINDOW_HOURS = 3      # ニュースはこの時間内の記事だけを数える
NEWS_MIN_SOURCES = 2       # 別々の配信元がこの数以上
OFFICIAL_MAX_DAYS = 7      # 公式の未復旧の掲載は、掲載日からこの日数まで「発生中」にする
SAME_EVENT_HOURS = 12      # 途切れてから再び見つかっても、この時間内なら同じ出来事（通知を出し直さない）
RECOVERED_SHOW_HOURS = 6   # 「復旧」を出しておく時間
UNREADABLE_HOLD_HOURS = 12 # 公式が読めない間、前回の「発生中」を保つ上限
EVIDENCE_KEEP = 4

DOCOMO_JSON = "https://www.docomo.ne.jp/itps/gaiburenkei/inc_top_network.json"
DOCOMO_PAGE = "https://www.docomo.ne.jp/info/network/"
AU_PAGE = "https://www.au.com/information/notice_mobile/network/"
SOFTBANK_JSON = "https://www.softbank.jp/scsystem/api/CreateJson/?category=mobile&sub_category=important&language=ja"
SOFTBANK_PAGE = "https://www.softbank.jp/mobile/info/personal/important/"
RAKUTEN_PAGE = "https://network.mobile.rakuten.co.jp/information/failure/"
DOCOMO_RSS = "https://www.docomo.ne.jp/info/rss/network.rdf"
KDDI_RSS = "https://news.kddi.com/important/news/rss/kddi_important_ex.xml"
OFFICIAL_RSS_DAYS = 1      # 公式の RSS（備え）は、掲載日が今日か前日のものだけを見る

CARRIERS = [
    {"key": "docomo", "name": "ドコモ", "pageUrl": DOCOMO_PAGE,
     "query": "(ドコモ OR ahamo)", "names": r"ドコモ|docomo|ahamo", "not": r""},
    {"key": "au", "name": "au", "pageUrl": AU_PAGE,
     "query": "(au OR KDDI OR UQモバイル OR povo)", "names": r"(?<![A-Za-z])au(?![A-Za-z])|KDDI|UQ|povo", "not": r""},
    {"key": "softbank", "name": "ソフトバンク", "pageUrl": SOFTBANK_PAGE,
     "query": "(ソフトバンク OR ワイモバイル OR LINEMO)", "names": r"ソフトバンク|SoftBank|ワイモバイル|Y!mobile|LINEMO",
     "not": r"ホークス|ソフトバンクグループ|ソフトバンクG|ソフトバンクＧ"},
    {"key": "rakuten", "name": "楽天モバイル", "pageUrl": RAKUTEN_PAGE,
     "query": "楽天モバイル", "names": r"楽天モバイル|楽天回線", "not": r""},
]

# ニュースの題：指示の4語（表記ゆれの「繋がりにくい」を含む）と、会社の発表にならった言い方（利用しづらい・つながらない など）
NEWS_OUTAGE = re.compile(r"障害(?!者)|つながりにくい|繋がりにくい|通信できない|不具合|利用しづら|利用しにく|つながらな|繋がらな|通話できな")
# 社名を除いた残りに、通信の語があること。新着一覧をまるごと読むので、これが無いと
# 「ドコモのシェアサイクルでシステム不具合」（2026-12-24 に実際にあった題）のような、通信ではない話を数えてしまう
NEWS_COMM = re.compile(r"通信|通話|電話|回線|電波|圏外|つながり|繋がり|データ|ネット|5G|５G|4G|４G|LTE|SMS|音声")
# 家の固定回線の話は、携帯の障害ではない
NEWS_FIXED_LINE = re.compile(r"ドコモ光|ソフトバンク光|SoftBank 光|auひかり|楽天ひかり|光回線|ひかり電話|固定電話")
# 起きている最中ではない話・携帯の通信ではない話
NEWS_EXCLUDE = re.compile(
    r"厳重注意|行政指導|指導|総務省|再発防止|報告書|決算|料金|返金|補償|障害者|詐欺|アプリ|対処法|確認方法|まとめ|備え|訓練|"
    r"メンテナンス|予告|先月|昨年|去年|[0-9０-９]+年前|銀行|証券|決済|口座|カード|ポイント|PAY|ペイ|d払い|"
    # 事後の解説・会見のまとめ（2026-12-24 の7日分の再生で、これが無いとドコモが39回「発生中」になった）
    r"[0-9０-９]+\s*(?:度|回|件)の|連続|謝罪|陳謝|欠陥|判断ミス|真相|なぜ|理由|背景|浮き彫り|教訓|課題|解説|調査結果|人調査|アンケート|意向|業界|Vol\.|"
    # 障害への備えの新サービス・取り組みの発表（専門の媒体の新着一覧に多い）
    r"障害時|災害時|非常時|対策|ローミング|副回線|バックアップ|協定|実証|を開始|開始へ|を提供|提供へ|導入|"
    # 端末やOSの不具合・聴覚障害などは、通信の障害ではない
    r"iPhone|iOS|Android|端末|機種|聴覚|視覚|発達|知的|身体障|精神")
RECOVERED = re.compile(r"復旧")
NOT_RECOVERED = re.compile(r"一部復旧|一部で復旧|未復旧|復旧作業|復旧見込|復旧中|復旧せず|復旧してい?ません|復旧していない|復旧の見通し|復旧のめど|復旧支援")

# 公式の掲載の題
OFFICIAL_OUTAGE = re.compile(
    r"ご利用しづらい|ご利用しにくい|利用しづら|利用しにく|ご利用できない|利用できない|ご利用いただけない|"
    r"つながりにくい|つながらない|繋がりにくい|通信できない|通話できない|圏外|障害(?!者)")
OFFICIAL_COMM = re.compile(r"通信|通話|音声|データ|SMS|回線|電波|圏外|つながり|繋がり|携帯電話サービス|エリア")
OFFICIAL_EXCLUDE = re.compile(r"【訂正】|復旧支援|支援措置|メンテナンス|工事|料金|割引|詐欺|不審|申し込み|申込|お手続き|手続き|MNP|ログイン|ポイント|メール")


def fetch(url, timeout=20, limit=None):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return res.read(limit) if limit else res.read()


def iso(dt):
    return dt.astimezone(JST).isoformat(timespec="seconds")


def parse_iso(text):
    try:
        return datetime.fromisoformat(text)
    except (TypeError, ValueError):
        return None


def clean(text, limit=120):
    s = re.sub(r"<[^>]+>", "", str(text or ""))
    s = s.replace("&amp;", "&").replace("&nbsp;", " ")
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= limit else s[:limit - 1] + "…"


def is_recovered_title(title):
    return bool(RECOVERED.search(title)) and not NOT_RECOVERED.search(title)


# ── 公式 ─────────────────────────────────────────────

def ev_official(name, title, url, date=""):
    return {"type": "official", "title": title, "url": url, "source": f"{name} 公式", "date": date}


def classify_official(items, now):
    """[(題, URL, 掲載日 date)] を (発生中, 復旧) に分ける。古い掲載と通信以外は落とす。"""
    active, recovered = [], []
    oldest = (now - timedelta(days=OFFICIAL_MAX_DAYS)).date()
    for title, url, day in items:
        if day is None or day < oldest or day > now.date() + timedelta(days=1):
            continue
        if not OFFICIAL_OUTAGE.search(title) or not OFFICIAL_COMM.search(title) or OFFICIAL_EXCLUDE.search(title):
            continue
        (recovered if is_recovered_title(title) else active).append((title, url, day.isoformat()))
    return active, recovered


def find_day(text):
    m = re.search(r"(20\d\d)\s*[年/\-.]\s*(\d{1,2})\s*[月/\-.]\s*(\d{1,2})", str(text or ""))
    if not m:
        return None
    try:
        return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))).date()
    except ValueError:
        return None


def parse_docomo(body):
    """{"important_notices":[{st, service_name, area, link_url}]}。st は 1＝復旧・2＝発生。平常時は本文が空。"""
    text = body.decode("utf-8-sig", errors="replace").strip()
    if not text:
        return [], []
    data = json.loads(text)
    if not data:
        return [], []
    notices = data["important_notices"]   # 無ければ形が変わった＝例外（「読めない」にする）
    active, recovered = [], []
    for n in notices:
        service, area = clean(n.get("service_name"), 60), clean(n.get("area"), 80)
        title = f"{service}（{area}）" if service and area else service or area or "重要なお知らせ"
        url = urllib.parse.urljoin(DOCOMO_PAGE, str(n.get("link_url") or ""))
        if not url.startswith("https://"):
            url = DOCOMO_PAGE
        st = str(n.get("st") or "")
        row = ev_official("ドコモ", title, url)
        if st == "1":
            recovered.append(row)
        elif st == "2" or OFFICIAL_OUTAGE.search(title):
            active.append(row)
    return active, recovered


def rss_items(body, now):
    """公式の RSS を [(題, URL, 掲載日)] にする。並びは RSS のまま。掲載日が今日か前日のものだけ。"""
    oldest = (now.astimezone(JST) - timedelta(days=OFFICIAL_RSS_DAYS)).date()
    rows = [(a["title"], a["url"], a["date"].astimezone(JST).date()) for a in parse_feed(body, "")]
    return [r for r in rows if r[2] >= oldest]


def parse_docomo_rss(body, now):
    """重要なお知らせ（通信障害等）の RSS。出来事（リンクの 地域/年月日）ごとにまとめ、いちばん新しい報で決める。
    いちばん新しい報の題に「復旧」があれば復旧、無ければ発生中。"""
    groups = {}
    for position, (title, url, day) in enumerate(rss_items(body, now)):
        m = re.search(r"/info/network/([a-z0-9_-]+)/pages/(\d{6})_(\d+)", url)
        key = (m.group(1), m.group(2)) if m else ("", day.isoformat())
        # 報の順：リンクの連番が大きいほど新しい。読めなければ RSS の並び（新しい順）
        groups.setdefault(key, []).append((int(m.group(3)) if m else -position, title, url, day))
    active, recovered = [], []
    for rows in groups.values():
        for _, title, url, day in sorted(rows, key=lambda r: r[0], reverse=True):
            a, r = classify_official([(title, url, day)], now)
            if r:
                recovered.append(ev_official("ドコモ", *r[0]))
            elif a:
                active.append(ev_official("ドコモ", *a[0]))
            if a or r:
                break
    return active, recovered


def parse_kddi_rss(body, now):
    active, recovered = classify_official(rss_items(body, now), now)
    return [ev_official("au", *x) for x in active], [ev_official("au", *x) for x in recovered]


def read_docomo(now, fetcher=fetch):
    """主は公式ページの JSON、備えは RSS。JSON に掲載があれば JSON を使う。"""
    main = backup = error = None
    try:
        main = parse_docomo(fetcher(DOCOMO_JSON))
    except Exception as exc:
        error = exc
    try:
        backup = parse_docomo_rss(fetcher(DOCOMO_RSS), now)
    except Exception as exc:   # 備えが壊れたことに気づけるよう、実行の記録に残す
        backup = None
        print(f"ドコモ: RSS（備え）が読めない（{type(exc).__name__}）", file=sys.stderr)
    if main is None:
        if backup is None:
            raise error
        print(f"ドコモ: 公式ページが読めないので RSS で判定した（{type(error).__name__}）", file=sys.stderr)
        return backup
    if backup is None or main[0] or main[1]:
        return main
    return backup   # JSON は空（平常時の形）。RSS に今日・前日の掲載があればそれを使う


def read_au(now, fetcher=fetch):
    """主は「通信障害等に関するお知らせ」のページ。読めないときだけ、KDDI「重要なお知らせ」の RSS を見る。"""
    try:
        urls = au_fragment_urls(fetcher(AU_PAGE).decode("utf-8", errors="replace"))
        if not urls:
            raise ValueError("お知らせの読み込み先が見つかりません（ページの形が変わった可能性）")
        active, recovered = [], []
        for url in urls:
            a, r = parse_au_fragment(fetcher(url).decode("utf-8", errors="replace"), now)
            active += a
            recovered += r
        return active, recovered
    except Exception as error:
        try:
            backup = parse_kddi_rss(fetcher(KDDI_RSS), now)
        except Exception:
            raise error
        print(f"au: 公式ページが読めないので RSS で判定した（{type(error).__name__}）", file=sys.stderr)
        return backup


def parse_au_fragment(html, now):
    if "notice" not in html:
        raise ValueError("お知らせの欄が見つかりません（ページの形が変わった可能性）")
    items = []
    for block in re.findall(r'<article class="notice-cont[^"]*">(.*?)</article>', html, re.S):
        day = find_day((re.search(r"<time[^>]*>(.*?)</time>", block, re.S) or [None, ""])[1])
        tm = re.search(r'class="notice-cont-ttl">(.*?)</p>', block, re.S)
        if not tm:
            continue
        lm = re.search(r'href="([^"]+)"', tm.group(1))
        url = urllib.parse.urljoin(AU_PAGE, lm.group(1)) if lm else AU_PAGE
        items.append((clean(tm.group(1)), url if url.startswith("https://") else AU_PAGE, day))
    active, recovered = classify_official(items, now)
    return [ev_official("au", *x) for x in active], [ev_official("au", *x) for x in recovered]


def au_fragment_urls(page):
    """ページの JavaScript が読み込む断片の URL（offer_url）。\\/ と \\u002D でエスケープされている。"""
    urls = []
    for raw in re.findall(r"var\s+offer_url\s*=\s*'([^']+)'", page):
        url = raw.replace("\\/", "/").replace("\\u002D", "-").replace("\\u002d", "-")
        if url.startswith(AU_PAGE):
            urls.append(url)
    return urls[:3]


def parse_softbank(body, now):
    data = json.loads(body.decode("utf-8-sig"))
    rows = data["data"]
    if not isinstance(rows, list):
        raise ValueError("data が一覧ではありません（形が変わった可能性）")
    items = []
    for r in rows:
        title = clean(r.get("title"))
        day = find_day(r.get("date")) or find_day(r.get("display_date"))
        if not title or day is None:
            raise ValueError("掲載の題か日付が読めません（形が変わった可能性。公式ページを確認してください）")
        url = urllib.parse.urljoin(SOFTBANK_PAGE, str(r.get("url") or ""))
        items.append((title, url if url.startswith("https://") else SOFTBANK_PAGE, day))
    active, recovered = classify_official(items, now)
    return [ev_official("ソフトバンク", *x) for x in active], [ev_official("ソフトバンク", *x) for x in recovered]


def parse_rakuten(html, now):
    items = []
    for block in re.finditer(r"<dt[^>]*>(.*?)</dt>\s*<dd[^>]*>(.*?)</dd>", html, re.S):   # 日付1つに記事が複数のことがある
        day = find_day(block.group(1))
        for link, title in re.findall(r'<a href="(/information/[^"]+)"[^>]*>(.*?)</a>', block.group(2), re.S):
            items.append((clean(title), urllib.parse.urljoin(RAKUTEN_PAGE, link), day))
    if not items:
        raise ValueError("障害情報の一覧が1件も読めません（ページの形が変わった可能性）")
    active, recovered = classify_official(items, now)
    return [ev_official("楽天モバイル", *x) for x in active], [ev_official("楽天モバイル", *x) for x in recovered]


def read_official(key, now):
    if key == "docomo":
        return read_docomo(now)
    if key == "au":
        return read_au(now)
    if key == "softbank":
        return parse_softbank(fetch(SOFTBANK_JSON), now)
    return parse_rakuten(fetch(RAKUTEN_PAGE).decode("utf-8", errors="replace"), now)


# ── ニュース ─────────────────────────────────────────

# 読む新着一覧（RSS）。入れる条件は次の3つ（2026-12-24 に、各社のページの原文で確かめた）。
#   1. robots.txt が、この一覧の自動取得を禁じていない
#   2. 団体が RSS を読むことを禁じていない
#   3. 個別の記事へのリンクを、連絡なしで張ってよいと書いてある
# group は会社。同じ会社の別の媒体は、まとめて1つの配信元として数える。
#   インプレス … 「本サイトのご利用について」https://www.watch.impress.co.jp/guide/index.htm
#                 記事ページへのリンクは連絡なしで自由。無断転載は不可。RSS は「見出しとURLを取得できる」とだけ案内（禁止の定めなし）
#   マイナビ   … 「RSSについて」https://news.mynavi.jp/top/notice/rss/ … 利用は無料、営利目的だけ事前に相談
#                 「著作権と転載について」… リンクは原則自由（マイナビニュースへのリンクと明記する）。転載は非営利でも不可
# 入れなかった社（理由）。問い合わせて許しが出たら足せる。
#   NHK … RSS は個人の利用だけ。プログラムでの再配信・再提供は不可　／　Yahoo!ニュース … RSS の情報を使うサイトの公開は不可
#   時事 … 団体の利用は問い合わせ、個別記事へのリンクは申請　／　ITmedia … 一部を抜いての利用は改変として禁止、組み込みは相談
#   ギズモード … 団体の非営利活動からのリンクを禁止できる定め　／　RBB TODAY … 見出しの無断転載を禁止、リンクの定めなし
#   日経クロステック … 許可のないテキストマイニングを禁止　／　ASCII.jp … 自由なのは「各コンテンツのトップページ」へのリンク
#   朝日・毎日・産経・TBS・日テレ … 決まりのページを確かめられていない
NEWS_FEEDS = [
    {"source": "ケータイ Watch", "group": "インプレス", "url": "https://k-tai.watch.impress.co.jp/data/rss/1.0/ktw/feed.rdf"},
    {"source": "INTERNET Watch", "group": "インプレス", "url": "https://internet.watch.impress.co.jp/data/rss/1.0/iw/feed.rdf"},
    {"source": "Impress Watch", "group": "インプレス", "url": "https://www.watch.impress.co.jp/data/rss/1.0/ipw/feed.rdf"},
    {"source": "マイナビニュース", "group": "マイナビ", "url": "https://news.mynavi.jp/rss/index"},
]
NEWS_FEED_MAX_BYTES = 3_000_000


def parse_feed(body, source, group=""):
    """新着一覧（RSS 2.0 と RSS 1.0/RDF）から、題・日時・リンクを取り出す。記事の本文（description）は見ない。"""
    out = []
    for node in ET.fromstring(body).iter():
        if node.tag.rsplit("}", 1)[-1] != "item":
            continue
        field = {}
        for child in node:
            field.setdefault(child.tag.rsplit("}", 1)[-1], (child.text or "").strip())
        stamp = field.get("pubDate") or field.get("date") or ""
        try:
            date = email.utils.parsedate_to_datetime(stamp)
        except (TypeError, ValueError):
            try:   # KDDI の RSS は pubDate が ISO 8601（2026-11-24T10:04:21+09:00）
                date = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
            except ValueError:
                continue
        if date.tzinfo is None:
            date = date.replace(tzinfo=JST)
        title, link = clean(field.get("title", ""), 160), field.get("link", "")
        if title and link.startswith("https://"):
            out.append({"title": title, "source": source, "group": group or source, "date": date, "url": link})
    if not out:
        raise ValueError("記事が1件も読めない（一覧の形が変わった）")
    return out


def read_news_feeds(fetcher=None):
    """NEWS_FEEDS を全部読む。戻り値は (記事, 一覧ごとの成否)。1本の失敗で全体を止めない。"""
    fetcher = fetcher or (lambda url: fetch(url, limit=NEWS_FEED_MAX_BYTES))
    articles, status = [], []
    for feed in NEWS_FEEDS:
        row = {"source": feed["source"], "group": feed["group"], "ok": True}
        try:
            articles += parse_feed(fetcher(feed["url"]), feed["source"], feed["group"])
        except Exception as exc:
            row.update(ok=False, error=type(exc).__name__)
        status.append(row)
    return articles, status


def judge_news(carrier, articles, now):
    """記事を (発生の根拠, 復旧の根拠) に分ける。転載（同じ題・同じ配信元）は1件に数える。
    題は判定に使うだけで、返す値には入れない（公開する json と画面に、題を載せないため）。"""
    active, recovered = [], []
    seen_titles, since = set(), now - timedelta(hours=NEWS_WINDOW_HOURS)
    for a in sorted(articles, key=lambda x: x["date"], reverse=True):
        title = a["title"]
        if a["date"] < since or a["date"] > now + timedelta(minutes=10):
            continue
        if not re.search(carrier["names"], title) or (carrier["not"] and re.search(carrier["not"], title)):
            continue
        if not NEWS_OUTAGE.search(title) or NEWS_EXCLUDE.search(title) or NEWS_FIXED_LINE.search(title):
            continue
        if not NEWS_COMM.search(re.sub(carrier["names"], "", title)):
            continue
        months = [int(x) for x in re.findall(r"([0-9０-９]{1,2})月", title)]
        if any(m != now.astimezone(JST).month for m in months):   # 「11月の障害」のような過去の話
            continue
        source = a["source"]
        plain = re.sub(r"[（(【\[][^）)】\]]*[）)】\]]|\s|　", "", title)
        if plain in seen_titles:
            continue
        seen_titles.add(plain)
        row = {"type": "news", "title": "", "url": a["url"], "source": source, "group": a.get("group") or source, "date": iso(a["date"])}
        (recovered if is_recovered_title(title) else active).append(row)
    return active, recovered


def source_count(rows):
    return len({r.get("group") or r["source"] for r in rows})


# ── 判定 ─────────────────────────────────────────────

def decide(carrier, prev, official, news, now):
    """1社の状態を決める。
    official = {"ok", "error", "active", "recovered"}／news = 同じ形（動かさないときは ok=False, active=[]）。
    """
    prev = prev or {}
    prev_state = prev.get("state", "なし")
    last_seen = parse_iso(prev.get("lastSeenAt"))
    recovered_at = parse_iso(prev.get("recoveredAt"))
    age_h = (now - last_seen).total_seconds() / 3600 if last_seen else None

    news_active = news["active"]
    if prev_state == "復旧" and recovered_at:   # 復旧より前の記事で、もう一度「発生中」にしない
        news_active = [a for a in news_active if parse_iso(a["date"]) > recovered_at]
    by_news = source_count(news_active) >= NEWS_MIN_SOURCES
    by_official = bool(official["active"])

    item = {
        "key": carrier["key"], "name": carrier["name"], "pageUrl": carrier["pageUrl"],
        "state": "なし", "basis": "", "reportCount": 0, "evidence": [],
        "eventId": prev.get("eventId", ""), "firstSeenAt": prev.get("firstSeenAt", ""),
        "lastSeenAt": prev.get("lastSeenAt", ""), "recoveredAt": prev.get("recoveredAt", ""),
        "officialOk": official["ok"], "officialError": official["error"],
        "newsOk": news["ok"], "newsError": news["error"],
    }

    def active(basis, evidence):
        # 一度「復旧」になった出来事は引き継がない（そのあとの再発は、新しい出来事として知らせる）
        same = item["eventId"] and not prev.get("recoveredAt") and age_h is not None and age_h < SAME_EVENT_HOURS
        if not same:
            item["eventId"] = f"{carrier['key']}-{now.astimezone(JST):%Y%m%d%H%M}"
            item["firstSeenAt"] = iso(now)
        item.update(state="発生中", basis=basis, lastSeenAt=iso(now), recoveredAt="",
                    reportCount=source_count(news_active) if basis != "official" else 0,
                    evidence=evidence[:EVIDENCE_KEEP])
        return item

    def recovered(evidence):
        item.update(state="復旧", basis=prev.get("basis", ""), recoveredAt=iso(now), evidence=evidence[:EVIDENCE_KEEP])
        return item

    if by_official:
        return active("both" if by_news else "official", official["active"] + (news_active if by_news else []))
    if prev_state == "発生中":
        had_official = prev.get("basis") in ("official", "both")
        if had_official and official["ok"]:
            # 公式の掲載が「復旧」になった、または欄から消えた
            return recovered(official["recovered"] or prev.get("evidence", []))
        if news["recovered"]:
            return recovered(official["recovered"] + news["recovered"])
    if by_news:
        return active("news", news_active)
    if prev_state == "発生中":
        # 公式も読めず記事も取れないときは、分からないので前回のままにする（復旧にはしない）
        unreadable = (prev.get("basis") in ("official", "both") and not official["ok"]) or (prev.get("basis") == "news" and not news["ok"])
        if unreadable and age_h is not None and age_h < UNREADABLE_HOLD_HOURS:
            item.update(state="発生中", basis=prev.get("basis", ""), reportCount=prev.get("reportCount", 0), evidence=prev.get("evidence", []))
    if prev_state == "復旧" and recovered_at and (now - recovered_at).total_seconds() < RECOVERED_SHOW_HOURS * 3600:
        item.update(state="復旧", basis=prev.get("basis", ""), evidence=prev.get("evidence", []))
    return item


def safe(reader):
    try:
        active, recovered = reader()
        return {"ok": True, "error": "", "active": active, "recovered": recovered}
    except Exception as exc:   # 1社の失敗で全体を止めない
        return {"ok": False, "error": f"{type(exc).__name__}: {exc}"[:200], "active": [], "recovered": []}


def watch(previous, news_enabled, now=None, official_reader=None, news_fetcher=None, feed_reader=None):
    """4社を読んで carriers の値を返す。reader を差し替えると、ネットに出ずに試せる。"""
    now = now or datetime.now(JST)
    official_reader = official_reader or read_official
    feeds = []
    if news_enabled and news_fetcher is None:
        # 新着一覧は4社で共通なので、1回だけ読む。読めた会社が足りなければ、ニュースでは判定しない
        articles, feeds = (feed_reader or read_news_feeds)()
        if len({f["group"] for f in feeds if f["ok"]}) < NEWS_MIN_SOURCES:
            failed = "・".join(f["source"] for f in feeds if not f["ok"])

            def news_fetcher(carrier):
                raise RuntimeError(f"新着一覧が読めない（{failed}）")
        else:
            def news_fetcher(carrier):
                return articles
    before = {x.get("key"): x for x in (previous or {}).get("items", [])}
    items = []
    for carrier in CARRIERS:
        official = safe(lambda: official_reader(carrier["key"], now))
        if news_enabled:
            news = safe(lambda: judge_news(carrier, news_fetcher(carrier), now))
        else:
            news = {"ok": False, "error": "", "active": [], "recovered": []}
        items.append(decide(carrier, before.get(carrier["key"]), official, news, now))
    return {"checkedAt": iso(now), "newsEnabled": bool(news_enabled),
            "newsFeeds": [{"source": f["source"], "ok": f["ok"]} for f in feeds], "items": items}
