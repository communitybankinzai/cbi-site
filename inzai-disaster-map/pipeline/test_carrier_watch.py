"""携帯の通信障害の判定の試験（ネットに出ない）。使い方: python -m unittest discover -s inzai-disaster-map/pipeline -p "test_*.py" """
import contextlib
import io
import json
import unittest
from datetime import datetime, timedelta

import build_cyber_status
import carrier_watch as c

NOW = datetime.fromisoformat("2026-12-24T12:30:00+09:00")
DOCOMO = c.CARRIERS[0]
AU = c.CARRIERS[1]


def art(title, source, minutes_ago=30, base=NOW):
    return {"title": title, "source": source, "date": base - timedelta(minutes=minutes_ago), "url": "https://example.com/a"}


def side(active=(), recovered=(), ok=True):
    return {"ok": ok, "error": "" if ok else "x", "active": list(active), "recovered": list(recovered)}


def news_state(articles, prev=None, now=NOW, carrier=DOCOMO):
    a, r = c.judge_news(carrier, articles, now)
    return c.decide(carrier, prev, side(), side(a, r), now)


TWO = [art("ドコモで通信障害 つながりにくい状態", "NHKニュース"), art("NTTドコモの一部で通信できない不具合", "ITmedia", 60)]


class NewsTest(unittest.TestCase):
    def test_two_sources_is_active(self):
        item = news_state(TWO)
        self.assertEqual((item["state"], item["basis"], item["reportCount"]), ("発生中", "news", 2))
        self.assertEqual(item["eventId"], "docomo-202612241230")

    def test_one_source_is_not_enough(self):
        self.assertEqual(news_state([TWO[0], art("ドコモで通信障害続く", "NHKニュース")])["state"], "なし")

    def test_older_than_three_hours_is_ignored(self):
        old = [art(x["title"], x["source"], 200) for x in TWO]
        self.assertEqual(news_state(old)["state"], "なし")

    def test_reprint_counts_once(self):
        same = "ドコモで通信障害 つながりにくい状態"
        self.assertEqual(news_state([art(same, "北海道新聞"), art(same, "中日新聞")])["state"], "なし")

    def test_todays_guidance_reports_are_not_active(self):
        titles = [  # 2026-12-24 の実際の題
            "NTTドコモ障害 総務省が厳重注意", "総務省、NTTドコモを厳重注意 3度の通信障害 「緊急通報に影響なし」の誤案内も問題視",
            "ドコモ、また総務省から行政指導 11月に相次いだ5G通信障害で", "総務省、ドコモを厳重注意 3度の5G通信障害で延べ495万人に影響",
            "ドコモに行政指導 11月の3度通信障害で 総務省",
        ]
        self.assertEqual(news_state([art(t, f"媒体{i}") for i, t in enumerate(titles)])["state"], "なし")

    def test_followup_stories_are_not_active(self):
        titles = [  # 2026-12-18〜21 に実際にあった事後の記事の題
            "ドコモ、欠陥と判断ミス重なる 3度の通信障害で説明", "通信障害「欠陥とミス」 ドコモ副社長、会見で謝罪",
            "ドコモ障害 機器に欠陥 副社長陳謝 作業判断ミス重なる", "3連続「ドコモ通信障害」の真相、5G SAで何が起きていたのか",
            "iPhoneのドコモメール、返信不能＆下書きも消える不具合 iOS 27.3への更新呼びかけ",
            "《NTTドコモ｢5G SA｣3度の障害》副社長｢行くべき道｣と言うが", "ドコモ、聴覚障害のある社員にスマートグラス配布",
        ]
        self.assertEqual(news_state([art(t, f"媒体{i}") for i, t in enumerate(titles)])["state"], "なし")

    def test_breaking_reports_are_still_active(self):
        titles = [  # 実際の発生速報の題
            "ドコモ、全国で通信障害 高速サービス通話しづらく", "ドコモ高速通信、再び全国で障害 今月3度目、緊急通報に影響なし",
        ]
        self.assertEqual(news_state([art(t, f"媒体{i}") for i, t in enumerate(titles)])["state"], "発生中")

    def test_excluded_topics(self):
        for t in ["ドコモの通信障害を受けた料金の扱い", "ドコモ通信障害の再発防止策", "ドコモ通信障害の報告書", "11月のドコモ通信障害を振り返る"]:
            self.assertEqual(news_state([art(t, "A"), art(t + "（続報）x", "B")])["state"], "なし", t)

    def test_other_carrier_and_word_inside(self):
        self.assertEqual(news_state([art("ドコモで通信障害", "A"), art("ドコモで不具合", "B")], carrier=AU)["state"], "なし")
        self.assertEqual(news_state([art("Restaurantで通信障害", "A"), art("Audioに不具合", "B")], carrier=AU)["state"], "なし")
        self.assertEqual(news_state([art("auで通信障害", "A"), art("KDDI、つながりにくい状態", "B")], carrier=AU)["state"], "発生中")

    def test_recovery_report_ends_event(self):
        first = news_state(TWO)
        later = NOW + timedelta(minutes=30)
        item = news_state([art("ドコモの通信障害は復旧", "A", 5, later)] + TWO, first, later)
        self.assertEqual((item["state"], item["eventId"]), ("復旧", first["eventId"]))
        # 復旧より前の記事が残っていても、もう一度「発生中」にしない
        again = news_state(TWO, item, later + timedelta(minutes=15))
        self.assertEqual(again["state"], "復旧")

    def test_same_event_id_after_a_gap(self):
        first = news_state(TWO)
        gap = news_state([], first, NOW + timedelta(hours=4))
        self.assertEqual(gap["state"], "なし")
        t = NOW + timedelta(hours=5)
        again = news_state([art(x["title"], x["source"], 10, t) for x in TWO], gap, t)
        self.assertEqual(again["eventId"], first["eventId"])
        t2 = NOW + timedelta(hours=30)
        new = news_state([art(x["title"], x["source"], 10, t2) for x in TWO], again, t2)
        self.assertNotEqual(new["eventId"], first["eventId"])


class OfficialTest(unittest.TestCase):
    ROW = c.ev_official("ドコモ", "携帯電話サービス（全国）", "https://www.docomo.ne.jp/x")

    def test_official_then_cleared_is_recovered_then_none(self):
        first = c.decide(DOCOMO, None, side([self.ROW]), side(ok=False), NOW)
        self.assertEqual((first["state"], first["basis"], first["reportCount"]), ("発生中", "official", 0))
        second = c.decide(DOCOMO, first, side([self.ROW]), side(ok=False), NOW + timedelta(minutes=15))
        self.assertEqual((second["eventId"], second["firstSeenAt"]), (first["eventId"], first["firstSeenAt"]))
        cleared = c.decide(DOCOMO, second, side(), side(ok=False), NOW + timedelta(minutes=30))
        self.assertEqual(cleared["state"], "復旧")
        gone = c.decide(DOCOMO, cleared, side(), side(ok=False), NOW + timedelta(hours=8))
        self.assertEqual(gone["state"], "なし")
        t = NOW + timedelta(hours=9)
        new = c.decide(DOCOMO, gone, side([self.ROW]), side(ok=False), t)
        self.assertNotEqual(new["eventId"], first["eventId"])

    def test_unreadable_official_keeps_state(self):
        first = c.decide(DOCOMO, None, side([self.ROW]), side(ok=False), NOW)
        held = c.decide(DOCOMO, first, side(ok=False), side(ok=False), NOW + timedelta(hours=1))
        self.assertEqual((held["state"], held["officialOk"]), ("発生中", False))
        given_up = c.decide(DOCOMO, held, side(ok=False), side(ok=False), NOW + timedelta(hours=13))
        self.assertEqual(given_up["state"], "なし")

    def test_docomo_json(self):
        self.assertEqual(c.parse_docomo(b""), ([], []))
        body = json.dumps({"important_notices": [
            {"st": "2", "service_name": "携帯電話サービス", "area": "関東", "link_url": "/info/network/a.html"},
            {"st": "1", "service_name": "spモード", "area": "全国", "link_url": "/info/network/b.html"},
        ]}).encode("utf-8")
        active, recovered = c.parse_docomo(body)
        self.assertEqual([x["title"] for x in active], ["携帯電話サービス（関東）"])
        self.assertEqual(active[0]["url"], "https://www.docomo.ne.jp/info/network/a.html")
        self.assertEqual(len(recovered), 1)
        with self.assertRaises(KeyError):
            c.parse_docomo(b'{"other": []}')

    def test_au_fragment(self):
        html = ('<dl class="noticeElem"><article class="notice-cont"><p class="notice-cont-postDate"><time>2026年12月24日</time></p>'
                '<p class="notice-cont-ttl"><a href="/information/notice_mobile/x/">au携帯電話サービスがご利用しづらい状況について</a></p></article>'
                '<article class="notice-cont"><p class="notice-cont-postDate"><time>2026年12月24日</time></p>'
                '<p class="notice-cont-ttl"><a href="https://disaster.kddi.com/">大雪に係る支援について</a></p></article></dl>')
        active, recovered = c.parse_au_fragment(html, NOW)
        self.assertEqual((len(active), len(recovered)), (1, 0))
        with self.assertRaises(ValueError):
            c.parse_au_fragment("<html></html>", NOW)
        page = r"var offer_url = 'https:\/\/www.au.com\/information\/notice_mobile\/network\/_jcr_content\/a.1.sdi\u002Dshort\/';"
        self.assertEqual(c.au_fragment_urls(page), ["https://www.au.com/information/notice_mobile/network/_jcr_content/a.1.sdi-short/"])

    def test_rakuten_list(self):
        def li(title, n):
            return f'<li><a href="/information/failure/{n}/"> {title}</a></li>'
        html = ("<div><dt>2026年12月23日</dt><dd><ul><custom-list-disc>"
                + li("一部エリアで通信サービスがご利用しづらい状況について", 1)
                + li("【復旧】通信サービスがご利用しづらい状況について", 2)
                + li("お申し込み関連の手続きができない事象について", 3)
                + li("【訂正】通信サービスがご利用しづらい状況について", 4)
                + "</custom-list-disc></ul></dd></div>")
        active, recovered = c.parse_rakuten(html, NOW)
        self.assertEqual((len(active), len(recovered)), (1, 1))
        self.assertEqual(c.parse_rakuten(html, NOW + timedelta(days=30)), ([], []))

    def test_softbank(self):
        self.assertEqual(c.parse_softbank(b'{"total_count":0,"data":[],"year":[]}', NOW), ([], []))
        body = json.dumps({"data": [{"title": "携帯電話サービスがご利用しづらい状況について", "url": "/x/", "date": "2026-12-24"}]}).encode()
        self.assertEqual(len(c.parse_softbank(body, NOW)[0]), 1)
        with self.assertRaises(ValueError):
            c.parse_softbank(b'{"data":[{"name":"x"}]}', NOW)

    def test_watch_without_news(self):
        def official(key, now):
            if key == "au":
                raise ValueError("形が変わった")
            return ([self.ROW], []) if key == "docomo" else ([], [])
        data = c.watch(None, False, NOW, official, lambda carrier: self.fail("ニュースを読んではいけない"))
        states = {x["key"]: (x["state"], x["officialOk"]) for x in data["items"]}
        self.assertEqual(states, {"docomo": ("発生中", True), "au": ("なし", False), "softbank": ("なし", True), "rakuten": ("なし", True)})


class FeedTest(unittest.TestCase):
    RSS2 = """<?xml version="1.0"?><rss version="2.0"><channel><title>x</title>
      <item><title>ドコモで通信障害、西日本の一部</title><link>https://example.com/1</link><pubDate>Thu, 24 Dec 2026 12:00:00 +0900</pubDate><description>本文</description></item>
      <item><title>日付なし</title><link>https://example.com/2</link></item>
      <item><title>httpのリンク</title><link>http://example.com/3</link><pubDate>Thu, 24 Dec 2026 12:00:00 +0900</pubDate></item>
    </channel></rss>""".encode()
    RDF = """<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <item rdf:about="https://example.com/4"><title>ドコモ、通信障害が発生</title><link>https://example.com/4</link><dc:date>2026-12-24T12:10:00+09:00</dc:date></item>
    </rdf:RDF>""".encode()

    def test_parse_both_formats(self):
        a = c.parse_feed(self.RSS2, "媒体A", "会社A")
        self.assertEqual([(x["title"], x["url"], x["group"]) for x in a], [("ドコモで通信障害、西日本の一部", "https://example.com/1", "会社A")])
        b = c.parse_feed(self.RDF, "媒体B")
        self.assertEqual((b[0]["source"], b[0]["group"], c.iso(b[0]["date"])), ("媒体B", "媒体B", "2026-12-24T12:10:00+09:00"))
        with self.assertRaises(ValueError):
            c.parse_feed(b"<rss><channel></channel></rss>", "x")

    def test_title_is_not_published(self):
        a, _ = c.judge_news(DOCOMO, TWO, NOW)
        self.assertEqual([x["title"] for x in a], ["", ""])
        item = news_state(TWO)
        self.assertNotIn("通信障害", json.dumps(item, ensure_ascii=False))

    def test_needs_a_word_about_communication(self):
        # 2026-12-24 に NHK の一覧に実際にあった題。通信の話ではない
        bike = "ドコモのシェアサイクルでシステム不具合 サービスの提供停止"
        self.assertEqual(news_state([art(bike, "A"), art(bike + " 続報", "B")])["state"], "なし")
        self.assertEqual(news_state([art("ドコモ光で通信障害", "A"), art("ドコモ光、通信できない状態", "B")])["state"], "なし")
        self.assertEqual(news_state([art("楽天モバイルで障害", "A"), art("楽天モバイルに不具合", "B")], carrier=c.CARRIERS[3])["state"], "なし")
        self.assertEqual(news_state([art("楽天モバイルで通信障害", "A"), art("楽天モバイル、データ通信に不具合", "B")], carrier=c.CARRIERS[3])["state"], "発生中")

    def test_wording_of_trade_media(self):
        # 会社の発表にならった言い方の速報は数える
        soft = [art("ソフトバンク、関東の一部で音声通話とデータ通信が利用しづらい状況に", "A"), art("ソフトバンクで通信障害、関東の一部", "B")]
        self.assertEqual(news_state(soft, carrier=c.CARRIERS[2])["state"], "発生中")
        # 障害への備えの新サービスの発表は数えない
        for t in ["KDDIとソフトバンク、通信障害時のローミングを開始", "ドコモ、通信障害に備える副回線サービスを提供", "au、通信障害対策で衛星通信を導入"]:
            for car in (DOCOMO, AU, c.CARRIERS[2]):
                self.assertEqual(news_state([art(t, "A"), art(t + " 詳報", "B")], carrier=car)["state"], "なし", t)

    def test_same_company_counts_once(self):
        def grouped(title, source, group):
            return dict(art(title, source), group=group)
        same = [grouped("ドコモで通信障害", "ケータイ Watch", "インプレス"), grouped("ドコモ、全国でつながりにくい状態", "INTERNET Watch", "インプレス")]
        self.assertEqual(news_state(same)["state"], "なし")
        two = same[:1] + [grouped("ドコモ、全国でつながりにくい状態", "マイナビニュース", "マイナビ")]
        item = news_state(two)
        self.assertEqual((item["state"], item["reportCount"]), ("発生中", 2))

    def test_watch_reads_feeds_once(self):
        calls = []

        def feeds():
            calls.append(1)
            rows = [dict(art("auで通信障害", "ケータイ Watch"), group="インプレス"), dict(art("KDDI、つながりにくい状態", "マイナビニュース"), group="マイナビ")]
            return rows, [{"source": "ケータイ Watch", "group": "インプレス", "ok": True}, {"source": "マイナビニュース", "group": "マイナビ", "ok": True}]
        data = c.watch(None, True, NOW, lambda key, now: ([], []), None, feeds)
        self.assertEqual(len(calls), 1)
        self.assertEqual({x["key"]: x["state"] for x in data["items"]}, {"docomo": "なし", "au": "発生中", "softbank": "なし", "rakuten": "なし"})
        self.assertEqual(data["newsFeeds"], [{"source": "ケータイ Watch", "ok": True}, {"source": "マイナビニュース", "ok": True}])
        self.assertTrue(all(x["newsOk"] for x in data["items"]))

    def test_watch_with_one_company_unreadable(self):
        def feeds():
            rows = [dict(art("auで通信障害", "ケータイ Watch"), group="インプレス"), dict(art("KDDI、つながりにくい状態", "INTERNET Watch"), group="インプレス")]
            return rows, [{"source": "ケータイ Watch", "group": "インプレス", "ok": True}, {"source": "マイナビニュース", "group": "マイナビ", "ok": False, "error": "URLError"}]
        data = c.watch(None, True, NOW, lambda key, now: ([], []), None, feeds)
        au = [x for x in data["items"] if x["key"] == "au"][0]
        self.assertEqual((au["state"], au["newsOk"]), ("なし", False))
        self.assertIn("マイナビニュース", au["newsError"])

    def test_read_news_feeds_survives_one_failure(self):
        def fetcher(url):
            if "mynavi" in url:
                raise OSError("timeout")
            return self.RDF
        rows, status = c.read_news_feeds(fetcher)
        self.assertEqual([s["ok"] for s in status], [True, True, True, False])
        self.assertEqual(len(rows), 3)


class OfficialRssTest(unittest.TestCase):
    """公式の RSS（備え）。ドコモの題と並びは、2026-11 の実際の掲載にならった。"""
    BASE = "携帯電話サービス（音声通話・データ通信・SMS）がご利用しづらい状況について"

    @staticmethod
    def rdf(rows):   # rows = [(題, 地域/年月日_連番, 掲載日)]
        items = "".join(
            f'<item rdf:about="x"><title>{t}</title><link>https://www.docomo.ne.jp/info/network/{l.split("/")[0]}/pages/{l.split("/")[1]}_m.html</link>'
            f'<dc:date>{d}T00:00:00+09:00</dc:date></item>' for t, l, d in rows)
        return ('<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" '
                f'xmlns:dc="http://purl.org/dc/elements/1.1/">{items}</rdf:RDF>').encode()

    @staticmethod
    def rss2(rows):   # rows = [(題, 掲載日時)]
        items = "".join(f"<item><title>{t}</title><link>https://news.kddi.com/important/news/x{i}.html</link><pubDate>{d}</pubDate></item>" for i, (t, d) in enumerate(rows))
        return f'<?xml version="1.0"?><rss version="2.0"><channel><title>重要なお知らせ</title>{items}</channel></rss>'.encode()

    def ongoing(self):
        return [("【第二報】" + self.BASE, "kanto/261224_01", "2026-12-24"), ("【障害発生】" + self.BASE, "kanto/261224_00", "2026-12-24")]

    def test_docomo_ongoing_takes_latest_report(self):
        a, r = c.parse_docomo_rss(self.rdf(self.ongoing()), NOW)
        self.assertEqual(([x["title"][:5] for x in a], r), (["【第二報】"], []))
        self.assertEqual(a[0]["url"], "https://www.docomo.ne.jp/info/network/kanto/pages/261224_01_m.html")

    def test_docomo_recovered_report_ends_the_event(self):
        done = ("【お詫び/復旧】" + self.BASE, "kanto/261224_07", "2026-12-24")
        for rows in ([done] + self.ongoing(), self.ongoing() + [done]):   # RSS の並びが変わっても、連番で新しい報を見る
            a, r = c.parse_docomo_rss(self.rdf(rows), NOW)
            self.assertEqual((a, [x["title"][:8] for x in r]), ([], ["【お詫び/復旧】"]))

    def test_docomo_two_events_and_old_ones(self):
        rows = [("【お詫び/復旧】" + self.BASE, "kanto/261224_03", "2026-12-24"), ("【障害発生】" + self.BASE, "kanto/261224_00", "2026-12-24"),
                ("【障害発生】" + self.BASE, "kansai/261223_00", "2026-12-23"),
                ("【障害発生】" + self.BASE, "kanto/261116_00", "2026-11-16"), ("【第二報】" + self.BASE, "kanto/261221_01", "2026-12-21")]
        a, r = c.parse_docomo_rss(self.rdf(rows), NOW)
        self.assertEqual(([x["url"][-18:-7] for x in a], len(r)), (["s/261223_00"], 1))   # 11/16 と 12/21（3日前）は見ない

    def read_docomo(self, json_body, rss_body):
        def fetcher(url):
            body = json_body if url == c.DOCOMO_JSON else rss_body
            if isinstance(body, Exception):
                raise body
            return body
        with contextlib.redirect_stderr(io.StringIO()):
            return c.read_docomo(NOW, fetcher)

    def test_docomo_backup_rules(self):
        rss = self.rdf(self.ongoing())
        notice = json.dumps({"important_notices": [{"st": "1", "service_name": "携帯電話サービス", "area": "関東", "link_url": "/info/network/x.html"}]}).encode()
        self.assertEqual(len(self.read_docomo(OSError("x"), rss)[0]), 1)          # 公式ページが読めない → RSS
        self.assertEqual(len(self.read_docomo(b"", rss)[0]), 1)                   # 公式ページは空（平常時の形） → RSS の今日の掲載を拾う
        a, r = self.read_docomo(notice, rss)                                      # 公式ページに掲載あり → そちらを使う（復旧）
        self.assertEqual((a, len(r)), ([], 1))
        self.assertEqual(self.read_docomo(b"", OSError("x")), ([], []))           # RSS だけ読めない → 公式ページのとおり
        self.assertEqual(self.read_docomo(b"", self.rdf([("【障害発生】" + self.BASE, "kanto/261116_00", "2026-11-16")])), ([], []))
        with self.assertRaises(KeyError):                                         # 両方読めない → 公式ページの失敗を伝える
            self.read_docomo(b'{"x":1}', OSError("x"))

    def test_kddi_rss(self):
        rows = [("au携帯電話サービスがご利用しづらい状況について", "2026-12-24T10:00:00+09:00"),
                ("令和8年12月の大雪に係る支援について", "2026-12-24T09:00:00+09:00"), ("当社お客さまセンターを装った不審な電話について", "2026-12-24T08:00:00+09:00"),
                ("au携帯電話サービスがご利用しづらい状況について（復旧）", "2026-12-23T20:00:00+09:00"),
                ("au携帯電話サービスがご利用しづらい状況について", "2026-12-20T10:00:00+09:00")]
        a, r = c.parse_kddi_rss(self.rss2(rows), NOW)
        self.assertEqual(([x["date"] for x in a], [x["date"] for x in r]), (["2026-12-24"], ["2026-12-23"]))
        self.assertEqual(c.parse_kddi_rss(self.rss2(rows[1:3]), NOW), ([], []))

    def test_au_reads_rss_only_when_page_fails(self):
        rss = self.rss2([("au携帯電話サービスがご利用しづらい状況について", "2026-12-24T10:00:00+09:00")])
        seen = []

        def broken(url):
            seen.append(url)
            if url == c.KDDI_RSS:
                return rss
            raise OSError("x")
        with contextlib.redirect_stderr(io.StringIO()):
            a, r = c.read_au(NOW, broken)
        self.assertEqual((len(a), r, seen), (1, [], [c.AU_PAGE, c.KDDI_RSS]))
        page = ("var offer_url = '" + c.AU_PAGE.replace("/", "\\/") + "x.html';").encode()

        def healthy(url):
            if url == c.KDDI_RSS:
                self.fail("公式ページが読めたら RSS は読まない")
            return page if url == c.AU_PAGE else b'<div class="notice"></div>'
        self.assertEqual(c.read_au(NOW, healthy), ([], []))
        with self.assertRaises(OSError):   # RSS も読めない → 公式ページの失敗を伝える
            c.read_au(NOW, lambda url: (_ for _ in ()).throw(OSError("x")))


class SoumuPressTest(unittest.TestCase):
    def test_parse_and_filter(self):
        def row(title, n):
            return f'<tr><td scope="row" class="nw">2026年12月24日</td>\n<td><a href="/menu_news/s-news/{n}.html">{title}</a></td>\n<td style="width:10em;">局</td></tr>'
        html = row("株式会社NTTドコモに対する電気通信事故に関する適切な対応についての指導", 1) + row("電気通信番号計画の一部を変更する告示案", 2)
        rows = build_cyber_status.parse_soumu_press(html)
        self.assertEqual(len(rows), 2)
        hit = [r for r in rows if build_cyber_status.SOUMU_PRESS_TOPIC.search(r["title"])]
        self.assertEqual([r["url"] for r in hit], ["https://www.soumu.go.jp/menu_news/s-news/1.html"])
        with self.assertRaises(ValueError):
            build_cyber_status.parse_soumu_press("<html></html>")


if __name__ == "__main__":
    unittest.main()
